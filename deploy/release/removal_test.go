package main

import (
	"strings"
	"testing"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
)

func removalFixture(t *testing.T, lang string, calls *[]request, replies ...[]event) *managerUI {
	t.Helper()
	m := newUI(t.Context(), lang, request{}, uiScript(calls, replies...))
	m.setInstance(event{Type: "overview", Code: "stopped", Version: "v0.3.16", Edition: "core", Port: 18081, Address: "http://localhost:18081"})
	m.key("end")
	m.key("enter")
	if len(*calls) != 0 || m.screen == confirm || m.screen == running {
		t.Fatal("uninstall must ask about data first")
	}
	return m
}

func TestRemovalPreviewRequiresFreshTypedApproval(t *testing.T) {
	preview, _ := parseSummary("check-purge", []byte(purgePreviewJSON("core", "/opt/linksense", testFullVolumes, testCoreNetworks)))
	finish := event{Type: "finish"}
	for _, lang := range languages {
		var calls []request
		m := removalFixture(t, lang, &calls, []event{preview, finish}, []event{{Type: "failure", Code: "invalid_config"}, {Type: "finish", Exit: 1}}, []event{preview, finish}, []event{finish})
		m.key("down")
		uiDrain(t, m, m.key("enter"))
		view := ansi.Strip(m.View().Content)
		if len(calls) != 1 || calls[0] != (request{Action: "check-purge"}) {
			t.Fatalf("unexpected preview calls %v", calls)
		}
		for _, s := range strings.Fields("/opt/linksense purge " + testFullVolumes + " " + testCoreNetworks) {
			if !strings.Contains(view, s) {
				t.Fatalf("%s missing %s: %s", lang, s, view)
			}
		}
		if strings.Contains(view, preview.Scope.Digest) {
			t.Fatal("disclosed scope hash")
		}
		m.Update(tea.PasteMsg{Content: "purge"})
		for _, input := range []string{"", "purge!", "PURGE", "pur", " purge"} {
			for _, r := range input {
				m.key(string(r))
			}
			if m.key("enter") != nil || m.screen == running {
				t.Fatalf("accepted %q in %s", input, lang)
			}
			m.key("ctrl+u")
		}
		for _, r := range "purgex" {
			m.key(string(r))
		}
		m.key("backspace")
		m.Update(tea.KeyPressMsg{Code: tea.KeyEnter, IsRepeat: true})
		if m.screen == running || len(calls) != 1 {
			t.Fatal("repeat approved removal")
		}
		uiDrain(t, m, m.key("enter"))
		if len(calls) != 2 || calls[1] != (request{Action: "purge", PurgeDigest: preview.Scope.Digest, Confirmation: "purge"}) || m.exit == 0 || m.target.Confirmation != "" || m.target.PurgeDigest != "" {
			t.Fatalf("lost approval contract %v", calls)
		}
		uiDrain(t, m, m.key("r"))
		if len(calls) != 3 || calls[2] != (request{Action: "check-purge"}) || m.key("enter") != nil {
			t.Fatal("retry reused destructive consent")
		}
		for _, r := range "purge" {
			m.key(string(r))
		}
		uiDrain(t, m, m.key("enter"))
		if len(calls) != 4 || calls[3] != calls[1] || m.exit != 0 || m.screen != result {
			t.Fatal("second confirmation failed")
		}
	}
}

func TestRemovalRejectsStaleFailedAndCancelledPreviews(t *testing.T) {
	preview, _ := parseSummary("check-purge", []byte(purgePreviewJSON("core", "/opt/linksense", testCoreVolumes, testCoreNetworks)))
	stale := preview
	stale.Version = "v0.3.17"
	finish := event{Type: "finish"}
	for _, reply := range [][]event{{stale, finish}, {preview, preview, finish}, {finish}, {preview, {Type: "finish", Exit: 1}}, nil} {
		var calls []request
		m := removalFixture(t, "zh-CN", &calls, reply)
		m.key("down")
		uiDrain(t, m, m.key("enter"))
		if m.screen != result || m.exit == 0 || len(calls) != 1 || strings.Contains(m.View().Content, "linksense-postgres") {
			t.Fatal("accepted invalid scope")
		}
	}
	for _, lang := range languages {
		var calls []request
		m := removalFixture(t, lang, &calls, []event{preview, finish})
		m.key("down")
		m.key("esc")
		if m.screen != menu || len(calls) != 0 {
			t.Fatal("cancel ran command")
		}
		m.key("enter")
		m.key("down")
		uiDrain(t, m, m.key("enter"))
		for _, size := range []tea.WindowSizeMsg{{Width: 26, Height: 8}, {Width: 40, Height: 12}, {Width: 88, Height: 25}} {
			m.Update(size)
			view := ansi.Strip(m.View().Content)
			if !strings.Contains(view, "Esc") || strings.Count(view, "\n") >= size.Height-1 {
				t.Fatalf("%s: %s", lang, view)
			}
			for _, row := range strings.Split(view, "\n") {
				if ansi.StringWidth(row) >= size.Width {
					t.Fatal(row)
				}
			}
		}
		for _, r := range "purge" {
			m.key(string(r))
		}
		m.key("esc")
		if m.screen != menu || len(calls) != 1 {
			t.Fatal("cancel retained approval")
		}
	}
}

func TestRetainedDoesNotOfferActiveServiceOrAnUpdate(t *testing.T) {
	m := newUI(t.Context(), "zh-CN", request{}, nil)
	instance, ok := parseSummary("overview", []byte(`{"state":"retained","edition":"core","version":"v0.3.16","http_port":18081,"public_base_url":"http://localhost:18081"}`))
	if !ok {
		t.Fatal("did not recognize keep-data uninstall")
	}
	m.setInstance(instance)
	view := ansi.Strip(m.View().Content)
	if strings.Contains(view, "http://") || strings.Contains(view, "启动服务") || strings.Contains(view, "升级") || !strings.Contains(view, "恢复") || !strings.Contains(view, "清理") {
		t.Fatalf("wrong recovery menu: %s", view)
	}
	m.key("enter")
	if m.screen != confirm || m.approve || m.target.Action != "repair" {
		t.Fatal("restore did not require a verified repair")
	}
}

func TestPurgeMustReviewAllPagesBeforeTyping(t *testing.T) {
	preview, _ := parseSummary("check-purge", []byte(purgePreviewJSON("core", "/opt/linksense", testFullVolumes, testCoreNetworks)))
	for _, lang := range languages {
		var calls []request
		m := removalFixture(t, lang, &calls, []event{preview, {Type: "finish"}})
		m.Update(tea.WindowSizeMsg{Width: 26, Height: 8})
		m.key("down")
		uiDrain(t, m, m.key("enter"))
		for _, r := range "purge" {
			m.key(string(r))
		}
		if m.key("enter") != nil || m.View().Cursor != nil || len(calls) != 1 {
			t.Fatal("unreviewed removal")
		}
		for range 16 {
			if m.View().Cursor != nil {
				break
			}
			m.key("pgdown")
		}
		if m.View().Cursor == nil || !strings.Contains(m.View().Content, "purge") || !strings.Contains(m.View().Content, "Esc") {
			t.Fatalf("missing final review %s", m.View().Content)
		}
		for _, r := range "purge" {
			m.key(string(r))
		}
		m.key("pgup")
		m.key("pgdown")
		if m.key("enter") != nil || len(calls) != 1 {
			t.Fatal("reused input when navigating back")
		}
		m.key("esc")
	}
}
