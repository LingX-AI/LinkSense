package main

import (
	"bytes"
	"errors"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"

	_ "golang.org/x/image/webp"
)

const (
	localCodexImageDirectory = "images"
	localCodexMaxImages      = 4
	localCodexMaxImageBytes  = 5 << 20
	// Base64 expands the images by 4/3. Leave room for the rest of the request.
	localCodexMaxImagesTotalBytes = 8 << 20
	// Codex 0.174.0 preserves PNG, JPEG, and WebP bytes within its high-detail limits.
	localCodexMaxImageDimension = 2048
	localCodexImagePatchSize    = 32
	localCodexMaxImagePatches   = 2500
	localCodexMaxImageName      = 255
)

var (
	errLocalCodexImageInvalid    = errors.New("DESKTOP_CODEX_IMAGE_INVALID")
	errLocalCodexImageTooLarge   = errors.New("DESKTOP_CODEX_IMAGE_TOO_LARGE")
	errLocalCodexImageDimensions = errors.New("DESKTOP_CODEX_IMAGE_DIMENSIONS")
	errLocalCodexImageLimit      = errors.New("DESKTOP_CODEX_IMAGE_LIMIT")
	errLocalCodexImagesTooLarge  = errors.New("DESKTOP_CODEX_IMAGES_TOO_LARGE")
)

type LocalCodexImage struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	MIMEType string `json:"mimeType"`
	Size     int64  `json:"size"`
	Width    int    `json:"width"`
	Height   int    `json:"height"`
}

type localCodexImageFormat struct {
	mime, extension string
}

var localCodexImageFormats = map[string]localCodexImageFormat{
	"gif":  {mime: "image/gif", extension: "gif"},
	"jpeg": {mime: "image/jpeg", extension: "jpg"},
	"png":  {mime: "image/png", extension: "png"},
	"webp": {mime: "image/webp", extension: "webp"},
}

func storeLocalCodexImage(home, name, declaredMIME string, data []byte) (LocalCodexImage, error) {
	name = localCodexImageName(name)
	if name == "" {
		return LocalCodexImage{}, errLocalCodexImageInvalid
	}
	decoded, format, err := inspectLocalCodexImage(declaredMIME, data)
	if err != nil {
		return LocalCodexImage{}, err
	}
	if format.extension == "gif" {
		// Materialize the first frame so the budget counts the actual PNG bytes.
		var encoded bytes.Buffer
		if err := png.Encode(&encoded, decoded); err != nil {
			return LocalCodexImage{}, errLocalCodexImageInvalid
		}
		if encoded.Len() > localCodexMaxImageBytes {
			return LocalCodexImage{}, errLocalCodexImageTooLarge
		}
		data, format = encoded.Bytes(), localCodexImageFormats["png"]
	}
	root, err := localCodexImageRoot(home)
	if err != nil {
		return LocalCodexImage{}, errLocalCodexImageInvalid
	}
	id := newLocalRootID()
	if id == "" {
		return LocalCodexImage{}, errLocalCodexUnavailable
	}
	target := filepath.Join(root, id+"."+format.extension)
	file, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return LocalCodexImage{}, errLocalCodexUnavailable
	}
	if _, err = file.Write(data); err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = os.Remove(target)
		return LocalCodexImage{}, errLocalCodexUnavailable
	}
	return LocalCodexImage{
		ID: id, Name: name, MIMEType: format.mime, Size: int64(len(data)),
		Width: decoded.Bounds().Dx(), Height: decoded.Bounds().Dy(),
	}, nil
}

func resolveLocalCodexImagePaths(home string, ids []string) ([]string, error) {
	if len(ids) > localCodexMaxImages {
		return nil, errLocalCodexImageLimit
	}
	root, err := localCodexImageRoot(home)
	if err != nil {
		return nil, errLocalCodexImageInvalid
	}
	seen := make(map[string]struct{}, len(ids))
	paths := make([]string, 0, len(ids))
	total := 0
	for _, id := range ids {
		if !validUUID(id) {
			return nil, errLocalCodexImageInvalid
		}
		if _, duplicate := seen[id]; duplicate {
			return nil, errLocalCodexImageInvalid
		}
		seen[id] = struct{}{}
		path, ok := localCodexStoredImagePath(root, id)
		if !ok {
			return nil, errLocalCodexImageInvalid
		}
		file, err := os.Open(path)
		if err != nil {
			return nil, errLocalCodexImageInvalid
		}
		data, err := io.ReadAll(io.LimitReader(file, localCodexMaxImageBytes+1))
		_ = file.Close()
		if err != nil {
			return nil, errLocalCodexImageInvalid
		}
		total += len(data)
		if total > localCodexMaxImagesTotalBytes {
			return nil, errLocalCodexImagesTooLarge
		}
		_, format, err := inspectLocalCodexImage("", data)
		if err != nil {
			return nil, err
		}
		if format.extension == "gif" || filepath.Ext(path) != "."+format.extension {
			return nil, errLocalCodexImageInvalid
		}
		paths = append(paths, path)
	}
	return paths, nil
}

