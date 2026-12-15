package main

import (
	"context"
	"fmt"
	"os/exec"
	"strings"
	"testing"
	"time"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
)

func TestManagerPrivateReports(t *testing.T) {
	overview := `{"state":"ready","edition":"full","version":"v0.3.9","http_port":18901,"public_base_url":"http://192.0.2.42:18901"}`
	update := fmt.Sprintf(`{"version":"v0.3.9","edition":"full","target":"v0.3.16","manifest_sha256":"%s"}`, strings.Repeat("b", 64))
	for _, tc := range []struct {
		action, data string
		valid        bool
	}{
		{"overview", overview, true}, {"overview", `{"state":"fresh"}`, true},
		{"overview", strings.Replace(overview, "ready", "fresh", 1), false},
		{"overview", strings.Replace(overview, "ready", "unexpected", 1), false},
		{"overview", strings.Replace(overview, "192.0.2.42", "[2001:db8::2]", 1), true},
		{"overview", strings.Replace(overview, "192.0.2.42", "user:secret@localhost", 1), false},
		{"overview", strings.Replace(overview, "18901\"}", "18901/?token=secret\"}", 1), false},
		{"overview", strings.Replace(overview, "18901\"}", "18901\\u001b[31m\"}", 1), false},
		{"check-update", update, true}, {"check-update", update + update, false},
		{"check-update", strings.Replace(update, "v0.3.16", "v0.3.9", 1), false},
		{"check-update", strings.Replace(update, "v0.3.16", "v0.3.16-rc.1", 1), false},
		{"check-update", strings.Replace(update, "bbbb", "x", 1), false},
	} {
		if _, ok := parseSummary(tc.action, []byte(tc.data)); ok != tc.valid {
			t.Errorf("%s %s: valid=%v", tc.action, tc.data, ok)
		}
	}
	if !protected("stop", 0) {
		t.Fatal("stop must wait for worker shutdown")
	}
}

func TestRefreshingStateCannotApproveAnObsoleteAction(t *testing.T) {
	m := newUI(t.Context(), "en-US", request{}, nil)
	m.checking = make(chan homeMsg)
	m.checkCancel = func() {}
	active := event{Type: "overview", Code: "ready", Edition: "core", Version: "v0.3.9", Port: 18901, Address: "http://192.0.2.42:18901"}
	m.setInstance(active)
	m.choose(request{Action: "stop"})
	m.key("right")
	stopped := active
	stopped.Code = "stopped"
	m.Update(homeMsg{source: m.checking, kind: "overview", report: stopped})
	if m.approve || m.screen != menu || !strings.Contains(m.View().Content, "Start services") || strings.Contains(m.View().Content, "Stop services") {
		t.Fatalf("operation survived a state change: %s", m.View().Content)
	}
	m.Update(homeMsg{source: make(chan homeMsg), kind: "overview", report: active})
	if m.instance.Code != "stopped" {
		t.Fatal("previous generation replaced newer state")
	}
}

func TestOriginalReleaseOnlyOffersUpgradeOrResume(t *testing.T) {
	for _, tc := range []struct{ state, action string }{{"legacy", "upgrade"}, {"legacy-pending", "resume"}} {
		t.Run(tc.state, func(t *testing.T) {
			data := fmt.Sprintf(`{"state":"%s","edition":"full","version":"v0.1.0","http_port":10080,"public_base_url":"http://192.0.2.42:10080"}`, tc.state)
			state, ok := parseSummary("overview", []byte(data))
			if !ok {
				t.Fatal("original state is no longer accessible from the menu")
			}
			if _, ok := parseSummary("overview", []byte(strings.Replace(data, "v0.1.0", "v0.2.0", 1))); ok {
				t.Fatal("accepted another release without a platform binding")
			}
			done := event{Type: "finish"}
			update := event{Type: "update", Edition: "full", Version: "v0.1.0", Target: "v0.3.16", Manifest: strings.Repeat("c", 64)}
			var calls []request
			m := newUI(t.Context(), "en-US", request{}, uiScript(&calls, []event{state, done}, []event{update, done}))
			cmd := m.Init()
			defer func() {
				m.checkCancel()
				m.background.Wait()
			}()
			messages := 2
			if tc.action == "upgrade" {
				messages++
			}
			for range messages {
				_, cmd = m.Update(cmd())
			}
			m.checkCancel()
			m.background.Wait()
			if len(calls) != messages-1 || calls[0].Action != "overview" || len(calls) > 1 && calls[1].Action != "check-update" {
				t.Fatalf("probed unsupported operations: %+v", calls)
			}
			if len(m.actions) != 2 || m.actions[0].Action != tc.action || m.actions[1].Action != "network" {
				t.Fatalf("unexpected legacy actions: %+v", m.actions)
			}
			m.key("d")
			if m.screen != menu || !strings.Contains(m.View().Content, "Full v0.1.0") {
				t.Fatal(m.View().Content)
			}
			m.key("u")
			if tc.action == "resume" {
				if m.screen != menu {
					t.Fatal("update shortcut overrode pending recovery")
				}
				m.key("enter")
			} else if m.target.Manifest != update.Manifest {
				t.Fatal("upgrade lost its reviewed manifest")
			}
			if m.screen != confirm || m.approve || m.target.Action != tc.action {
				t.Fatal("legacy operation bypassed review")
			}
		})
	}
}

