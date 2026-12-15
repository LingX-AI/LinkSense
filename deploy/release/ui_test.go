package main

import (
	"context"
	"runtime"
	"strings"
	"testing"
	"time"

	tea "charm.land/bubbletea/v2"
	"github.com/charmbracelet/x/ansi"
)

func uiKey(m *managerUI, code rune) tea.Cmd {
	_, cmd := m.Update(tea.KeyPressMsg{Code: code})
	return cmd
}

func uiDrain(t *testing.T, m *managerUI, cmd tea.Cmd) {
	t.Helper()
	for m.screen == running {
		if cmd == nil {
			t.Fatal("lost event stream")
		}
		_, cmd = m.Update(cmd())
	}
}

func TestUIStartsLocalDoctorWithoutInstallingOrChangingSelection(t *testing.T) {
	for _, lang := range languages {
		for _, msg := range []event{{Type: "doctor", Code: "host"}, {Type: "doctor", Code: "installed"}, {Type: "failure", Code: "docker"}} {
			var calls []request
			finish := event{Type: "finish"}
			if msg.Type == "failure" {
				finish.Exit = 1
			}
			installation := event{Type: "overview", Code: "fresh"}
			if msg.Code == "installed" {
				installation = event{Type: "overview", Code: "ready", Version: "v1.0.0", Edition: "full"}
			}
			m := newUI(t.Context(), lang, request{Version: "v1.0.0"}, uiScript(&calls, []event{installation, {Type: "finish"}}, []event{msg, finish}))
			cmd := m.Init()
			if cmd == nil || m.screen != menu || !strings.Contains(m.View().Content, "Doctor") {
				t.Fatal("missing startup check")
			}
			_, cmd = m.Update(cmd())
			uiKey(m, tea.KeyDown)
			m.Update(cmd())
			m.checkCancel()
			m.background.Wait()
			view := ansi.Strip(m.View().Content)
			if m.screen != menu || m.selection != 1 || len(calls) != 2 || calls[0].Action != "overview" || calls[1] != (request{Action: "doctor"}) ||
				!strings.Contains(view, "Doctor") || strings.Contains(view, "✓") != (msg.Type == "doctor") {
				t.Fatalf("%s %s: %s", lang, msg.Code, view)
			}
			if len(strings.Split(view, "\n")) > 23 || !strings.Contains(view, "Full") {
				t.Fatal("automatic check displaced the user's choice")
			}
		}
	}
}

func TestUIDoctorNamesMissingToolsAndOffersRecheck(t *testing.T) {
	for _, lang := range languages {
		for code, component := range map[string]string{
			"docker_missing": "Docker CLI", "docker_context": "docker context",
			"docker_unreachable": "Docker Engine", "compose_missing": "Docker Compose",
		} {
			var calls []request
			m := newUI(t.Context(), lang, request{}, uiScript(&calls,
				[]event{{Type: "failure", Code: code}, {Type: "finish", Exit: 1}},
				[]event{{Type: "doctor", Code: "host"}, {Type: "finish"}},
			))
			m.health = event{Type: "failure", Code: code}
			uiDrain(t, m, m.key("d"))
			view := ansi.Strip(m.View().Content)
			if m.screen != result || !strings.Contains(view, component) || strings.Contains(view, "["+code+"]") ||
				strings.Contains(view, labels["failed"].get(lang)+" (1)") || !strings.Contains(view, "r ") {
				t.Fatalf("%s %s: %s", lang, code, view)
			}
			if code == "docker_missing" && (!strings.Contains(view, "https://docs.docker.com/") || strings.Contains(view, "✓")) {
				t.Fatalf("expected guidance without falsely checked items: %s", view)
			}
			uiDrain(t, m, m.key("r"))
			if len(calls) != 2 || calls[0].Action != "doctor" || calls[1].Action != "doctor" || m.exit != 0 ||
				!strings.Contains(m.View().Content, "✓") || strings.Contains(m.View().Content, "https://") {
				t.Fatalf("incorrect recheck: %v %s", calls, m.View().Content)
			}
		}
	}
}

func TestUISetupGuideIsExplicitAndRechecksTheSelectedEdition(t *testing.T) {
	for _, edition := range []string{"core", "full"} {
		var calls []request
		m := newUI(t.Context(), "en-US", request{}, uiScript(&calls,
			[]event{{Type: "failure", Code: "docker_missing"}, {Type: "finish", Exit: 1}},
			[]event{{Type: "release", Version: "v1.1.1", Manifest: strings.Repeat("c", 64)}, {Type: "port", Port: 18081}, {Type: "finish"}},
		))
		if m.key("o") != nil {
			t.Fatal("unexpected guide on startup")
		}
		uiDrain(t, m, m.choose(request{Action: "install", Edition: edition}))
		if view := ansi.Strip(m.View().Content); !strings.Contains(view, "Docker CLI not found") || strings.Contains(view, "Proceed") {
			t.Fatal(view)
		}
		// Inspect the command and simulate the OS response without opening a browser.
		if (m.key("o") != nil) != (runtime.GOOS == "darwin") || m.key("o") != nil {
			t.Fatal("wrong platform or duplicate browser action")
		}
		first := m.started
		if runtime.GOOS == "darwin" {
			m.Update(guideMsg{started: first, failed: true})
			if !strings.Contains(m.View().Content, "Copy the link") {
				t.Fatal("missing manual fallback")
			}
		}
		uiDrain(t, m, m.key("r"))
		m.Update(guideMsg{started: first, failed: true})
		if m.screen != confirm || m.guideFailed || m.key("o") != nil || len(calls) != 2 ||
			calls[0] != (request{Action: "plan", Edition: edition}) || calls[1] != calls[0] {
			t.Fatalf("recheck did not return to review: %v", calls)
		}
	}
}

