package main

import (
	"path/filepath"
	"testing"

	"golang.org/x/sys/unix"
)

func TestLocalCodexFileContentsIgnoresFinderHiddenFilesAndFolders(t *testing.T) {
	root := artifactTestRoot(t)
	writeLocalCodexContentFixture(t, root, "hidden.txt", "search needle")
	writeLocalCodexContentFixture(t, root, "hidden-folder/nested.txt", "search needle")
	for _, name := range []string{"hidden.txt", "hidden-folder"} {
		if err := unix.Chflags(filepath.Join(root, name), unix.UF_HIDDEN); err != nil {
			t.Fatal(err)
		}
	}
	result := searchLocalCodexContentFixture(t, root, "needle")
	if result.Truncated || len(result.Matches) != 0 {
		t.Fatalf("search read Finder-hidden content: %+v", result)
	}
}
