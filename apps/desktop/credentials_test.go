package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestDesktopCredentialStoreEncryptsAndRestoresSession(t *testing.T) {
	root := t.TempDir()
	store := newDesktopCredentialStore(root)
	slot := "fixture-first-instance"
	first := []byte(`{"token":"local-refresh-fixture","offline":{"ownerId":"fixture-owner"}}`)
	requireMissing := func(store credentialStore, slot string) {
		t.Helper()
		if _, err := store.Get(slot); !errors.Is(err, errDesktopCredentialNotFound) {
			t.Fatalf("missing session returned %v", err)
		}
	}
	requireMissing(store, slot)
	if _, err := os.Stat(store.directory); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("a signed-out startup created credential files")
	}

	if err := store.Set(slot, first); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(store.directory, credentialFileName(slot))
	initial, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{file, filepath.Join(store.directory, desktopCredentialKeyFile)} {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(raw, []byte("local-refresh-fixture")) || bytes.Contains(raw, []byte("fixture-owner")) {
			t.Fatal("credential store contains plaintext session data")
		}
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
			t.Fatal("credential file permissions are wider than intended")
		}
	}
	info, err := os.Stat(store.directory)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o700 {
		t.Fatal("credential directory permissions are wider than intended")
	}

	reopened := newDesktopCredentialStore(root)
	if value, err := reopened.Get(slot); err != nil || !bytes.Equal(value, first) {
		t.Fatalf("fresh credential store did not restore the session: %v", err)
	}
	if err := reopened.Set(slot, first); err != nil {
		t.Fatal(err)
	}
	if rotated, err := os.ReadFile(file); err != nil || bytes.Equal(rotated, initial) {
		t.Fatal("writing the same session again did not use a fresh nonce")
	}
	otherSlot := "fixture-other-origin"
	otherFile := filepath.Join(store.directory, credentialFileName(otherSlot))
	if err := os.WriteFile(otherFile, initial, 0o600); err != nil {
		t.Fatal(err)
	}
	requireMissing(reopened, otherSlot)

	for range 2 {
		if err := reopened.Delete(slot); err != nil {
			t.Fatal(err)
		}
	}
	requireMissing(newDesktopCredentialStore(root), slot)
	if _, err := os.Stat(file); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("sign-out left the encrypted session on disk")
	}
}

func TestDesktopCredentialStoreCanSignInAgainAfterDataIsDamaged(t *testing.T) {
	for _, scenario := range []string{"tampered ciphertext", "missing key", "invalid key"} {
		t.Run(scenario, func(t *testing.T) {
			root := t.TempDir()
			store := newDesktopCredentialStore(root)
			slot := "fixture"
			if err := store.Set(slot, []byte("old session")); err != nil {
				t.Fatal(err)
			}
			key := filepath.Join(store.directory, desktopCredentialKeyFile)
			switch scenario {
			case "tampered ciphertext":
				file := filepath.Join(store.directory, credentialFileName(slot))
				data, err := os.ReadFile(file)
				if err != nil {
					t.Fatal(err)
				}
				data[len(data)-1] ^= 1
				if err := os.WriteFile(file, data, 0o600); err != nil {
					t.Fatal(err)
				}
			case "missing key":
				if err := os.Remove(key); err != nil {
					t.Fatal(err)
				}
			case "invalid key":
				if err := os.WriteFile(key, []byte("invalid key"), 0o600); err != nil {
					t.Fatal(err)
				}
			}

			reopened := newDesktopCredentialStore(root)
			if _, err := reopened.Get(slot); !errors.Is(err, errDesktopCredentialNotFound) {
				t.Fatalf("damaged session returned %v", err)
			}
			if err := reopened.Set(slot, []byte("new session")); err != nil {
				t.Fatal(err)
			}
			if data, err := newDesktopCredentialStore(root).Get(slot); err != nil || string(data) != "new session" {
				t.Fatalf("new sign-in did not replace damaged data: %v", err)
			}
		})
	}
}

func TestDesktopCredentialStoreRejectsLinkedKey(t *testing.T) {
	store := newDesktopCredentialStore(t.TempDir())
	if err := store.Set("fixture", []byte("session")); err != nil {
		t.Fatal(err)
	}
	key := filepath.Join(store.directory, desktopCredentialKeyFile)
	outside := filepath.Join(t.TempDir(), "outside")
	if err := os.Rename(key, outside); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, key); err != nil {
		if runtime.GOOS == "windows" && errors.Is(err, os.ErrPermission) {
			t.Skip("Windows does not grant symlink creation to the test user")
		}
		t.Fatal(err)
	}
	for _, err := range []error{
		func() error { _, err := store.Get("fixture"); return err }(),
		store.Set("fixture", []byte("replacement")),
	} {
		if err == nil || errors.Is(err, errDesktopCredentialNotFound) {
			t.Fatal("credential store accepted a redirected encryption key")
		}
	}
}
