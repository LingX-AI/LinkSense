package main

import (
	"strings"
	"testing"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
)

func TestFreshInstallSettingsRequireNewPreviewAndApproval(t *testing.T) {
	for _, edition := range []string{"core", "full"} {
		t.Run(edition, func(t *testing.T) {
			var calls []request
			digest := strings.Repeat("a", 64)
			plan := func(port int) []event {
				return []event{{Type: "release", Version: "v1.0.0", Manifest: digest}, {Type: "port", Port: port}, {Type: "finish"}}
			}
			m := newUI(t.Context(), "en-US", request{}, uiScript(&calls, plan(18082), plan(18190), []event{{Type: "finish"}}))
			m.setInstance(event{Code: "fresh"})
			if edition == "full" {
				m.key("down")
			}
			if !strings.Contains(ansi.Strip(m.View().Content), "e Edit") {
				t.Fatal(m.View().Content)
			}
			uiDrain(t, m, m.key("enter"))
			if m.screen != confirm || len(calls) != 1 || calls[0].Port != 0 {
				t.Fatalf("lost automatic preview: %+v", calls)
			}
			m.key("e")
			if m.View().Cursor == nil || !strings.Contains(m.View().Content, "18081") {
				t.Fatal(m.View().Content)
			}
			for _, c := range "18190" {
				uiKey(m, c)
			}
			m.key("tab")
			url := "https://links.example.org"
			m.Update(tea.PasteMsg{Content: url + "/"})
			uiDrain(t, m, m.key("enter"))
			if len(calls) != 2 || calls[1] != (request{Action: "plan", Edition: edition, Port: 18190, PublicURL: url}) || m.screen != confirm || !strings.Contains(m.View().Content, url) || !strings.Contains(m.View().Content, "18190") {
				t.Fatalf("updated settings skipped preview: %+v %s", calls, m.View().Content)
			}
			m.key("e")
			m.key("ctrl+u")
			m.key("esc")
			if m.screen != confirm || m.View().Cursor != nil || !strings.Contains(m.View().Content, "18190") {
				t.Fatal("cancel changed the preview")
			}
			m.key("right")
			uiDrain(t, m, m.key("enter"))
			if len(calls) != 3 || calls[2] != (request{Action: "install", Edition: edition, Port: 18190, PublicURL: url, Version: "v1.0.0", Manifest: digest}) {
				t.Fatalf("installation diverged from preview: %+v", calls)
			}
		})
	}
}

func TestSettingsRejectUnsafePasteAndKeepShortcutsInsideFields(t *testing.T) {
	for _, lang := range languages {
		var calls []request
		m := newUI(t.Context(), lang, request{Port: 18091, PublicURL: "https://example.org"}, uiScript(&calls))
		m.setInstance(event{Code: "fresh"})
		m.key("e")
		m.key("ctrl+u")
		m.Update(tea.PasteMsg{Content: "65536"})
		if cmd := m.key("enter"); cmd != nil || m.View().Cursor == nil || !strings.Contains(m.View().Content, "65535") {
			t.Fatal(m.View().Content)
		}
		m.key("ctrl+u")
		m.key("tab")
		m.key("ctrl+u")
		for _, s := range []string{"https://example.org?token=secret", "https://person:secret@host", "bad\x1b[31msecret", "https://example.org\nsecret", "https://" + strings.Repeat("a", 500)} {
			m.Update(tea.PasteMsg{Content: s})
			if cmd := m.key("enter"); cmd != nil || m.View().Cursor == nil || strings.Contains(m.View().Content, "secret") {
				t.Fatal("unsafe paste was displayed or submitted")
			}
			m.key("ctrl+u")
		}
		for _, c := range "https://lqr.example.org" {
			uiKey(m, c)
		}
		if m.language.open || m.View().Cursor == nil || !strings.Contains(m.View().Content, "https://lqr.example.org") {
			t.Fatal("shortcut intercepted address input")
		}
		m.key("end")
		m.key("left")
		m.key("backspace")
		uiKey(m, 'r')
		for _, sz := range []tea.WindowSizeMsg{{Width: 26, Height: 8}, {Width: 48, Height: 10}, {Width: 80, Height: 24}} {
			m.Update(sz)
			view := m.View()
			if view.Cursor == nil || view.Cursor.X >= sz.Width || view.Cursor.Y >= sz.Height || len(strings.Split(view.Content, "\n")) >= sz.Height {
				t.Fatal(view.Content)
			}
			for _, s := range strings.Split(view.Content, "\n") {
				if ansi.StringWidth(s) >= sz.Width {
					t.Fatal(s)
				}
			}
		}
		m.key("esc")
		if len(calls) > 0 || m.screen != menu || m.initial.Port != 18091 || m.initial.PublicURL != "https://example.org" {
			t.Fatal("edited installation without approval")
		}
	}
}

