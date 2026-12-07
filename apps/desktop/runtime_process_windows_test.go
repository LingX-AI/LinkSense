//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestStartRuntimeProcessResumesAttachedChild(t *testing.T) {
	if os.Getenv("LINKSENSE_RUNTIME_PROCESS_CHILD") == "1" {
		if err := os.WriteFile(os.Getenv("LINKSENSE_RUNTIME_PROCESS_MARKER"), []byte("started"), 0o600); err != nil {
			os.Exit(2)
		}
		os.Exit(0)
	}
	marker := filepath.Join(t.TempDir(), "started")
	command := exec.Command(os.Args[0], "-test.run=^TestStartRuntimeProcessResumesAttachedChild$")
	command.Env = append(os.Environ(),
		"LINKSENSE_RUNTIME_PROCESS_CHILD=1",
		"LINKSENSE_RUNTIME_PROCESS_MARKER="+marker,
	)
	stop, err := startRuntimeProcess(command)
	if err != nil {
		t.Fatal(err)
	}
	defer stop()
	if err := command.Wait(); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(marker); err != nil || string(data) != "started" {
		t.Fatalf("resumed child marker = %q, %v", data, err)
	}
}
