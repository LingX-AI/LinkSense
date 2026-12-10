package main

import (
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"golang.org/x/sys/windows"
)

func TestLocalCodexFilesIgnoresWindowsJunctions(t *testing.T) {
	root, outside := artifactTestRoot(t), artifactTestRoot(t)
	writeLocalCodexFileFixtures(t, root, "docs/safe.txt")
	writeLocalCodexFileFixtures(t, outside, "nested/private.txt")
	createLocalCodexFileTestJunction(t, filepath.Join(root, "outer"), outside)
	createLocalCodexFileTestJunction(t, filepath.Join(root, "inner"), filepath.Join(root, "docs"))

	listing, err := browseLocalCodexFiles(t.Context(), root, "", "")
	want := []LocalCodexFileEntry{{Path: "docs", Kind: "directory"}}
	if err != nil || listing.Truncated || !slices.Equal(listing.Entries, want) {
		t.Fatalf("browse exposed a junction: %+v, %v", listing, err)
	}
	listing, err = browseLocalCodexFiles(t.Context(), root, "", ".txt")
	want = []LocalCodexFileEntry{{Path: "docs/safe.txt", Kind: "file"}}
	if err != nil || listing.Truncated || !slices.Equal(listing.Entries, want) {
		t.Fatalf("search followed a junction: %+v, %v", listing, err)
	}
	for _, path := range []string{"outer", "outer/nested", "inner"} {
		if _, err := browseLocalCodexFiles(t.Context(), root, path, ""); !errors.Is(err, errLocalCodexArtifact) {
			t.Errorf("direct browse followed %q: %v", path, err)
		}
	}
}

func createLocalCodexFileTestJunction(t *testing.T, link, target string) {
	t.Helper()
	if err := os.Mkdir(link, 0o700); err != nil {
		t.Fatal(err)
	}
	name, err := windows.UTF16PtrFromString(link)
	if err != nil {
		t.Fatal(err)
	}
	handle, err := windows.CreateFile(name, windows.GENERIC_WRITE, 0, nil, windows.OPEN_EXISTING,
		windows.FILE_FLAG_OPEN_REPARSE_POINT|windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(handle)
	substitute, err := windows.UTF16FromString(`\??\` + target)
	if err != nil {
		t.Fatal(err)
	}
	display, err := windows.UTF16FromString(target)
	if err != nil {
		t.Fatal(err)
	}
	// A mount-point reparse record has an eight-byte header, four
	// UTF-16 path offset/length fields, and two NUL-terminated paths.
	order := binary.LittleEndian
	record := make([]byte, 16, 16+2*(len(substitute)+len(display)))
	order.PutUint32(record, windows.IO_REPARSE_TAG_MOUNT_POINT)
	order.PutUint16(record[4:], uint16(cap(record)-8))
	order.PutUint16(record[10:], uint16(2*(len(substitute)-1)))
	order.PutUint16(record[12:], uint16(2*len(substitute)))
	order.PutUint16(record[14:], uint16(2*(len(display)-1)))
	for _, unit := range append(substitute, display...) {
		record = order.AppendUint16(record, unit)
	}
	var written uint32
	if err := windows.DeviceIoControl(handle, windows.FSCTL_SET_REPARSE_POINT,
		&record[0], uint32(len(record)), nil, 0, &written, nil); err != nil {
		t.Fatal(err)
	}
}
