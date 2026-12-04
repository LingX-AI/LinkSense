package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"

	"github.com/egoist/mygo"
)

const credentialsFileName = "credentials.json"

// fileCredentialStore keeps the native refresh and device credentials in the
// app's user-data directory instead of the login Keychain. The file is mode
// 0600 and is rewritten atomically; a corrupt file fails closed.
type fileCredentialStore struct {
	mu     sync.Mutex
	path   string
	loaded bool
	values map[string][]byte
}

func newFileCredentialStore(dataRoot string) *fileCredentialStore {
	return &fileCredentialStore{
		path: filepath.Join(dataRoot, credentialsFileName),
	}
}

func (s *fileCredentialStore) load() error {
	if s.loaded {
		return nil
	}
	data, err := os.ReadFile(s.path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return errors.New("DESKTOP_CREDENTIAL_STORE_UNAVAILABLE")
	}
	var values map[string][]byte
	if err == nil && json.Unmarshal(data, &values) != nil {
		return errors.New("DESKTOP_CREDENTIAL_STORE_UNAVAILABLE")
	}
	if values == nil {
		values = map[string][]byte{}
	}
	s.values, s.loaded = values, true
	return nil
}

func (s *fileCredentialStore) persist() error {
	data, err := json.Marshal(s.values)
	if err != nil {
		return errors.New("DESKTOP_CREDENTIAL_STORE_UNAVAILABLE")
	}
	temporary := s.path + ".tmp"
	if err := os.WriteFile(temporary, data, 0o600); err != nil {
		return errors.New("DESKTOP_CREDENTIAL_STORE_UNAVAILABLE")
	}
	if err := os.Rename(temporary, s.path); err != nil {
		_ = os.Remove(temporary)
		return errors.New("DESKTOP_CREDENTIAL_STORE_UNAVAILABLE")
	}
	return nil
}

func (s *fileCredentialStore) Get(key string) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return nil, err
	}
	value, ok := s.values[key]
	if !ok {
		return nil, mygo.ErrSecretNotFound
	}
	return append([]byte(nil), value...), nil
}

func (s *fileCredentialStore) Set(key string, value []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return err
	}
	previous, existed := s.values[key]
	s.values[key] = append([]byte(nil), value...)
	if err := s.persist(); err != nil {
		if existed {
			s.values[key] = previous
		} else {
			delete(s.values, key)
		}
		return err
	}
	return nil
}

func (s *fileCredentialStore) Delete(key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.load(); err != nil {
		return err
	}
	previous, exists := s.values[key]
	if !exists {
		return nil
	}
	delete(s.values, key)
	if err := s.persist(); err != nil {
		s.values[key] = previous
		return err
	}
	return nil
}
