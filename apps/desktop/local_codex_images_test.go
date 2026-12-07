package main

import (
	"bytes"
	"errors"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func localCodexTestPNG(t *testing.T) []byte {
	t.Helper()
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewNRGBA(image.Rect(0, 0, 3, 2))); err != nil {
		t.Fatal(err)
	}
	return data.Bytes()
}

func TestLocalCodexStoresValidatedImagesInsideAccountHome(t *testing.T) {
	home := filepath.Join(t.TempDir(), "account")
	if err := secureRuntimeDirectory(home); err != nil {
		t.Fatal(err)
	}
	data := localCodexTestPNG(t)
	stored, err := storeLocalCodexImage(home, `C:\Users\person\Screenshot.png`, "image/png", data)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Name != "Screenshot.png" || stored.MIMEType != "image/png" ||
		stored.Size != int64(len(data)) || stored.Width != 3 || stored.Height != 2 ||
		!validUUID(stored.ID) {
		t.Fatalf("stored image = %+v", stored)
	}
	paths, err := resolveLocalCodexImagePaths(home, []string{stored.ID})
	if err != nil || len(paths) != 1 {
		t.Fatalf("resolved image = %v, %v", paths, err)
	}
	info, err := os.Stat(paths[0])
	if err != nil || !info.Mode().IsRegular() {
		t.Fatalf("stored image is not a regular file: %v", err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Fatalf("stored image mode = %o", info.Mode().Perm())
	}
	otherHome := filepath.Join(t.TempDir(), "other-account")
	if err := secureRuntimeDirectory(otherHome); err != nil {
		t.Fatal(err)
	}
	if _, err := resolveLocalCodexImagePaths(otherHome, []string{stored.ID}); !errors.Is(err, errLocalCodexImageInvalid) {
		t.Fatalf("another account resolved the image: %v", err)
	}
	if err := removeLocalCodexImage(home, stored.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(paths[0]); !os.IsNotExist(err) {
		t.Fatalf("removed image still exists: %v", err)
	}
}

func TestLocalCodexRejectsInvalidOrTamperedImages(t *testing.T) {
	home := filepath.Join(t.TempDir(), "account")
	if err := secureRuntimeDirectory(home); err != nil {
		t.Fatal(err)
	}
	data := localCodexTestPNG(t)
	for name, testCase := range map[string]struct {
		name, mime string
		value      []byte
		want       error
	}{
		"mime mismatch": {"image.png", "image/jpeg", data, errLocalCodexImageInvalid},
		"truncated":     {"image.png", "image/png", data[:len(data)-12], errLocalCodexImageInvalid},
		"too large":     {"image.png", "image/png", make([]byte, localCodexMaxImageBytes+1), errLocalCodexImageTooLarge},
		"control name":  {"bad\nname.png", "image/png", data, errLocalCodexImageInvalid},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := storeLocalCodexImage(
				home, testCase.name, testCase.mime, testCase.value,
			); !errors.Is(err, testCase.want) {
				t.Fatalf("store error = %v, want %v", err, testCase.want)
			}
		})
	}
	stored, err := storeLocalCodexImage(home, "image.png", "image/png", data)
	if err != nil {
		t.Fatal(err)
	}
	paths, err := resolveLocalCodexImagePaths(home, []string{stored.ID})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(paths[0], []byte("tampered"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := resolveLocalCodexImagePaths(home, []string{stored.ID}); !errors.Is(err, errLocalCodexImageInvalid) {
		t.Fatalf("tampered image resolved: %v", err)
	}
}

func TestLocalCodexBuildsNativeImageInputWithoutDuplicatePaths(t *testing.T) {
	first := filepath.Join(t.TempDir(), "first.png")
	second := filepath.Join(t.TempDir(), "second.jpg")
	input, ok := localCodexTurnInput("Inspect these screenshots.", []string{first, second})
	if !ok || len(input) != 3 || input[0]["type"] != "text" ||
		input[1]["type"] != "localImage" || input[1]["path"] != first ||
		input[2]["type"] != "localImage" || input[2]["path"] != second {
		t.Fatalf("native image input = %#v, %t", input, ok)
	}
	if input, ok := localCodexTurnInput("", []string{first}); !ok || len(input) != 1 {
		t.Fatalf("image-only input = %#v, %t", input, ok)
	}
	if _, ok := localCodexTurnInput("", []string{first, first}); ok {
		t.Fatal("duplicate image paths were accepted")
	}
	if _, ok := localCodexTurnInput("", make([]string, localCodexMaxImages+1)); ok {
		t.Fatal("too many image paths were accepted")
	}
}