func TestPortConflictCanBeEditedWithoutStartingInstall(t *testing.T) {
	var calls []request
	m := newUI(t.Context(), "en-US", request{Port: 18123}, uiScript(&calls, []event{{Type: "failure", Code: "port"}, {Type: "finish", Exit: 1}}, []event{{Type: "port", Port: 18124}, {Type: "release", Version: "v1.0.0", Manifest: strings.Repeat("b", 64)}, {Type: "finish"}}))
	m.setInstance(event{Code: "fresh"})
	uiDrain(t, m, m.key("enter"))
	view := ansi.Strip(m.View().Content)
	if !strings.Contains(view, "18123") || !strings.Contains(view, "e Edit") || strings.Contains(view, "Failed (1)") {
		t.Fatal(view)
	}
	m.key("e")
	m.key("backspace")
	uiKey(m, '4')
	uiDrain(t, m, m.key("enter"))
	if m.screen != confirm || len(calls) != 2 || calls[1].Action != "plan" || calls[1].Port != 18124 {
		t.Fatal(calls)
	}
}

func TestSettingsCannotChangeExistingInstances(t *testing.T) {
	m := newUI(t.Context(), "en-US", request{}, nil)
	m.setInstance(event{Code: "fresh"})
	m.key("e")
	if m.View().Cursor == nil {
		t.Fatal("did not enter editor")
	}
	for _, s := range []string{"pending", "ready", "stopped", "unknown", "legacy"} {
		m.setInstance(event{Code: s, Edition: "core", Version: "v0.3.9"})
		m.key("e")
		if m.View().Cursor != nil || strings.Contains(ansi.Strip(m.View().Content), "e Edit") {
			t.Fatalf("offered editing during %s", s)
		}
	}
}

func TestPlanCannotSubstituteExplicitPort(t *testing.T) {
	var calls []request
	m := newUI(t.Context(), "en-US", request{Port: 18090}, uiScript(&calls, []event{{Type: "release", Version: "v1.0.0", Manifest: strings.Repeat("b", 64)}, {Type: "port", Port: 18091}, {Type: "finish"}}))
	m.setInstance(event{Code: "fresh"})
	uiDrain(t, m, m.key("enter"))
	if m.screen == confirm || m.exit == 0 {
		t.Fatal("approved a different port")
	}
}

func TestInstallSettingsFitEveryTerminalAndShowFixedDefaultWithOrigin(t *testing.T) {
	for _, lang := range languages {
		m := newUI(t.Context(), lang, request{PublicURL: "https://app.example.org"}, nil)
		m.setInstance(event{Code: "fresh"})
		if !strings.Contains(m.View().Content, "TCP 18081") {
			t.Errorf("origin prevents automatic fallback: %s", lang)
		}
		m.key("e")
		for _, w := range []int{26, 30, 37, 42, 50, 80, 120} {
			for h := 8; h <= 26; h++ {
				m.Update(tea.WindowSizeMsg{Width: w, Height: h})
				for range 2 {
					v := m.View()
					if len(strings.Split(v.Content, "\n")) >= h || !strings.Contains(v.Content, "Enter") || v.Cursor == nil || v.Cursor.Y >= h-1 {
						t.Fatalf("%s %dx%d\n%s", lang, w, h, v.Content)
					}
					m.key("tab")
				}
			}
		}
	}
}

func TestPortTakenAfterPreviewCanBeChangedOnlyBeforeWrites(t *testing.T) {
	for _, step := range []int{1, 5} {
		m := newUI(t.Context(), "en-US", request{Port: 19191}, nil)
		m.setInstance(event{Code: "fresh"})
		m.screen, m.target, m.exit = result, request{Action: "install", Edition: "full", Port: 19191}, 1
		m.progress.record(event{Type: "stage", Step: step, Total: 7})
		m.progress.record(event{Type: "failure", Code: "port"})
		m.progress.record(event{Type: "finish", Exit: 1})
		m.key("e")
		if (m.View().Cursor != nil) != (step == 1) {
			t.Fatalf("wrong recovery at step %d", step)
		}
	}
}
