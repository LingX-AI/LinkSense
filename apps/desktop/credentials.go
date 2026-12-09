package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
)

const (
	desktopCredentialKeyFile  = "key-v1"
	desktopCredentialKeySize  = 32
	desktopCredentialMaxBytes = 64 << 10
)

var (
	errDesktopCredentialNotFound = errors.New("desktop session is missing or invalid")
	errDesktopCredentialUnsafe   = errors.New("desktop credential storage is unsafe")
)

// The app data directory holds both the key and ciphertext. Its OS permissions
// are the trust boundary for readers with local filesystem access.
type desktopCredentialStore struct {
	directory string
}

func newDesktopCredentialStore(dataRoot string) desktopCredentialStore {
	return desktopCredentialStore{directory: filepath.Join(dataRoot, "session-secrets")}
}

func credentialFileName(slot string) string {
	hash := sha256.Sum256([]byte(slot))
	return hex.EncodeToString(hash[:]) + ".gcm"
}

func (s desktopCredentialStore) Get(slot string) ([]byte, error) {
	root, err := s.openDirectory(false)
	if errors.Is(err, os.ErrNotExist) {
		return nil, errDesktopCredentialNotFound
	}
	if err != nil {
		return nil, err
	}
	defer root.Close()

	sealed, err := readDesktopCredentialFile(root, credentialFileName(slot), desktopCredentialMaxBytes)
	if err != nil {
		return nil, err
	}
	aead, err := desktopCredentialCipher(root, false)
	if err != nil {
		return nil, err
	}
	value, err := aead.Open(nil, nil, sealed, credentialAAD(slot))
	if err != nil || len(value) == 0 {
		return nil, errDesktopCredentialNotFound
	}
	return value, nil
}

func (s desktopCredentialStore) Set(slot string, value []byte) error {
	if len(value) == 0 || len(value) > desktopCredentialMaxBytes {
		return errDesktopCredentialUnsafe
	}
	root, err := s.openDirectory(true)
	if err != nil {
		return err
	}
	defer root.Close()

	name := credentialFileName(slot)
	if _, err := desktopCredentialFileInfo(root, name); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	aead, err := desktopCredentialCipher(root, true)
	if err != nil {
		return err
	}
	if len(value)+aead.Overhead() > desktopCredentialMaxBytes {
		return errDesktopCredentialUnsafe
	}
	return replaceDesktopCredentialFile(root, name, aead.Seal(nil, nil, value, credentialAAD(slot)))
}

func (s desktopCredentialStore) Delete(slot string) error {
	root, err := s.openDirectory(false)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer root.Close()

	name := credentialFileName(slot)
	if _, err := desktopCredentialFileInfo(root, name); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := root.Remove(name); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func (s desktopCredentialStore) openDirectory(create bool) (*os.Root, error) {
	dataRoot := filepath.Dir(s.directory)
	if !filepath.IsAbs(dataRoot) {
		return nil, errDesktopCredentialUnsafe
	}
	appData, err := os.Lstat(dataRoot)
	if err != nil {
		return nil, err
	}
	if !appData.IsDir() || appData.Mode()&os.ModeIrregular != 0 {
		return nil, errDesktopCredentialUnsafe
	}
	info, err := os.Lstat(s.directory)
	if err == nil && (!info.IsDir() || info.Mode()&os.ModeIrregular != 0) {
		return nil, errDesktopCredentialUnsafe
	}
	if err != nil && (!create || !errors.Is(err, os.ErrNotExist)) {
		return nil, err
	}
	if err := secureRuntimeDirectory(s.directory); err != nil {
		return nil, err
	}
	if info == nil {
		info, err = os.Lstat(s.directory)
		if err != nil {
			return nil, err
		}
	}
	root, err := os.OpenRoot(s.directory)
	if err != nil {
		return nil, err
	}
	opened, err := root.Stat(".")
	if err != nil || !info.IsDir() || !os.SameFile(info, opened) {
		root.Close()
		return nil, errDesktopCredentialUnsafe
	}
	return root, nil
}

func desktopCredentialFileInfo(root *os.Root, name string) (os.FileInfo, error) {
	info, err := root.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || (runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0) {
		return nil, errDesktopCredentialUnsafe
	}
	return info, nil
}

func readDesktopCredentialFile(root *os.Root, name string, limit int64) ([]byte, error) {
	info, err := desktopCredentialFileInfo(root, name)
	if errors.Is(err, os.ErrNotExist) {
		return nil, errDesktopCredentialNotFound
	}
	if err != nil {
		return nil, err
	}
	if info.Size() > limit {
		return nil, errDesktopCredentialNotFound
	}
	file, err := root.OpenFile(name, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil {
		return nil, err
	}
	if !os.SameFile(info, opened) {
		return nil, errDesktopCredentialUnsafe
	}
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, errDesktopCredentialNotFound
	}
	return data, nil
}

func desktopCredentialCipher(root *os.Root, create bool) (cipher.AEAD, error) {
	key, err := readDesktopCredentialFile(root, desktopCredentialKeyFile, desktopCredentialKeySize)
	if err == nil && len(key) != desktopCredentialKeySize {
		err = errDesktopCredentialNotFound
	}
	if create && errors.Is(err, errDesktopCredentialNotFound) {
		key = make([]byte, desktopCredentialKeySize)
		rand.Read(key)
		err = replaceDesktopCredentialFile(root, desktopCredentialKeyFile, key)
	}
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func credentialAAD(slot string) []byte {
	return []byte("linksense:desktop-session:v1:" + slot)
}

func replaceDesktopCredentialFile(root *os.Root, name string, value []byte) error {
	tempName := ".tmp-" + rand.Text()
	file, err := root.OpenFile(tempName, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	defer root.Remove(tempName)
	_, err = file.Write(value)
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return root.Rename(tempName, name)
}