func TestUISetupGuideCoversOnlyVerifiedDockerFindings(t *testing.T) {
	for _, code := range []string{"docker_missing", "docker_client", "docker_api", "compose_missing", "compose_old", "docker_context", "docker_unreachable"} {
		if _, valid := parseEvent("failure " + code); !valid {
			t.Fatalf("missing engine event %q", code)
		}
		for _, platform := range []string{"darwin", "linux"} {
			url := dockerGuide(code, platform)
			switch {
			case code == "docker_context" || code == "docker_unreachable":
				if url != "" {
					t.Fatal("connection problems should not suggest reinstallation")
				}
			case platform == "darwin":
				if url != macDockerGuide {
					t.Fatal(url)
				}
			case strings.HasPrefix(code, "compose"):
				if !strings.Contains(url, "/compose/install/linux/") {
					t.Fatal(url)
				}
			default:
				if !strings.Contains(url, "/engine/install/") {
					t.Fatal(url)
				}
			}
			for _, lang := range languages {
				if dockerIssues[code].get(lang) == "" || dockerNextStep(code, platform).get(lang) == "" {
					t.Fatalf("missing %s guidance for %s on %s", lang, code, platform)
				}
			}
		}
	}
}

func TestUIDoctorAdvisoryIsNotAnInteractiveCommandFailure(t *testing.T) {
	for _, code := range []string{"docker_missing", "compose_missing", "invalid_config", "operation_pending", "stability", "protocol", "engine"} {
		var calls []request
		m := newUI(t.Context(), "en-US", request{}, uiScript(&calls,
			[]event{{Type: "failure", Code: code}, {Type: "finish", Exit: 1}}))
		uiDrain(t, m, m.key("d"))
		m.key("q")
		if (m.exit != 0) != (code == "protocol" || code == "engine") {
			t.Fatalf("%s exit=%d", code, m.exit)
		}
	}
}

func TestUIForegroundPreviewSupersedesSlowDoctor(t *testing.T) {
	m := newUI(t.Context(), "en-US", request{}, func(ctx context.Context, r request, send func(event)) int {
		if r.Action == "overview" {
			send(event{Type: "overview", Code: "fresh"})
			send(event{Type: "finish"})
			return 0
		}
		if r.Action == "doctor" {
			<-ctx.Done()
			send(event{Type: "failure", Code: "docker"})
			send(event{Type: "finish", Exit: 130})
			return 130
		}
		send(event{Type: "failure", Code: "storage"})
		send(event{Type: "finish", Exit: 1})
		return 1
	})
	background := m.Init()
	if background == nil {
		t.Fatal("expected automatic Doctor")
	}
	_, background = m.Update(background())
	uiDrain(t, m, uiKey(m, tea.KeyEnter))
	m.Update(background())
	if v := ansi.Strip(m.View().Content); m.screen != result || m.target.Action != "plan" || !strings.Contains(v, "[storage]") || strings.Contains(v, "[docker]") {
		t.Fatalf("late startup result replaced preflight: %s", v)
	}
}

func uiScript(calls *[]request, responses ...[]event) runner {
	return func(ctx context.Context, r request, send func(event)) int {
		*calls = append(*calls, r)
		send(event{Type: "start", Action: r.Action})
		code := 0
		for _, e := range responses[len(*calls)-1] {
			e.Action = r.Action
			send(e)
			code = e.Exit
		}
		return code
	}
}

func TestUIInstallConfirmsPinnedPreviewAndRetriesSafely(t *testing.T) {
	var calls []request
	digest := strings.Repeat("a", 64)
	plan := []event{
		{Type: "release", Version: "v1.0.0", Manifest: digest}, {Type: "port", Port: 18901},
		{Type: "images", Missing: 1, Total: 8}, {Type: "finish"},
	}
	m := newUI(t.Context(), "zh-CN", request{}, uiScript(&calls, plan,
		[]event{{Type: "failure", Code: "pull"}, {Type: "finish", Exit: 1}}, plan, []event{{Type: "finish"}}))
	m.setInstance(event{Code: "fresh"})
	uiKey(m, tea.KeyDown)
	uiDrain(t, m, uiKey(m, tea.KeyEnter))
	if m.screen != confirm || len(calls) != 1 || calls[0] != (request{Action: "plan", Edition: "full"}) {
		t.Fatalf("plan selected: %+v", calls)
	}
	if v := m.View().Content; !strings.Contains(v, "v1.0.0") || !strings.Contains(v, "18901") {
		t.Fatal(v)
	}
	uiDrain(t, m, uiKey(m, tea.KeyEnter))
	want := request{Action: "install", Edition: "full", Version: "v1.0.0", Manifest: digest, Port: 18901}
	if len(calls) != 2 || calls[1] != want || m.screen != result || m.exit != 1 {
		t.Fatalf("unconfirmed target or incorrect exit: %+v", calls)
	}
	uiDrain(t, m, uiKey(m, 'r'))
	want.Action = "plan"
	if m.screen != confirm || len(calls) != 3 || calls[2] != want {
		t.Fatalf("unconfirmed retry: %+v", calls)
	}
	uiDrain(t, m, uiKey(m, tea.KeyEnter))
	if m.exit != 0 || m.screen != result || !strings.Contains(m.View().Content, "linksense credential") {
		t.Fatalf("missing next step: %s", m.View().Content)
	}
	if uiKey(m, 'r') != nil {
		t.Fatal("retry offered on success")
	}
}

