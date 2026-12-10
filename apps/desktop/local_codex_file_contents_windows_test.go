package main

import (
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows"
)

func TestLocalCodexFileContentsIgnoresWindowsHiddenPathsAndJunctions(t *testing.T) {
	root, outside := artifactTestRoot(t), artifactTestRoot(t)
	writeLocalCodexContentFixture(t, root, "hidden.txt", "search needle")
	writeLocalCodexContentFixture(t, root, "hidden-folder/nested.txt", "search needle")
	writeLocalCodexContentFixture(t, outside, "private.txt", "search needle")
	for _, name := range []string{"hidden.txt", "hidden-folder"} {
		path, err := windows.UTF16PtrFromString(filepath.Join(root, name))
		if err != nil {
			t.Fatal(err)
		}
		if err := windows.SetFileAttributes(path, windows.FILE_ATTRIBUTE_HIDDEN); err != nil {
			t.Fatal(err)
		}
	}
	createLocalCodexFileTestJunction(t, filepath.Join(root, "outside"), outside)
	result := searchLocalCodexContentFixture(t, root, "needle")
	if result.Truncated || len(result.Matches) != 0 {
		t.Fatalf("search read Windows-hidden or reparse content: %+v", result)
	}
}