func TestMonitorRechecksAfterStopAndOffersOnlyVerifiedUpdate(t *testing.T) {
	state := event{Type: "overview", Code: "ready", Edition: "core", Version: "v0.3.9", Port: 18901, Address: "http://192.0.2.42:18901"}
	update := event{Type: "update", Action: "check-update", Edition: "core", Version: "v0.3.9", Target: "v0.3.16", Manifest: strings.Repeat("b", 64)}
	done := event{Type: "finish"}
	stopped := state
	stopped.Code = "stopped"
	var calls []request
	m := newUI(t.Context(), "en-US", request{}, uiScript(&calls,
		[]event{state, done}, []event{{Type: "doctor", Code: "installed"}, done}, []event{update, done}, []event{done},
		[]event{stopped, done}, []event{done}))
	defer func() {
		if m.checkCancel != nil {
			m.checkCancel()
		}
		m.background.Wait()
	}()
	read := func(cmd tea.Cmd) {
		t.Helper()
		for range 3 {
			if cmd == nil {
				t.Fatal("lost background reader")
			}
			_, cmd = m.Update(cmd())
		}
	}
	read(m.Init())
	if m.update != update || m.selection != 0 {
		t.Fatal("missing update or changed selection", m.update)
	}
	for i, r := range m.actions {
		if r.Action == "upgrade" {
			m.selection = i
		}
	}
	m.key("enter")
	if m.approve || m.target.Version != update.Target || m.target.Manifest != update.Manifest {
		t.Fatal("menu bypassed reviewed update", m.target)
	}
	m.key("esc")
	for i, r := range m.actions {
		if r.Action == "stop" {
			m.selection = i
		}
	}
	m.key("enter")
	if m.screen != confirm || m.approve {
		t.Fatal("stop requires explicit approval")
	}
	m.key("right")
	uiDrain(t, m, m.key("enter"))
	read(m.key("esc"))
	m.checkCancel()
	m.background.Wait()
	if len(calls) != 6 || calls[2].Action != "check-update" || calls[3].Action != "stop" || calls[4].Action != "overview" {
		t.Fatalf("unexpected calls %+v", calls)
	}
	if m.update.Type != "" || strings.Contains(m.View().Content, "Stop services") || !strings.Contains(m.View().Content, "Start services") {
		t.Fatal(m.View().Content)
	}
	m.key("u")
	if m.screen != menu {
		t.Fatal("obsolete upgrade shortcut still active")
	}
}

func TestVerifiedUpgradeAndStatusViewsStayWithinTerminal(t *testing.T) {
	for _, lang := range languages {
		m := newUI(t.Context(), lang, request{}, nil)
		m.setInstance(event{Type: "overview", Code: "ready", Edition: "core", Version: "v0.3.9", Port: 18901, Address: "https://my.example.org"})
		m.metrics = hostMetrics{CPUs: 8, Load1: 1.2, MemoryTotal: 32 << 30, DiskTotal: 800 << 30}
		m.health = event{Type: "doctor", Code: "installed"}
		m.update = event{Type: "update", Edition: "core", Version: "v0.3.9", Target: "v0.3.16", Manifest: strings.Repeat("c", 64)}
		m.started = time.Now()
		m.target = m.upgradeRequest()
		m.progress.record(event{Type: "stage", Step: 4, Total: 9})
		m.progress.record(event{Type: "layer", Image: "POSTGRES", Layer: "ab12cd340def", Bytes: 4 << 20, Size: 17 << 20, Rate: 2 << 20})
		m.progress.record(event{Type: "layer", Image: "POSTGRES", Layer: "abcdcd340def", Bytes: 1 << 20, Size: 13 << 20})
		for _, screen := range []uiScreen{menu, confirm, running} {
			m.screen = screen
			for _, width := range []int{26, 38, 50, 80, 132} {
				for _, height := range []int{8, 9, 12, 16, 19, 20, 21, 23, 24, 26, 34} {
					m.width, m.height = width, height
					view := ansi.Strip(m.View().Content)
					if len(strings.Split(view, "\n")) >= height || screen == menu && !strings.Contains(view, "›") {
						t.Fatalf("%s %dx%d: overflow or hidden selection\n%s", lang, width, height, view)
					}
					if width == 80 && height == 24 && screen == running {
						for _, s := range []string{"4/9", labels["commit"].get(lang), "2.00 MiB/s", "7s", "Ctrl+C"} {
							if !strings.Contains(view, s) {
								t.Fatal(s, view)
							}
						}
					}
				}
			}
		}
	}
}