func TestUIInstallShowsOneTimeCredentialAfterSuccess(t *testing.T) {
	token := strings.Repeat("a", 64)
	digest := strings.Repeat("b", 64)
	address := "http://192.0.2.8:18901"
	var calls []request
	m := newUI(t.Context(), "zh-CN", request{}, uiScript(&calls,
		[]event{{Type: "release", Version: "v1.0.0", Manifest: digest}, {Type: "port", Port: 18901}, {Type: "finish"}},
		[]event{{Type: "images", Total: 11}, {Type: "image", Image: "GATEWAY"}, {Type: "installed"}, {Type: "finish", Elapsed: 174000}},
		[]event{{Type: "credential", Code: "pending", Credential: token}, {Type: "finish"}},
		[]event{{Type: "address", Address: address}, {Type: "finish"}},
	))
	m.Update(tea.WindowSizeMsg{Width: 88, Height: 14})
	m.setInstance(event{Code: "fresh"})
	uiDrain(t, m, uiKey(m, tea.KeyEnter))
	if m.screen != confirm || m.approve != true {
		t.Fatalf("installation did not reach confirmation: %+v", m.target)
	}
	uiDrain(t, m, uiKey(m, tea.KeyEnter))
	view := ansi.Strip(m.View().Content)
	compact := strings.Join(strings.Fields(view), " ")
	if m.screen != result || m.exit != 0 || !strings.Contains(view, token) ||
		!strings.Contains(compact, strings.Join(strings.Fields("一次性初始化凭据"), " ")) ||
		!strings.Contains(compact, strings.Join(strings.Fields("创建首个管理员后立即失效"), " ")) {
		t.Fatal("credential was not shown after install")
	}
	if strings.Count(view, address) != 1 || strings.Index(view, address) > strings.Index(view, token) ||
		!strings.Contains(view, "安装完成") || !strings.Contains(view, "Core") || !strings.Contains(view, "v1.0.0") ||
		!strings.Contains(view, "02:54") || strings.Contains(view, m.text("verified")) || strings.Contains(view, "linksense address") {
		t.Error("expected a ready screen with the actual address before the credential and no transfer logs")
	}
	uiKey(m, 'h')
	if view := m.View().Content; strings.Contains(view, token) || !strings.Contains(view, address) {
		t.Error("h should hide only the credential")
	}
	uiKey(m, 'h')
	if !strings.Contains(m.View().Content, token) || len(calls) != 4 {
		t.Error("revealing the credential should not rerun an operation")
	}
}

func TestUICredentialLookupOnlyAfterCompletedInitialInstall(t *testing.T) {
	token := strings.Repeat("a1", 32)
	for _, tc := range []struct {
		action     string
		installed  bool
		exit       int
		wantLookup bool
	}{
		{"install", true, 0, true},
		{"resume", true, 0, true},
		{"resume", false, 0, false},
		{"resume", true, 1, false},
		{"upgrade", false, 0, false},
		{"repair", false, 0, false},
		{"convert", false, 0, false},
	} {
		var calls []request
		var events []event
		if tc.installed {
			events = append(events, event{Type: "installed"})
		}
		events = append(events, event{Type: "finish", Exit: tc.exit})
		m := newUI(t.Context(), "en-US", request{}, uiScript(&calls, events,
			[]event{{Type: "credential", Code: "pending", Credential: token}, {Type: "finish"}},
			[]event{{Type: "address", Address: "https://app.example.org"}, {Type: "finish"}}))
		uiDrain(t, m, m.start(request{Action: tc.action}))
		lookedUp := len(calls) == 3 && calls[1].Action == "credential" && calls[2].Action == "address"
		if lookedUp != tc.wantLookup || !tc.wantLookup && len(calls) != 1 ||
			strings.Contains(m.View().Content, "https://app.example.org") != tc.wantLookup ||
			strings.Contains(m.View().Content, token) != tc.wantLookup ||
			m.exit != tc.exit || m.target.Action != tc.action || m.progress.finish.Action != tc.action {
			t.Errorf("incorrect credential lookup or operation result for %+v, calls=%d", tc, len(calls))
		}
		m.key("esc")
		if m.progress.credential.Credential != "" || strings.Contains(m.View().Content, token) {
			t.Error("returning to the menu must discard the initialization credential")
		}
	}
}

func TestUIResumedInstallKeepsSuccessWhenCredentialUnavailable(t *testing.T) {
	var calls []request
	m := newUI(t.Context(), "en-US", request{}, uiScript(&calls,
		[]event{{Type: "installed"}, {Type: "finish"}},
		[]event{{Type: "failure", Code: "invalid_config"}, {Type: "finish", Exit: 1}},
		[]event{{Type: "address", Address: "https://app.example.org"}, {Type: "finish"}}))
	m.setInstance(event{Code: "pending", Edition: "full", Version: "v0.3.16", Port: 18081})
	uiDrain(t, m, m.start(request{Action: "resume"}))
	view := ansi.Strip(m.View().Content)
	if m.exit != 0 || !strings.Contains(view, "linksense credential") || strings.Contains(view, "invalid_config") ||
		!strings.Contains(view, "https://app.example.org") || !strings.Contains(view, "Full") || !strings.Contains(view, "v0.3.16") {
		t.Fatal("credential probe failure must preserve success and give the recovery command")
	}
}

