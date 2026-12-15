package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"
)

type languageSelection struct {
	system, preference, file string
	open, unsaved            bool
	cursor                   int
}

func terminalLocale() string {
	for _, key := range []string{"LC_ALL", "LC_MESSAGES", "LANG"} {
		if value := os.Getenv(key); value != "" {
			return value
		}
	}
	return ""
}

func resolveSystemLanguage(macPreferences, terminal string) string {
	// defaults prints an ordered list of language identifiers, e.g. "en-CN".
	for _, field := range strings.FieldsFunc(macPreferences, func(r rune) bool { return strings.ContainsRune("(),\" \t\r\n", r) }) {
		if lang := matchLanguage(field); lang != "" {
			return lang
		}
	}
	return locale(terminal)
}

func systemLanguage(ctx context.Context) string {
	terminal := terminalLocale()
	if runtime.GOOS == "darwin" {
		ctx, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		if data, err := exec.CommandContext(ctx, "/usr/bin/defaults", "read", "-g", "AppleLanguages").Output(); err == nil {
			return resolveSystemLanguage(string(data), terminal)
		}
	} else if caller := os.Getenv("LINKSENSE_MANAGER_LOCALE"); caller != "" {
		terminal = caller
	}
	return locale(terminal)
}

func languageFile() string {
	base, err := os.UserConfigDir()
	name := "language"
	if os.Geteuid() == 0 {
		// Never let an elevated process write to a caller-controlled HOME or XDG path.
		root, lookupErr := user.LookupId("0")
		if lookupErr != nil || !filepath.IsAbs(root.HomeDir) {
			return ""
		}
		base, err = filepath.Join(root.HomeDir, ".config"), nil
		if caller := os.Getenv("SUDO_UID"); caller != "" {
			uid, parseErr := strconv.ParseUint(caller, 10, 32)
			if parseErr != nil {
				return ""
			}
			name += "-" + strconv.FormatUint(uid, 10)
		}
	}
	if err != nil || !filepath.IsAbs(base) {
		return ""
	}
	return filepath.Join(base, "linksense-manager", name)
}

func readPreference(file string) (string, error) {
	info, err := os.Lstat(file)
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil || !info.Mode().IsRegular() || info.Size() > 16 {
		return "", os.ErrInvalid
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return "", err
	}
	code := strings.TrimSpace(string(data))
	if code == "auto" {
		return "", nil
	}
	if !slices.Contains(languages[:], code) {
		return "", os.ErrInvalid
	}
	return code, nil
}

func (p *languageSelection) save() error {
	if p.file == "" {
		return os.ErrInvalid
	}
	old, err := readPreference(p.file)
	if err != nil || old == p.preference {
		return err
	}
	dir := filepath.Dir(p.file)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".language-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	code := p.preference
	if code == "" {
		code = "auto"
	}
	_, err = f.WriteString(code + "\n")
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), p.file)
}

func (m *managerUI) loadLanguage(system, override, file string) {
	preference, _ := readPreference(file)
	if override != "" {
		preference = locale(override)
	}
	m.language = languageSelection{system: system, preference: preference, file: file}
	m.lang = system
	if preference != "" {
		m.lang = preference
	}
}

func (m *managerUI) languageKey(k string) {
	p := &m.language
	count := len(languages) + 1
	switch k {
	case "up", "k", "shift+tab":
		p.cursor = (p.cursor + count - 1) % count
	case "down", "j", "tab":
		p.cursor = (p.cursor + 1) % count
	case "home":
		p.cursor = 0
	case "end":
		p.cursor = count - 1
	case "esc", "q", "L", "l", "shift+l":
		p.open = false
	case "enter":
		p.open = false
		p.preference, m.lang = "", p.system
		if p.cursor > 0 {
			p.preference = languages[p.cursor-1]
			m.lang = p.preference
		}
		p.unsaved = p.save() != nil
	}
}
