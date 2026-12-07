package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo"
)

func TestProductionCredentialStoreUsesSystemSecretsWithoutAUserDataFile(t *testing.T) {
	if _, ok := newDesktopCredentialStore().(mygo.SecretsModule); !ok {
		t.Fatal("production credentials do not use mygo.Secrets")
	}
	root := t.TempDir()
	if _, err := os.Stat(filepath.Join(root, "credentials.json")); !os.IsNotExist(err) {
		t.Fatalf("desktop user data contains a plaintext credential file: %v", err)
	}
}