func TestInstallResultFallsBackToAddressCommandWithoutLosingCredential(t *testing.T) {
	token := strings.Repeat("ad", 32)
	var calls []request
	m := newUI(t.Context(), "en-US", request{}, uiScript(&calls,
		[]event{{Type: "installed"}, {Type: "finish"}},
		[]event{{Type: "credential", Code: "pending", Credential: token}, {Type: "finish"}},
		[]event{{Type: "address", Address: "https://discard.example.org"}, {Type: "finish", Exit: 1}}))
	uiDrain(t, m, m.start(request{Action: "install", Edition: "core", Port: 19081}))
	view := ansi.Strip(m.View().Content)
	if m.exit != 0 || !strings.Contains(view, token) || !strings.Contains(view, "linksense address") || strings.Contains(view, "http") {
		t.Fatal("failed address probe must not display an unconfirmed URL or lose a valid credential")
	}
}

func TestUIWrappedCredentialCanBeCopiedWithoutIndentationOrPageBreaks(t *testing.T) {
	token := strings.Repeat("0123456789abcdef", 4)
	address := "http://192.0.2.8:18081"
	for _, lang := range languages {
		for _, width := range []int{26, 41, 64, 65, 69, 70, 80} {
			m := newUI(t.Context(), lang, request{}, nil)
			m.screen, m.target = result, request{Action: "install", Edition: "full", Port: 18081, Version: "v0.3.16"}
			m.progress.record(event{Type: "images", Total: 13})
			m.progress.record(event{Type: "image", Image: "DOCLING"})
			m.progress.record(event{Type: "probe", Code: "full"})
			m.progress.record(event{Type: "address", Address: address})
			m.progress.record(event{Type: "credential", Code: "pending", Credential: token})
			m.progress.record(event{Type: "finish"})
			m.Update(tea.WindowSizeMsg{Width: width, Height: 8})
			first := ansi.Strip(m.View().Content)
			if !strings.Contains(strings.ReplaceAll(first, "\n", ""), token) {
				t.Errorf("%s width %d: credential split by indentation or pagination", lang, width)
			}
			if !strings.Contains(first, address) || strings.Contains(first, "Docling") {
				t.Errorf("%s width %d: address hidden by transfer details or pagination", lang, width)
			}
			m.Update(tea.WindowSizeMsg{Width: width, Height: 40})
			if !strings.Contains(ansi.Strip(m.View().Content), "linksense credential") {
				t.Errorf("%s width %d: missing retrieval command", lang, width)
			}
		}
	}
}

func TestInstallResultLongOriginAndPrivacyAcrossResizes(t *testing.T) {
	origin := "https://" + strings.Repeat("tenant.", 9) + "example.org"
	token := strings.Repeat("1b", 32)
	for _, lang := range languages {
		m := newUI(t.Context(), lang, request{}, nil)
		m.color = false
		m.screen, m.target = result, request{Action: "install", Edition: "full", Port: 19081, Version: "v0.3.16"}
		m.progress.record(event{Type: "address", Address: origin})
		m.progress.record(event{Type: "credential", Code: "pending", Credential: token})
		m.progress.record(event{Type: "finish"})
		for _, width := range []int{26, 40, 55, 65, 80, 96} {
			m.Update(tea.WindowSizeMsg{Width: width, Height: 30})
			view := m.View().Content
			joined := strings.ReplaceAll(view, "\n", "")
			if strings.Contains(view, "\033") || !strings.Contains(joined, origin) || !strings.Contains(joined, token) {
				t.Fatalf("%s width %d: the URL and credential must remain copyable without colors", lang, width)
			}
			for _, row := range strings.Split(view, "\n") {
				if ansi.StringWidth(row) >= width {
					t.Fatalf("%s width %d: result overflow", lang, width)
				}
			}
		}
		m.Update(tea.WindowSizeMsg{Width: 26, Height: 8})
		if !strings.Contains(strings.ReplaceAll(m.View().Content, "\n", ""), token) {
			t.Fatal("a long origin must never push part of the credential off page one")
		}
		m.key("pgdown")
		m.key("h")
		m.Update(tea.KeyPressMsg{Code: 'h', IsRepeat: true})
		m.Update(tea.WindowSizeMsg{Width: 88, Height: 24})
		if m.page != 0 || strings.Contains(m.View().Content, token) || !strings.Contains(m.View().Content, origin) {
			t.Fatal("a resize or held key must not reveal a hidden credential")
		}
		m.key("h")
		m.key("q")
		if strings.Contains(m.View().Content, token) || m.progress.credential.Credential != "" {
			t.Fatal("the final exit frame must not contain the credential")
		}
	}
}

