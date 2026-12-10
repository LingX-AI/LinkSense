package main

import (
	"os"
	"path/filepath"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

func TestLocalCodexArtifactExtendedAttributesStayReadOnly(t *testing.T) {
	const name, original = "report.txt", "original text\n"
	root := artifactTestRoot(t)
	path := filepath.Join(root, name)
	if err := os.WriteFile(path, []byte(original), 0o600); err != nil {
		t.Fatal(err)
	}
	plain, err := readLocalCodexArtifact(root, name)
	if err != nil || plain.State != "text" || plain.Text != original || !plain.Editable {
		t.Fatalf("ordinary text should be editable: %+v, %v", plain, err)
	}

	file, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	const attribute, value = "LinkSenseTest", "preserve"
	// One FILE_FULL_EA_INFORMATION entry, including the name terminator.
	entry := struct {
		Next      uint32
		Flags     uint8
		NameSize  uint8
		ValueSize uint16
		Payload   [len(attribute) + 1 + len(value)]byte
	}{NameSize: uint8(len(attribute)), ValueSize: uint16(len(value))}
	copy(entry.Payload[:], attribute)
	copy(entry.Payload[len(attribute)+1:], value)
	var status windows.IO_STATUS_BLOCK
	err = windows.NtSetEaFile(windows.Handle(file.Fd()), &status, (*byte)(unsafe.Pointer(&entry)), uint32(unsafe.Sizeof(entry)))
	closeErr := file.Close()
	if err != nil || closeErr != nil {
		t.Fatalf("could not set the test file's extended attribute: %v, %v", err, closeErr)
	}

	preview, err := readLocalCodexArtifact(root, name)
	if err != nil || preview.State != "text" || preview.Text != original || preview.Editable {
		t.Fatalf("text with an extended attribute should still preview read-only: %+v, %v", preview, err)
	}
	result, err := saveLocalCodexArtifact(root, name, plain.Revision, "new text", commitTestArtifact)
	if err != nil || result.State != "unavailable" {
		t.Fatalf("save with an earlier revision should preserve the extended attribute: %+v, %v", result, err)
	}
	after, err := readLocalCodexArtifact(root, name)
	if err != nil || after.State != "text" || after.Text != original || after.Editable {
		t.Fatalf("the refused save changed the attributed file: %+v, %v", after, err)
	}
}

func TestLocalCodexArtifactLegacyFATPreviewIsReadOnly(t *testing.T) {
	const name, original = "artifact.txt", "existing artifact\n"
	root := artifactTestRoot(t)
	path := filepath.Join(root, name)
	if err := os.WriteFile(path, []byte(original), 0o600); err != nil {
		t.Fatal(err)
	}
	fileIDQuery, filesystemQuery := queryLocalCodexArtifactFileID, queryLocalCodexArtifactFilesystem
	t.Cleanup(func() {
		queryLocalCodexArtifactFileID = fileIDQuery
		queryLocalCodexArtifactFilesystem = filesystemQuery
	})
	for _, tc := range []struct {
		name       string
		filesystem string
		idError    error
		preview    bool
	}{
		{"FAT32", "FAT32", windows.ERROR_INVALID_PARAMETER, true},
		{"exFAT", "exFAT", windows.ERROR_NOT_SUPPORTED, true},
		{"unexpected volume", "NTFS", windows.ERROR_NOT_SUPPORTED, false},
		{"unexpected identity error", "FAT32", windows.ERROR_ACCESS_DENIED, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			queryLocalCodexArtifactFileID = func(windows.Handle, uint32, *byte, uint32) error { return tc.idError }
			queryLocalCodexArtifactFilesystem = func(windows.Handle) (string, error) { return tc.filesystem, nil }
			artifact, err := readLocalCodexArtifact(root, name)
			if !tc.preview {
				if err != nil || artifact.State != "unsupported" || artifact.Text != "" {
					t.Fatalf("unverified identity should fail closed: %+v, %v", artifact, err)
				}
				return
			}
			if err != nil || artifact.State != "text" || artifact.Text != original || artifact.Editable || artifact.Revision != "" {
				t.Fatalf("existing text should preview without an edit revision: %+v, %v", artifact, err)
			}
			revision := localCodexArtifactRevision("", original)
			result, err := saveLocalCodexArtifact(root, name, revision, "must not write", commitTestArtifact)
			if err != nil || result.State != "unavailable" {
				t.Fatalf("save without an edit identity was admitted: %+v, %v", result, err)
			}
			if content, err := os.ReadFile(path); err != nil || string(content) != original {
				t.Fatalf("read-only artifact changed: %q, %v", content, err)
			}
		})
	}

	queryLocalCodexArtifactFileID = func(windows.Handle, uint32, *byte, uint32) error { return windows.ERROR_NOT_SUPPORTED }
	queryLocalCodexArtifactFilesystem = func(windows.Handle) (string, error) { return "exFAT", nil }
	if err := os.Link(path, filepath.Join(root, "alternate.txt")); err != nil {
		t.Fatal(err)
	}
	artifact, err := readLocalCodexArtifact(root, name)
	if err != nil || artifact.State != "unsupported" || artifact.Text != "" {
		t.Fatalf("fallback admitted a hard-linked artifact: %+v, %v", artifact, err)
	}
}
