//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLocalCodexExecutableTrustRejectsWritableParents(t *testing.T) {
	root := t.TempDir()
	bin := filepath.Join(root, "bin")
	if err := os.Mkdir(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	executable := filepath.Join(bin, "codex")
	if err := os.WriteFile(executable, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if !localCodexPathTrusted(executable) {
		t.Fatal("private executable path was rejected")
	}
	if err := os.Chmod(bin, 0o775); err != nil {
		t.Fatal(err)
	}
	if localCodexPathTrusted(executable) {
		t.Fatal("group-writable executable parent was trusted")
	}
}

func TestLocalCodexGitStatusProjection(t *testing.T) {
	for _, test := range []struct {
		name              string
		output            string
		branch            string
		dirty, repository bool
	}{
		{"clean", "## main...origin/main\n", "main", false, true},
		{"dirty", "## feature/desktop\n M app.go\n?? new.txt\n", "feature/desktop", true, true},
		{"initial", "## No commits yet on main\nA  README.md\n", "main", true, true},
		{"detached", "## HEAD (no branch)\n", "HEAD", false, true},
		{"malformed", "main\n", "", false, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			branch, dirty, repository := parseLocalCodexGitStatus(test.output)
			if branch != test.branch || dirty != test.dirty || repository != test.repository {
				t.Fatalf("git status = %q, %t, %t", branch, dirty, repository)
			}
		})
	}
}