func TestUIInstallCredentialStatesAndFallback(t *testing.T) {
	token := strings.Repeat("a", 64)
	for _, lang := range languages {
		for _, tc := range []struct {
			credential event
			want       string
			showsToken bool
		}{
			{event{Type: "credential", Code: "pending", Credential: token}, labels["credentialTitle"].get(lang), true},
			{event{Type: "credential", Code: "expired"}, labels["credentialExpired"].get(lang), false},
			{event{Type: "credential", Code: "not_required"}, labels["credentialNotRequired"].get(lang), false},
			{event{Type: "credential", Code: "unavailable"}, labels["credentialRetrieve"].get(lang), false},
		} {
			m := newUI(t.Context(), lang, request{}, nil)
			m.screen, m.target, m.exit = result, request{Action: "install", Edition: "core"}, 0
			m.progress.finish = event{Type: "finish"}
			m.progress.record(tc.credential)
			m.color = true
			view := m.View().Content
			plain := ansi.Strip(view)
			plainNoSpace := strings.Join(strings.Fields(plain), "")
			wantNoSpace := strings.Join(strings.Fields(tc.want), "")
			if !strings.Contains(plainNoSpace, wantNoSpace) || strings.Contains(plain, token) != tc.showsToken {
				t.Fatalf("%s %s: %s", lang, tc.credential.Code, plain)
			}
			if tc.showsToken {
				if !strings.Contains(view, "\x1b[1;36m"+token) {
					t.Fatalf("%s: credential lacks emphasis", lang)
				}
				expires := strings.Join(strings.Fields(labels["credentialExpires"].get(lang)), "")
				if !strings.Contains(plainNoSpace, expires) {
					t.Fatalf("%s: missing credential expiry warning: %s", lang, plain)
				}
			}
			m.Update(tea.WindowSizeMsg{Width: 26, Height: 8})
			for _, row := range strings.Split(m.View().Content, "\n") {
				if ansi.StringWidth(row) > 26 {
					t.Fatalf("%s %s: narrow credential row overflows: %q", lang, tc.credential.Code, row)
				}
			}
		}
	}
}

func TestUIIncompleteOrFailedPlanNeverOffersInstall(t *testing.T) {
	for _, plan := range [][]event{
		{{Type: "release", Version: "v1.0.0"}, {Type: "port", Port: 18081}, {Type: "finish"}},
		{{Type: "release", Version: "v1.0.0", Manifest: strings.Repeat("a", 64)}, {Type: "finish"}},
		{{Type: "finish", Exit: 77}}, {},
	} {
		var calls []request
		m := newUI(t.Context(), "en-US", request{}, uiScript(&calls, plan))
		m.setInstance(event{Code: "fresh"})
		uiDrain(t, m, uiKey(m, tea.KeyEnter))
		if m.screen != result || m.exit == 0 || len(calls) != 1 || calls[0].Action != "plan" {
			t.Fatalf("accepted invalid plan: %+v", plan)
		}
	}
}

func TestUIUninstallAndConversionRequireDeliberateApproval(t *testing.T) {
	var calls []request
	ok := []event{{Type: "finish"}}
	digest := strings.Repeat("a", 64)
	check := []event{{Type: "port", Port: 18901}, {Type: "release", Version: "v1.0.0", Manifest: digest}, {Type: "finish"}}
	m := newUI(t.Context(), "zh-CN", request{}, uiScript(&calls, ok, check, ok))
	m.setInstance(event{Code: "ready", Edition: "full"})
	uiKey(m, tea.KeyEnd)
	uiKey(m, tea.KeyEnter)
	if len(calls) != 0 || !strings.Contains(m.View().Content, "删除数据") {
		t.Fatal("uninstall did not ask what to do with data")
	}
	uiKey(m, tea.KeyEnter)
	if m.screen != confirm || m.approve {
		t.Fatal("unsafe default for uninstall")
	}
	uiKey(m, tea.KeyEnter)
	if m.screen != menu || len(calls) > 0 {
		t.Fatal("uninstall ran on default confirm")
	}
	uiKey(m, tea.KeyEnter)
	uiKey(m, tea.KeyEnter)
	uiKey(m, tea.KeyRight)
	uiDrain(t, m, uiKey(m, tea.KeyEnter))
	if calls[0] != (request{Action: "uninstall"}) {
		t.Fatalf("unexpected action: %+v", calls)
	}
	uiKey(m, tea.KeyEsc)
	uiKey(m, tea.KeyUp)
	uiKey(m, tea.KeyEnter)
	uiKey(m, tea.KeyTab)
	uiDrain(t, m, uiKey(m, tea.KeyEnter))
	if len(calls) != 2 || calls[1] != (request{Action: "check-convert", Edition: "core"}) || m.screen != confirm || m.approve {
		t.Fatalf("unexpected conversion: %+v", calls)
	}
	uiKey(m, tea.KeyRight)
	uiDrain(t, m, uiKey(m, tea.KeyEnter))
	if calls[2] != (request{Action: "convert", Edition: "core", Version: "v1.0.0", Manifest: digest}) {
		t.Fatalf("wrong target: %+v", calls)
	}
}

func TestUIConversionRequiresCompleteReleaseCheck(t *testing.T) {
	for _, check := range [][]event{
		{{Type: "finish"}},
		{{Type: "release", Version: "v1.0.0"}, {Type: "finish"}},
		{{Type: "release", Manifest: strings.Repeat("a", 64)}, {Type: "finish"}},
		{{Type: "release", Version: "v1.0.0", Manifest: strings.Repeat("a", 64)}, {Type: "finish", Exit: 1}},
	} {
		var calls []request
		m := newUI(t.Context(), "en-US", request{}, uiScript(&calls, check))
		uiDrain(t, m, m.start(request{Action: "check-convert", Edition: "full"}))
		if m.screen != result || m.exit == 0 || len(calls) != 1 || m.target.Action != "check-convert" {
			t.Fatalf("accepted incomplete check: %+v", check)
		}
	}
}

