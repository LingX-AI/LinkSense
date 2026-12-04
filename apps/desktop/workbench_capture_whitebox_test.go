//go:build desktop_whitebox

package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo"
)

func captureWorkbenchPage(t *testing.T, win *mygo.Window, name string) {
	t.Helper()
	directory := os.Getenv("LINKSENSE_DESKTOP_CAPTURE_DIR")
	if directory == "" {
		return
	}
	image, err := win.CapturePage()
	if err != nil {
		t.Fatalf("capture %s: %v", name, err)
	}
	if err := os.MkdirAll(directory, 0o700); err != nil {
		t.Fatalf("create capture directory: %v", err)
	}
	if err := os.WriteFile(filepath.Join(directory, name+".png"), image, 0o600); err != nil {
		t.Fatalf("write %s capture: %v", name, err)
	}
}