func removeLocalCodexImage(home, id string) error {
	if !validUUID(id) {
		return errLocalCodexImageInvalid
	}
	root, err := localCodexImageRoot(home)
	if err != nil {
		return errLocalCodexImageInvalid
	}
	path, ok := localCodexStoredImagePath(root, id)
	if !ok {
		return errLocalCodexImageInvalid
	}
	if err := os.Remove(path); err != nil {
		return errLocalCodexImageInvalid
	}
	return nil
}

func inspectLocalCodexImage(declaredMIME string, data []byte) (image.Image, localCodexImageFormat, error) {
	if len(data) > localCodexMaxImageBytes {
		return nil, localCodexImageFormat{}, errLocalCodexImageTooLarge
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(data))
	imageFormat, ok := localCodexImageFormats[format]
	if err != nil || !ok || !validLocalCodexImageEnvelope(format, data) ||
		config.Width <= 0 || config.Height <= 0 {
		return nil, localCodexImageFormat{}, errLocalCodexImageInvalid
	}
	if declaredMIME = normalizeLocalCodexImageMIME(declaredMIME); declaredMIME != "" &&
		declaredMIME != imageFormat.mime {
		return nil, localCodexImageFormat{}, errLocalCodexImageInvalid
	}
	patchCount := func(dimension int) int {
		return (dimension + localCodexImagePatchSize - 1) / localCodexImagePatchSize
	}
	if config.Width > localCodexMaxImageDimension || config.Height > localCodexMaxImageDimension ||
		patchCount(config.Width)*patchCount(config.Height) > localCodexMaxImagePatches {
		return nil, localCodexImageFormat{}, errLocalCodexImageDimensions
	}
	decoded, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, localCodexImageFormat{}, errLocalCodexImageInvalid
	}
	return decoded, imageFormat, nil
}

func localCodexImageRoot(home string) (string, error) {
	if !validLocalCodexPath(home) {
		return "", errLocalCodexImageInvalid
	}
	canonicalHome, err := filepath.EvalSymlinks(home)
	if err != nil || !validLocalCodexPath(canonicalHome) {
		return "", errLocalCodexImageInvalid
	}
	root := filepath.Join(canonicalHome, localCodexImageDirectory)
	if err := secureRuntimeDirectory(root); err != nil {
		return "", err
	}
	canonicalRoot, err := filepath.EvalSymlinks(root)
	if err != nil || canonicalRoot == canonicalHome || !localPathWithin(canonicalHome, canonicalRoot) {
		return "", errLocalCodexImageInvalid
	}
	return canonicalRoot, nil
}

func localCodexStoredImagePath(root, id string) (string, bool) {
	for _, format := range localCodexImageFormats {
		path := filepath.Join(root, id+"."+format.extension)
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 {
			continue
		}
		canonical, err := filepath.EvalSymlinks(path)
		if err == nil && canonical != root && localPathWithin(root, canonical) {
			return canonical, true
		}
	}
	return "", false
}

func localCodexImageName(value string) string {
	value = strings.TrimSpace(strings.ReplaceAll(value, "\\", "/"))
	if index := strings.LastIndexByte(value, '/'); index >= 0 {
		value = value[index+1:]
	}
	if value == "" || len(value) > localCodexMaxImageName || !utf8.ValidString(value) {
		return ""
	}
	for _, character := range value {
		if character == 0 || unicode.IsControl(character) {
			return ""
		}
	}
	return value
}

func normalizeLocalCodexImageMIME(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	if value == "image/jpg" {
		return "image/jpeg"
	}
	return value
}

func validLocalCodexImageEnvelope(format string, data []byte) bool {
	switch format {
	case "png":
		return len(data) >= 45 &&
			bytes.Equal(data[:8], []byte{137, 80, 78, 71, 13, 10, 26, 10}) &&
			bytes.Equal(data[len(data)-12:], []byte{0, 0, 0, 0, 'I', 'E', 'N', 'D', 174, 66, 96, 130})
	case "jpeg":
		return len(data) >= 4 && data[0] == 0xff && data[1] == 0xd8 &&
			data[len(data)-2] == 0xff && data[len(data)-1] == 0xd9
	case "gif":
		return len(data) >= 14 &&
			(string(data[:6]) == "GIF87a" || string(data[:6]) == "GIF89a") &&
			data[len(data)-1] == 0x3b
	case "webp":
		if len(data) < 20 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WEBP" {
			return false
		}
		size := uint64(data[4]) | uint64(data[5])<<8 | uint64(data[6])<<16 | uint64(data[7])<<24
		return size+8 == uint64(len(data))
	default:
		return false
	}
}
