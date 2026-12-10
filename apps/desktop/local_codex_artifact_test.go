package main

import (
	"context"
	"encoding/json/v2"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func artifactTestRoot(t *testing.T) string {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return root
}

func TestLocalCodexArtifactReportsEmptyText(t *testing.T) {
	root := artifactTestRoot(t)
	if err := os.WriteFile(filepath.Join(root, "empty.txt"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	artifact, err := readLocalCodexArtifact(root, "empty.txt")
	if err != nil || artifact.State != "text" || !artifact.Editable || artifact.Revision == "" {
		t.Fatalf("empty file preview: %+v, %v", artifact, err)
	}
	encoded, err := json.Marshal(artifact)
	if err != nil || !strings.Contains(string(encoded), `"text":""`) {
		t.Fatalf("bridge did not serialize empty text: %s, %v", encoded, err)
	}
	encoded, err = json.Marshal(LocalCodexArtifact{Name: "unsupported.bin", State: "unsupported"})
	if err != nil || string(encoded) != `{"name":"unsupported.bin","state":"unsupported"}` {
		t.Fatalf("bridge changed the unsupported result: %s, %v", encoded, err)
	}
}

func TestLocalCodexArtifactSavePreservesTextModeAndRejectsStaleRevision(t *testing.T) {
	root := artifactTestRoot(t)
	if err := os.Mkdir(filepath.Join(root, "nested"), 0o700); err != nil {
		t.Fatal(err)
	}
	name := "nested/report.md"
	path := filepath.Join(root, filepath.FromSlash(name))
	original, edited, external := "Résumé\r\n行\r\n", "# Texte révisé\r\n日本語\r\n", "external editor\n"
	if err := os.WriteFile(path, []byte(original), 0o640); err != nil {
		t.Fatal(err)
	}
	preview, err := readLocalCodexArtifact(root, path)
	if err != nil || preview.Text != original || !preview.Editable || preview.Revision == "" {
		t.Fatalf("original preview: %+v, %v", preview, err)
	}
	before, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	result, err := saveLocalCodexArtifact(root, name, preview.Revision, edited, commitTestArtifact)
	if err != nil || result.State != "saved" || result.Revision == "" || result.Revision == preview.Revision {
		t.Fatalf("first save: %+v, %v", result, err)
	}
	after, err := os.Stat(path)
	if err != nil || os.SameFile(before, after) || before.Mode().Perm() != after.Mode().Perm() {
		t.Fatalf("save did not replace the file and preserve its mode: %v, %v", after, err)
	}
	readBack, err := readLocalCodexArtifact(root, name)
	if err != nil || readBack.Text != edited || readBack.Revision != result.Revision {
		t.Fatalf("saved preview: %+v, %v", readBack, err)
	}
	if err := os.WriteFile(path, []byte(external), 0o640); err != nil {
		t.Fatal(err)
	}
	result, err = saveLocalCodexArtifact(root, name, result.Revision, "stale", commitTestArtifact)
	if err != nil || result.State != "conflict" || result.Revision != "" {
		t.Fatalf("stale save: %+v, %v", result, err)
	}
	readBack, err = readLocalCodexArtifact(root, name)
	if err != nil || readBack.Text != external {
		t.Fatalf("external edit was lost: %+v, %v", readBack, err)
	}
}

func TestLocalCodexArtifactSaveRejectsReplacementEvenWhenBytesMatch(t *testing.T) {
	root := artifactTestRoot(t)
	path := filepath.Join(root, "a.txt")
	if err := os.WriteFile(path, []byte("unchanged bytes"), 0o600); err != nil {
		t.Fatal(err)
	}
	preview, err := readLocalCodexArtifact(root, path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path, filepath.Join(root, "original.txt")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(preview.Text), 0o600); err != nil {
		t.Fatal(err)
	}
	result, err := saveLocalCodexArtifact(root, "a.txt", preview.Revision, "different", commitTestArtifact)
	if err != nil || result.State != "conflict" {
		t.Fatalf("replacement save: %+v, %v", result, err)
	}
	if content, err := os.ReadFile(path); err != nil || string(content) != preview.Text {
		t.Fatalf("replacement was edited: %q, %v", content, err)
	}
}

func TestLocalCodexArtifactSaveRechecksFileAfterWritingTemporary(t *testing.T) {
	root := artifactTestRoot(t)
	path := filepath.Join(root, "a.txt")
	if err := os.WriteFile(path, []byte("before"), 0o600); err != nil {
		t.Fatal(err)
	}
	preview, err := readLocalCodexArtifact(root, path)
	if err != nil {
		t.Fatal(err)
	}
	result, err := saveLocalCodexArtifact(root, "a.txt", preview.Revision, "different", func(commit func() error) error {
		if err := os.WriteFile(path, []byte("during save"), 0o600); err != nil {
			t.Fatal(err)
		}
		return commit()
	})
	if err != nil || result.State != "conflict" {
		t.Fatalf("concurrent save: %+v, %v", result, err)
	}
	content, err := os.ReadFile(path)
	if err != nil || string(content) != "during save" {
		t.Fatalf("external edit was lost: %q, %v", content, err)
	}
	entries, err := os.ReadDir(root)
	if err != nil || len(entries) != 1 {
		t.Fatalf("temporary file was left after conflict: %v, %v", entries, err)
	}
}

func TestLocalCodexArtifactSaveRejectsUnsafeTargetsAndText(t *testing.T) {
	root, outside := artifactTestRoot(t), artifactTestRoot(t)
	for _, folder := range []string{"nested", ".git", "nested/.git"} {
		if err := os.Mkdir(filepath.Join(root, filepath.FromSlash(folder)), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	files := map[string]string{
		"a.txt": "valid", ".git/config": "config", "nested/.git/HEAD": "ref",
		"large.txt":  strings.Repeat("x", localCodexPreviewLimit+1),
		"binary.bin": "binary\x00", "invalid.txt": "\xff",
	}
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(root, filepath.FromSlash(name)), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	outsideFile := filepath.Join(outside, "outside.txt")
	if err := os.WriteFile(outsideFile, []byte("private"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(filepath.Join(root, "a.txt"), filepath.Join(root, "hard.txt")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "ordinary.txt"), []byte("ordinary"), 0o600); err != nil {
		t.Fatal(err)
	}
	preview, err := readLocalCodexArtifact(root, "ordinary.txt")
	if err != nil || !preview.Editable {
		t.Fatalf("ordinary file: %+v, %v", preview, err)
	}
	for _, name := range []string{"a.txt", "hard.txt", ".git/config", "nested/.git/HEAD", "large.txt", "binary.bin", "invalid.txt", "../ordinary.txt", "nested/../ordinary.txt", outsideFile, "ordinary.txt:encoded", "NUL.txt"} {
		if result, err := saveLocalCodexArtifact(root, name, preview.Revision, "must not write", commitTestArtifact); err != nil || result.State != "unavailable" {
			t.Errorf("unsafe file %q returned %+v, %v", name, result, err)
		}
	}
	for _, text := range []string{"\xff", "a\x00b", strings.Repeat("x", localCodexPreviewLimit+1)} {
		if result, err := saveLocalCodexArtifact(root, "ordinary.txt", preview.Revision, text, commitTestArtifact); err != nil || result.State != "unavailable" {
			t.Errorf("unsafe text returned %+v, %v", result, err)
		}
	}
	for name, content := range files {
		if current, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(name))); err != nil || string(current) != content {
			t.Errorf("unsafe file %q changed: %v", name, err)
		}
	}
	for _, want := range []string{"ordinary", "private"} {
		path := outsideFile
		if want == "ordinary" {
			path = filepath.Join(root, "ordinary.txt")
		}
		if current, err := os.ReadFile(path); err != nil || string(current) != want {
			t.Errorf("artifact file changed: %v", err)
		}
	}
}

func TestLocalCodexArtifactRejectsSymbolicLinks(t *testing.T) {
	root, outside := artifactTestRoot(t), artifactTestRoot(t)
	file := filepath.Join(outside, "untouched.txt")
	if err := os.WriteFile(file, []byte("untouched"), 0o600); err != nil {
		t.Fatal(err)
	}
	for name, target := range map[string]string{"alias.txt": file, "external": outside} {
		if err := os.Symlink(target, filepath.Join(root, name)); err != nil {
			if runtime.GOOS == "windows" && errors.Is(err, os.ErrPermission) {
				t.Skip("Windows account does not have symlink privileges")
			}
			t.Fatal(err)
		}
	}
	for _, name := range []string{"alias.txt", "external/untouched.txt"} {
		if _, err := readLocalCodexArtifact(root, name); !errors.Is(err, errLocalCodexArtifact) {
			t.Errorf("symlink preview %q was admitted: %v", name, err)
		}
		if result, err := saveLocalCodexArtifact(root, name, strings.Repeat("a", 64), "must not write", commitTestArtifact); err != nil || result.State != "unavailable" {
			t.Errorf("symlink save %q returned %+v, %v", name, result, err)
		}
	}
}

func TestLocalCodexArtifactRootsRejectPhysicallyOverlappingDirectories(t *testing.T) {
	base := artifactTestRoot(t)
	private := filepath.Join(base, "LinkSense-private")
	nested := filepath.Join(private, "nested")
	work := filepath.Join(base, "workspace")
	for _, dir := range []string{private, nested, work} {
		if err := os.Mkdir(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	for _, unsafe := range []string{base, private, nested} {
		if artifactRootsDisjoint(unsafe, private) {
			t.Errorf("allowed an overlapping artifact workspace: %s", unsafe)
		}
	}
	if !artifactRootsDisjoint(work, private) {
		t.Fatal("rejected an independent artifact workspace")
	}
	alias := filepath.Join(base, "linksense-private", "nested")
	if _, err := os.Stat(alias); err == nil && artifactRootsDisjoint(alias, private) {
		t.Fatal("accepted a case alias for a private descendant")
	}
}

func TestLocalCodexArtifactSaveKeepsOriginalWhenAdmissionChanges(t *testing.T) {
	root := artifactTestRoot(t)
	path := filepath.Join(root, "a.txt")
	if err := os.WriteFile(path, []byte("original"), 0o600); err != nil {
		t.Fatal(err)
	}
	preview, err := readLocalCodexArtifact(root, path)
	if err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		err      error
		state    string
		replyErr error
	}{
		{errLocalCodexBusy, "busy", nil},
		{errLocalCodexUnavailable, "unavailable", nil},
		{errAccountRequired, "unavailable", errAccountRequired},
	} {
		reply, err := saveLocalCodexArtifact(root, path, preview.Revision, "edit", func(func() error) error { return test.err })
		if reply.State != test.state || reply.Revision != "" || !errors.Is(err, test.replyErr) {
			t.Fatalf("admission returned %+v, %v", reply, err)
		}
	}
	content, err := os.ReadFile(path)
	if err != nil || string(content) != "original" {
		t.Fatalf("refused save changed the original to %q, %v", content, err)
	}
	if entries, err := os.ReadDir(root); err != nil || len(entries) != 1 {
		t.Fatalf("refused save left staging data: %v, %v", entries, err)
	}
}

func TestLocalCodexArtifactAdmissionRejectsOfflineAndNativeBusy(t *testing.T) {
	d := &Desktop{desktopWorkbench: true, dataRoot: artifactTestRoot(t)}
	d.session = &sessionTransport{account: &d.account}
	const userID = "10000000-0000-4000-8000-000000000001"
	d.account.set(userID, time.Now().Add(time.Hour))
	lease, ok := d.account.localLease(false)
	if !ok {
		t.Fatal("no online lease")
	}
	client := &localCodexClient{done: make(chan struct{}), activeTurns: map[string]localCodexTurnExecution{"another task": {turnID: "turn"}}}
	run := &desktopLocalCodexRun{ctx: context.Background(), client: client, lease: lease}
	if !localCodexArtifactSaveBusy(run.client) {
		t.Fatal("an active turn in a different task did not block saving")
	}
	delete(client.activeTurns, "another task")
	if localCodexArtifactSaveBusy(run.client) {
		t.Fatal("an idle client blocked saving")
	}
	if _, err := d.SaveLocalCodexArtifact(context.Background(), "thread", "example.txt", "revision", "edit"); err == nil {
		t.Fatal("a call outside the native main page was admitted")
	}
	d.account.setIdentity(userID, time.Now().Add(time.Hour), true, nil)
	offlineLease, ok := d.account.localLease(true)
	if !ok || d.localCodexAuthorized(offlineLease) || !d.localCodexLeaseAuthorized(offlineLease, true) {
		t.Fatal("native offline lease did not enforce read-only access")
	}
}

func commitTestArtifact(commit func() error) error { return commit() }

func TestLocalCodexArtifactPreviewUsesNativeFilenameRules(t *testing.T) {
	root := artifactTestRoot(t)
	for _, name := range []string{"CON.txt", "release:notes?.md", "trailing."} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(root, name)
			if runtime.GOOS == "windows" {
				if _, err := localCodexArtifactRelativeName(root, path); !errors.Is(err, errLocalCodexArtifact) {
					t.Fatalf("accepted a reserved Windows name: %v", err)
				}
				return
			}
			const text = "existing artifact\n"
			if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
				t.Fatal(err)
			}
			if relative, err := localCodexArtifactName(root, path); err != nil || relative != name {
				t.Fatalf("could not resolve the existing artifact: %q, %v", relative, err)
			}
			artifact, err := readLocalCodexArtifact(root, path)
			if err != nil || artifact.State != "text" || artifact.Text != text {
				t.Fatalf("could not preview the existing artifact: %+v, %v", artifact, err)
			}
		})
	}
}