func TestUIConversionRetryReviewsNewManifestBeforeProceeding(t *testing.T) {
	var calls []request
	first := event{Type: "release", Version: "v1.0.0", Manifest: strings.Repeat("a", 64)}
	next := event{Type: "release", Version: "v1.0.1", Manifest: strings.Repeat("b", 64)}
	check := func(release event) []event {
		return []event{release, {Type: "storage", Available: 80000, Required: 43000}, {Type: "images", Total: 12, Missing: 11}, {Type: "finish"}}
	}
	m := newUI(t.Context(), "fr-FR", request{}, uiScript(&calls, check(first),
		[]event{{Type: "failure", Code: "invalid_config"}, {Type: "finish", Exit: 1}}, check(next), []event{{Type: "finish"}}))
	m.Update(tea.WindowSizeMsg{Width: 26, Height: 8})
	preview := request{Action: "check-convert", Edition: "full"}
	m.choose(preview)
	for i, release := range []event{first, next} {
		if i > 0 {
			uiKey(m, 'r')
		}
		if m.screen != confirm || m.approve || m.target != preview {
			t.Fatalf("stale or unapproved check: %+v", m.target)
		}
		uiKey(m, tea.KeyRight)
		uiDrain(t, m, uiKey(m, tea.KeyEnter))
		if m.screen != confirm || m.approve || !strings.Contains(m.View().Content, release.Version) {
			t.Fatalf("missing reviewed release: %s", m.View().Content)
		}
		uiKey(m, tea.KeyRight)
		uiDrain(t, m, uiKey(m, tea.KeyEnter))
		want := request{Action: "convert", Edition: "full", Version: release.Version, Manifest: release.Manifest}
		if len(calls) != 2*i+2 || calls[2*i] != preview || calls[2*i+1] != want {
			t.Fatalf("wrong conversion: %+v", calls)
		}
	}
	if m.exit != 0 || m.screen != result {
		t.Fatalf("retry failed: %s", m.View().Content)
	}
}

func TestUICancelDrainsBackendAndProtectsMigration(t *testing.T) {
	for _, step := range []int{4, 7} {
		seen := make(chan context.Context, 1)
		release := make(chan struct{})
		m := newUI(t.Context(), "en-US", request{}, func(ctx context.Context, r request, send func(event)) int {
			seen <- ctx
			send(event{Type: "stage", Action: r.Action, Step: step, Total: 9})
			<-release
			code := 0
			if ctx.Err() != nil {
				code = 130
			}
			send(event{Type: "finish", Action: r.Action, Exit: code})
			return code
		})
		cmd := m.start(request{Action: "upgrade"})
		ctx := <-seen
		_, cmd = m.Update(cmd())
		for _, key := range []tea.KeyPressMsg{{Code: 'c', Mod: tea.ModCtrl}, {Code: 'c', Mod: tea.ModCtrl}, {Code: tea.KeyEnter}, {Code: 'q'}, {Code: 'r'}} {
			if _, extra := m.Update(key); extra != nil || m.screen != running {
				t.Fatal("exited or started duplicate operation before cleanup")
			}
		}
		if (ctx.Err() != nil) != (step == 4) {
			t.Errorf("step %d cancellation state: %v", step, ctx.Err())
		}
		close(release)
		uiDrain(t, m, cmd)
		if m.screen != result || (m.exit == 130) != (step == 4) {
			t.Fatalf("incorrect exit: %d", m.exit)
		}
	}
}

func TestUIProgressCountsOnlyVerifiedImages(t *testing.T) {
	m := newUI(t.Context(), "en-US", request{}, nil)
	m.progress.record(event{Type: "images", Missing: 3, Total: 4})
	for _, typ := range []string{"pull", "layer", "pull"} {
		m.progress.record(event{Type: typ, Image: "API", Source: "origin", Bytes: 1, Size: 4})
		if len(m.progress.verified) != 0 {
			t.Fatal("pending pull counted as complete")
		}
	}
	for range 2 {
		m.progress.record(event{Type: "image", Image: "API", Source: "origin"})
	}
	if len(m.progress.verified) != 1 {
		t.Fatal("verified image counted twice")
	}
}

func TestUIReplacesThePreviewCountWithLiveProgressAndRetainsVerifiedProbes(t *testing.T) {
	m := newUI(t.Context(), "zh-CN", request{}, nil)
	m.target = request{Action: "install", Edition: "full", Port: 18081, Version: "v0.3.16"}
	m.screen = confirm
	m.progress.record(event{Type: "images", Missing: 12, Total: 13})
	if !strings.Contains(m.View().Content, "12/13") {
		t.Fatal("show the download estimate before confirmation")
	}
	m.screen, m.started = running, time.Now()
	m.progress.record(event{Type: "image", Image: "BUSYBOX", Source: "cache"})
	m.progress.record(event{Type: "image", Image: "POSTGRES", Source: "origin"})
	for _, step := range []int{4, 6} {
		m.progress.record(event{Type: "stage", Step: step, Total: 7})
		if v := m.View().Content; strings.Contains(v, "12/13") || !strings.Contains(v, " 2/13") {
			t.Errorf("stale preview during stage %d", step)
		}
	}
	for _, observed := range []bool{false, true} {
		if observed {
			m.progress.record(event{Type: "probe", Code: "full"})
		}
		m.screen = result
		m.progress.record(event{Type: "finish"})
		if strings.Contains(m.View().Content, "OCR · Docling") != observed {
			t.Errorf("Full capability result must reflect an observed probe, got observed=%v", observed)
		}
	}
}