func TestReadOnlyProbesHandleNoUpdateAndCancellation(t *testing.T) {
	cmd := exec.Command("/bin/sh", "-c", "exit 0")
	if code := execute(t.Context(), cmd, "check-update", func(e event) { t.Errorf("no update produced %+v", e) }); code != 0 {
		t.Fatal(code)
	}
	for _, action := range []string{"check-update", "overview"} {
		ctx, cancel := context.WithTimeout(t.Context(), 150*time.Millisecond)
		cmd := exec.Command("/bin/sh", "-c", "trap '' TERM; sleep 3")
		before := time.Now()
		code := execute(ctx, cmd, action, func(e event) { t.Errorf("late event %+v", e) })
		cancel()
		if code != 130 || time.Since(before) > 2*time.Second {
			t.Fatal(action, code)
		}
	}
}

func TestMenuFollowsTrustedInstance(t *testing.T) {
	for _, tc := range []struct{ state, edition, want string }{
		{"fresh", "", "install/core install/full doctor network"},
		{"ready", "core", "status doctor network diagnose stop repair upgrade check-convert/full uninstall"},
		{"running", "full", "status doctor network diagnose stop repair upgrade check-convert/core uninstall"},
		{"starting", "core", "status doctor network diagnose stop repair upgrade check-convert/full uninstall"},
		{"stopped", "full", "status doctor network diagnose start repair upgrade check-convert/core uninstall"},
		{"retained", "full", "repair network diagnose uninstall"},
		{"pending", "core", "resume status doctor network diagnose"},
		{"unknown", "full", "status doctor network diagnose repair upgrade check-convert/core uninstall"},
		{"", "", "doctor network"},
	} {
		m := newUI(t.Context(), "en-US", request{}, nil)
		m.setInstance(event{Type: "overview", Code: tc.state, Edition: tc.edition, Version: "v0.3.9", Port: 18901, Address: "http://192.0.2.42:18901"})
		var actions []string
		for _, r := range m.actions {
			actions = append(actions, strings.TrimSuffix(r.Action+"/"+r.Edition, "/"))
		}
		if strings.Join(actions, " ") != tc.want {
			t.Errorf("%s got %v want %s", tc.state, actions, tc.want)
		}
	}
}

func TestDashboardVersionsAndUpdateRequireOptIn(t *testing.T) {
	for _, lang := range languages {
		var calls []request
		m := newUI(t.Context(), lang, request{}, uiScript(&calls, []event{{Type: "finish"}}))
		m.setInstance(event{Type: "overview", Code: "ready", Edition: "full", Version: "v0.3.9", Port: 18901, Address: "http://192.0.2.42:18901"})
		m.metrics = hostMetrics{CPUs: 8, Load1: 1.25, MemoryAvailable: 6 << 30, MemoryTotal: 16 << 30, DiskAvailable: 73 << 30, DiskTotal: 200 << 30}
		m.update = event{Type: "update", Edition: "full", Version: "v0.3.9", Target: "v0.3.16", Manifest: strings.Repeat("b", 64)}
		view := ansi.Strip(m.View().Content)
		for _, text := range []string{"Full", "v0.3.9", "v0.3.16", "http://192.0.2.42:18901", "CPU", "1.25", "16", "200", m.text("updateAvailable"), actionLabel(lang, "stop")} {
			if !strings.Contains(view, text) {
				t.Errorf("missing %q in %s", text, view)
			}
		}
		for _, size := range []tea.WindowSizeMsg{{Width: 26, Height: 8}, {Width: 40, Height: 13}, {Width: 80, Height: 24}} {
			m.Update(size)
			rows := strings.Split(m.View().Content, "\n")
			if len(rows) >= size.Height || !strings.Contains(m.View().Content, "›") || !strings.Contains(m.View().Content, "v0.3.16") {
				t.Fatalf("missing update, selection or height overflow: %s", m.View().Content)
			}
			for _, row := range rows {
				if ansi.StringWidth(row) >= size.Width {
					t.Fatal(row)
				}
			}
		}
		m.key("u")
		if m.screen != confirm || m.approve || !strings.Contains(m.View().Content, "v0.3.16") {
			t.Fatal("did not review pinned update")
		}
		m.key("enter")
		if m.screen != menu || len(calls) > 0 {
			t.Fatal("default selection ran an upgrade")
		}
		m.key("u")
		m.key("right")
		uiDrain(t, m, m.key("enter"))
		if len(calls) != 1 || calls[0] != (request{Action: "upgrade", Version: "v0.3.16", Manifest: strings.Repeat("b", 64)}) {
			t.Fatal(calls)
		}
	}
}
