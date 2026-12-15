package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
)

func TestSystemLanguageAndExplicitOverride(t *testing.T) {
	for _, tc := range []struct{ prefs, env, want string }{
		{"(\n    \"en-CN\",\n    \"zh-Hans-CN\"\n)", "C.UTF-8", "en-US"},
		{"(de-DE, ja-JP)", "pt_BR", "ja-JP"},
		{"", "pt_PT.UTF-8", "pt-BR"}, {"", "fr_CA", "fr-FR"}, {"", "es_MX", "es-ES"},
		{"", "zh-Hans", "zh-CN"}, {"", "C", "zh-CN"}, {"(unknown)", "unknown", "zh-CN"},
	} {
		if got := resolveSystemLanguage(tc.prefs, tc.env); got != tc.want {
			t.Errorf("%q got %q", tc.prefs, got)
		}
	}
	t.Setenv("LINKSENSE_CLI_LANGUAGE", "ja-JP")
	opt, ok := arguments([]string{"--lang", "fr-FR"})
	if !ok || opt.lang != "fr-FR" || opt.override != "fr-FR" {
		t.Fatal(opt)
	}
}

func TestUILanguagePersistsOnlyExplicitChoicesAndCanFollowSystemAgain(t *testing.T) {
	file := filepath.Join(t.TempDir(), "manager", "language")
	m := newUI(t.Context(), "en-US", request{}, nil)
	m.loadLanguage("en-US", "", file)
	if m.lang != "en-US" {
		t.Fatal(m.lang)
	}
	m.key("l")
	m.key("down")
	m.key("esc")
	if _, err := os.Stat(filepath.Dir(file)); !os.IsNotExist(err) {
		t.Fatal("startup or cancel wrote settings")
	}
	for i, lang := range languages {
		m.key("l")
		m.key("home")
		for j := 0; j <= i; j++ {
			m.key("down")
		}
		m.key("enter")
		if m.lang != lang {
			t.Fatalf("selected %q, got %q", lang, m.lang)
		}
		next := newUI(t.Context(), "fr-FR", request{}, nil)
		next.loadLanguage("fr-FR", "", file)
		if next.lang != lang {
			t.Fatalf("restart lost %q", lang)
		}
	}
	m.loadLanguage("fr-FR", "es-ES", file)
	if m.lang != "es-ES" {
		t.Fatal("explicit override ignored")
	}
	m.key("l")
	m.key("home")
	m.key("enter")
	if m.lang != "fr-FR" {
		t.Fatal("system language not restored")
	}
	m.loadLanguage("pt-BR", "", file)
	if m.lang != "pt-BR" {
		t.Fatal("did not track new system language")
	}
}

func TestUILanguageIgnoresUntrustedSettingsAndStillSwitches(t *testing.T) {
	dir := t.TempDir()
	other := filepath.Join(dir, "private")
	file := filepath.Join(dir, "language")
	if err := os.WriteFile(other, []byte("ja-JP"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(other, file); err != nil {
		t.Fatal(err)
	}
	m := newUI(t.Context(), "en-US", request{}, nil)
	m.loadLanguage("en-US", "", file)
	if m.lang != "en-US" {
		t.Fatal("followed a symlink")
	}
	m.key("l")
	m.key("home")
	m.key("down")
	m.key("enter")
	data, err := os.ReadFile(other)
	if err != nil || string(data) != "ja-JP" || m.lang != "zh-CN" || !m.language.unsaved {
		t.Fatal("unsafe save or session selection lost")
	}
}

func TestUILanguageIsVisibleAndDoesNotChangeOperation(t *testing.T) {
	for _, s := range []uiScreen{menu, confirm, result, running} {
		m := newUI(t.Context(), "en-US", request{}, nil)
		m.screen, m.selection, m.approve = s, 1, false
		m.target = request{Action: "install", Edition: "full", Port: 18081, Version: "v1.2.3", Manifest: strings.Repeat("b", 64)}
		target := m.target
		if v := ansi.Strip(m.View().Content); !strings.Contains(v, "Language") || !strings.Contains(v, "en-US") {
			t.Fatal(v)
		}
		m.key("l")
		picker := ansi.Strip(m.View().Content)
		for _, name := range []string{"简体中文", "English", "Español", "Português", "Français", "日本語"} {
			if !strings.Contains(picker, name) {
				t.Fatalf("missing %s: %s", name, picker)
			}
		}
		m.key("end")
		m.key("esc")
		if m.lang != "en-US" || m.screen != s || m.selection != 1 || m.approve || m.target != target {
			t.Fatal("cancel changed operation")
		}
		m.key("L")
		m.key("end")
		if m.key("enter") != nil || m.lang != "ja-JP" || m.screen != s || m.selection != 1 || m.approve || m.target != target {
			t.Fatal("select changed operation")
		}
		if !strings.Contains(ansi.Strip(m.View().Content), "ja-JP") {
			t.Fatal("missing selected locale")
		}
	}
}

func TestUILanguageCompactKeyboardNavigation(t *testing.T) {
	t.Setenv("NO_COLOR", "1")
	for _, lang := range languages {
		m := newUI(t.Context(), lang, request{}, nil)
		m.Update(tea.WindowSizeMsg{Width: 26, Height: 8})
		m.key("l")
		if v := m.View().Content; !strings.Contains(v, lang) || !strings.Contains(v, "1/7") {
			t.Fatal(v)
		}
		for i := 0; i <= len(languages); i++ {
			v := m.View().Content
			if !strings.Contains(v, "›") || len(strings.Split(v, "\n")) > 7 || strings.Contains(v, "\033") || !strings.Contains(v, "Esc") {
				t.Fatalf("%s %s", lang, v)
			}
			for _, line := range strings.Split(v, "\n") {
				if ansi.StringWidth(line) > 25 {
					t.Fatal("overflow", line)
				}
			}
			m.key("down")
		}
	}
}

func TestUILanguageWhilePreviewCompletesNeedsSeparateInstallApproval(t *testing.T) {
	var calls []request
	preview := []event{{Type: "release", Version: "v1.0.0", Manifest: strings.Repeat("b", 64)}, {Type: "port", Port: 18081}, {Type: "finish"}}
	m := newUI(t.Context(), "en-US", request{}, uiScript(&calls, preview))
	m.setInstance(event{Code: "fresh"})
	m.loadLanguage("en-US", "", filepath.Join(t.TempDir(), "language"))
	cmd := m.key("enter")
	m.key("l")
	m.key("down")
	uiDrain(t, m, cmd)
	if m.screen != confirm || !m.language.open {
		t.Fatal("late result dismissed language selector")
	}
	m.key("enter")
	if m.lang != "zh-CN" || m.screen != confirm || len(calls) != 1 || calls[0].Action != "plan" || !strings.Contains(m.View().Content, "18081") {
		t.Fatal("language switch approved installation")
	}
}

func TestTerminalLocalePrecedence(t *testing.T) {
	t.Setenv("LANG", "fr_FR.UTF-8")
	t.Setenv("LC_MESSAGES", "ja_JP.UTF-8")
	t.Setenv("LC_ALL", "pt_BR.UTF-8")
	for _, tc := range []struct{ key, lang string }{{"LC_ALL", "pt-BR"}, {"LC_MESSAGES", "ja-JP"}, {"LANG", "fr-FR"}} {
		if locale(terminalLocale()) != tc.lang {
			t.Fatal(tc.key, terminalLocale())
		}
		t.Setenv(tc.key, "")
	}
}