func TestUITranslationsAndNarrowViewport(t *testing.T) {
	t.Setenv("NO_COLOR", "1")
	for key, label := range uiLabels {
		for _, s := range label {
			if s == "" {
				t.Fatalf("incomplete text: %s", key)
			}
		}
		if label.get("unknown") != label[0] {
			t.Fatalf("missing fallback: %s", key)
		}
	}
	for _, lang := range languages {
		m := newUI(t.Context(), lang, request{}, nil)
		for _, size := range []tea.WindowSizeMsg{{Width: 80, Height: 24}, {Width: 37, Height: 10}, {Width: 15, Height: 5}} {
			m.Update(size)
			m.setInstance(event{Code: "ready", Edition: "full"})
			m.selection = len(m.actions) - 1
			m.target = m.actions[m.selection]
			for _, s := range []uiScreen{menu, confirm, running, result} {
				m.screen = s
				view := m.View().Content
				rows := strings.Split(view, "\n")
				if strings.Contains(view, "\033") || len(rows) > size.Height {
					t.Fatalf("height/NO_COLOR: %q", view)
				}
				for _, row := range rows {
					if ansi.StringWidth(row) > size.Width {
						t.Fatalf("%s %d: %q", lang, size.Width, row)
					}
				}
				if s == menu && size.Width > 30 && !strings.Contains(view, "›") {
					t.Fatalf("selection hidden: %s", view)
				}
			}
		}
	}
}

func TestUIShortTerminalPreservesReviewedTargetAndRequiresDistinctEnter(t *testing.T) {
	var calls []request
	m := newUI(t.Context(), "fr-FR", request{}, uiScript(&calls, []event{
		{Type: "release", Version: "v1.0.0", Manifest: strings.Repeat("a", 64)},
		{Type: "port", Port: 18901},
		{Type: "memory", Available: 16384, Required: 8192},
		{Type: "storage", Available: 95000, Required: 43000},
		{Type: "storage", Available: 80000, Required: 43000},
		{Type: "images", Total: 12, Missing: 11},
		{Type: "finish"},
	}))
	m.setInstance(event{Code: "fresh"})
	m.Update(tea.WindowSizeMsg{Width: 29, Height: 8})
	uiDrain(t, m, uiKey(m, tea.KeyEnter))
	if v := m.View().Content; !strings.Contains(v, "v1.0.0") || !strings.Contains(v, "18901") || !strings.Contains(v, "Core") {
		t.Fatal(v)
	}
	if _, cmd := m.Update(tea.KeyPressMsg{Code: tea.KeyEnter, IsRepeat: true}); cmd != nil || m.screen != confirm {
		t.Fatal("key repeat approved install")
	}
	uiKey(m, tea.KeyEsc)
	if m.screen != menu || len(calls) != 1 {
		t.Fatal("Esc failed to abandon the plan")
	}
}

func TestUIProtectedActionsDoNotOfferCancellation(t *testing.T) {
	for _, action := range []string{"start", "stop", "uninstall"} {
		m := newUI(t.Context(), "en-US", request{}, nil)
		m.screen, m.target = running, request{Action: action}
		m.cancel = func() { t.Fatal("unexpected cancel") }
		if strings.Contains(m.View().Content, "Ctrl+C") {
			t.Fatal("invalid cancel hint")
		}
		m.Update(tea.KeyPressMsg{Code: 'c', Mod: tea.ModCtrl})
	}
}

func TestUIConversionTargetsRemainDistinctOnNarrowSSH(t *testing.T) {
	for _, lang := range languages {
		m := newUI(t.Context(), lang, request{}, nil)
		m.Update(tea.WindowSizeMsg{Width: 26, Height: 8})
		for _, edition := range []string{"core", "full"} {
			m.setInstance(event{Code: "ready", Edition: edition})
			for i, action := range m.actions {
				if action.Action != "check-convert" {
					continue
				}
				m.selection = i
				if !strings.Contains(strings.ToLower(m.View().Content), action.Edition) {
					t.Fatalf("hidden %s target: %s", action.Edition, m.View().Content)
				}
			}
		}
	}
}

func TestUIStatusAndDiagnosticsSurfaceResults(t *testing.T) {
	for _, check := range []struct {
		action   string
		response event
		want     string
	}{
		{"status", event{Type: "status", Version: "v0.3.15", Edition: "core", Code: "pending", Port: 18081}, labels["pending"].get("en-US")},
		{"status", event{Type: "status", Version: "v0.3.15", Edition: "core", Code: "unavailable", Port: 18081}, labels["unavailable"].get("en-US")},
		{"diagnose", event{Type: "archive", Archive: "linksense-diagnostics.tar.gz"}, "linksense-diagnostics.tar.gz"},
	} {
		var calls []request
		m := newUI(t.Context(), "en-US", request{}, uiScript(&calls, []event{check.response, {Type: "finish"}}))
		uiDrain(t, m, m.start(request{Action: check.action}))
		view := m.View().Content
		if !strings.Contains(view, check.want) || (check.action == "status" && strings.Contains(view, labels["done"].get("en-US"))) {
			t.Fatalf("ambiguous outcome: %s", view)
		}
	}
}

func TestUIStatusMissingGuidesFirstInstallWithoutMaskingDamage(t *testing.T) {
	for _, lang := range languages {
		for _, code := range []string{"missing", "invalid_config", "permissions"} {
			var calls []request
			m := newUI(t.Context(), lang, request{}, uiScript(&calls, []event{
				{Type: "failure", Code: code}, {Type: "finish", Exit: 1},
			}))
			uiDrain(t, m, m.start(request{Action: "status"}))
			view := ansi.Strip(m.View().Content)
			guidance := strings.Contains(view, "Core") && strings.Contains(view, "Full") && strings.Contains(view, "LINKSENSE_INSTALL_DIR")
			genericFailure := strings.Contains(view, labels["failed"].get(lang)+" (1)")
			if m.exit != 1 || guidance != (code == "missing") || genericFailure != (code != "missing") {
				t.Errorf("%s %s: %s", lang, code, view)
			}
			if !guidance && !strings.Contains(view, "["+code+"]") {
				t.Errorf("lost failure code: %s", view)
			}
			uiKey(m, tea.KeyEsc)
			if m.screen != menu || len(calls) != 1 {
				t.Fatal("status must not start an installation")
			}
		}
	}
}

func TestUICompactMenuAndConfirmationKeepAllControls(t *testing.T) {
	for _, lang := range languages {
		m := newUI(t.Context(), lang, request{}, nil)
		m.Update(tea.WindowSizeMsg{Width: 26, Height: 8})
		for _, color := range []bool{true, false} {
			m.color = color
			m.screen = menu
			if view := ansi.Strip(m.View().Content); !strings.Contains(view, "↑↓") || !strings.Contains(view, "q") {
				t.Errorf("%s: navigation hints clipped: %s", lang, view)
			}
			m.screen, m.target = confirm, request{Action: "uninstall"}
			if view := ansi.Strip(m.View().Content); !strings.Contains(view, m.text("back")) || !strings.Contains(view, m.text("apply")) || !strings.Contains(view, "Esc") {
				t.Errorf("%s: approval or escape hidden: %s", lang, view)
			}
		}
	}
}

func TestUIShortTerminalStartsWithTheQuestionAndPagesForward(t *testing.T) {
	m := newUI(t.Context(), "en-US", request{}, nil)
	m.Update(tea.WindowSizeMsg{Width: 26, Height: 8})
	m.choose(request{Action: "uninstall"})
	first := ansi.Strip(m.View().Content)
	if !strings.Contains(first, "Stops services") || !strings.Contains(first, "1/2") {
		t.Fatalf("confirmation starts mid-sentence: %s", first)
	}
	uiKey(m, tea.KeyPgDown)
	last := ansi.Strip(m.View().Content)
	if !strings.Contains(last, "are kept.") || !strings.Contains(last, "2/2") || strings.Contains(last, "Stops services") || m.approve {
		t.Fatalf("approval changed or page duplicated: %s", last)
	}
	uiKey(m, tea.KeyPgUp)
	if ansi.Strip(m.View().Content) != first {
		t.Fatal("Page Up did not return to the first page")
	}
	m.screen, m.target, m.exit = result, request{Action: "status"}, 1
	m.progress.facts = []event{{Type: "failure", Code: "missing"}}
	m.progress.finish = event{Type: "finish", Exit: 1}
	if view := ansi.Strip(m.View().Content); !strings.Contains(view, "No LinkSense installation") || !strings.Contains(view, "1/2") {
		t.Fatalf("first-use result starts mid-sentence: %s", view)
	}
}

func TestUIRecoveryAndNetworkExplainTheObservedProblem(t *testing.T) {
	m := newUI(t.Context(), "en-US", request{}, nil)
	m.screen, m.exit, m.target = result, 1, request{Action: "resume"}
	m.progress.finish = event{Type: "finish", Exit: 1}
	m.progress.facts = []event{{Type: "failure", Code: "no_checkpoint"}}
	if view := ansi.Strip(m.View().Content); !strings.Contains(view, "Nothing to resume") || strings.Contains(view, "Failed (1)") {
		t.Errorf("nothing pending: %s", view)
	}
	m.target = request{Action: "network"}
	for check, hint := range map[string]string{"terminal": "HTTPS", "docker": "docker info", "credentials": "credential helper", "pull": "registry"} {
		for _, code := range []string{"engine", "network", "pull"} {
			m.progress.facts = []event{{Type: "network", Code: check, Source: "fail"}, {Type: "failure", Code: code}}
			view := ansi.Strip(m.View().Content)
			if strings.Contains(view, "Run network") || !strings.Contains(view, hint) || !strings.Contains(view, "["+code+"]") {
				t.Errorf("not actionable for %s: %s", check, view)
			}
		}
	}
}

func TestUIEmphasizesSelectionAndReportsRealOutcomes(t *testing.T) {
	m := newUI(t.Context(), "en-US", request{}, nil)
	m.setInstance(event{Code: "fresh"})
	m.color = true
	view := m.View().Content
	if !strings.Contains(view, "\033[1;7m LinkSense \033[0m") {
		t.Errorf("title must use the terminal's own contrast pair: %s", view)
	}
	if !strings.Contains(view, "◆") || !strings.Contains(view, "↓") || !strings.Contains(view, "\033[") {
		t.Errorf("missing interactive prompt: %s", view)
	}
	m.color = false
	if plain := m.View().Content; plain != ansi.Strip(view) || !strings.Contains(plain, "›") {
		t.Errorf("lost selection or layout in plain terminal: %s", plain)
	}
	m.screen = result
	m.target = request{Action: "status"}
	m.progress.finish = event{Type: "finish"}
	for _, code := range []string{"ready", "unavailable", "pending"} {
		m.progress.facts = []event{{Type: "status", Edition: "core", Version: "v1.2.3", Code: code, Port: 18081}}
		if output := m.View().Content; strings.Contains(output, "✓") != (code == "ready") || !strings.Contains(output, labels[code].get(m.lang)) {
			t.Errorf("%s: %s", code, output)
		}
	}
}
