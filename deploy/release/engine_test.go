package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestEngineRoutes(t *testing.T) {
	t.Setenv("LINKSENSE_INSTALL_ACTION", "uninstall")
	t.Setenv("LINKSENSE_CONVERT_CHECK", "true")
	t.Setenv("LINKSENSE_INSTALL_EDITION", "full")
	t.Setenv("LINKSENSE_MANAGER_MANIFEST", "inherited")
	t.Setenv("LINKSENSE_VERSION", "v9.9.9")
	for _, tc := range []struct{ op, edition, action, arg string }{
		{"install", "core", "install", ""}, {"plan", "full", "install", "--plan"}, {"resume", "", "resume", ""},
		{"check-convert", "core", "convert", ""}, {"convert", "full", "convert", ""}, {"repair", "", "repair", ""},
		{"network", "", "install", "--check-network"}, {"upgrade", "", "upgrade", ""}, {"uninstall", "", "", "uninstall --keep-data"},
		{"status", "", "", "status --json"}, {"doctor", "", "", "doctor"}, {"diagnose", "", "", "diagnose --json"}, {"start", "", "", "start"},
		{"stop", "", "", "stop"}, {"overview", "", "", "status --overview"}, {"check-update", "", "", "upgrade --check"},
		{"credential", "", "", "credential"}, {"address", "", "", "address"},
	} {
		t.Run(tc.op, func(t *testing.T) {
			cmd := shellCommand("/private", "en-US", request{Action: tc.op, Edition: tc.edition})
			if cmd == nil {
				t.Fatalf("no command for %s", tc.op)
			}
			env := map[string]string{}
			for _, pair := range cmd.Env {
				k, v, _ := strings.Cut(pair, "=")
				env[k] = v
			}
			if env["LINKSENSE_INSTALL_ACTION"] != tc.action || env["LINKSENSE_VERSION"] != "" || env["LINKSENSE_MANAGER_MANIFEST"] != "" || (env["LINKSENSE_CONVERT_CHECK"] == "true") != (tc.op == "check-convert") || strings.Join(cmd.Args[2:], " ") != tc.arg {
				t.Fatal("operation or defaults changed by environment")
			}
		})
	}
}

func TestSavedAddressIsOnePrivateHTTPOrigin(t *testing.T) {
	for _, address := range []string{"http://192.0.2.8:19081", "https://app.example.org", "http://[2001:db8::1]:18081"} {
		e, ok := parseSummary("address", []byte(address+"\n"))
		if !ok || e.Type != "address" || e.Address != address {
			t.Error("lost the saved origin")
		}
		var out strings.Builder
		if err := writeEvent(json.NewEncoder(&out), e); err != nil || strings.Contains(out.String()+formatEvent("en-US", e), address) {
			t.Error("private installation address leaked into scripted output")
		}
	}
	for _, invalid := range []string{"", "\n", "broken", "https://name@example.org", "https://example.org/?s=x",
		"http://example.org:65536", "https://example.org\nother", "https://example.org\x1b[0m", "http://127.1"} {
		if _, ok := parseSummary("address", []byte(invalid+"\n")); ok {
			t.Error("untrusted output accepted as the installation address")
		}
	}
}

func TestCredentialSummaryOnlyAcceptsBoundedStatuses(t *testing.T) {
	token := strings.Repeat("a", 64)
	for _, tc := range []struct {
		body, status, credential string
		valid                    bool
	}{
		{`{"status":"pending","credential":"` + token + `"}`, "pending", token, true},
		{`{"status":"expired"}`, "expired", "", true},
		{`{"status":"not_required"}`, "not_required", "", true},
		{`{"status":"pending"}`, "", "", false},
		{`{"status":"pending","credential":"test-token"}`, "", "", false},
		{`{"status":"pending","credential":"` + strings.Repeat("A", 64) + `"}`, "", "", false},
		{`{"status":"expired","credential":"` + token + `"}`, "", "", false},
		{`{"status":"unexpected"}`, "", "", false},
		{`{"status":"expired","status":"pending","credential":"` + token + `"}`, "", "", false},
		{`{"status":"expired","credential":null}`, "", "", false},
		{`{"status":"pending","Credential":"` + token + `"}`, "", "", false},
		{`{"status":"pending","credential":"` + token + `","extra":"secret"}`, "", "", false},
		{`{"status":"pending","credential":"` + token + `"} trailing`, "", "", false},
	} {
		e, ok := parseSummary("credential", []byte(tc.body))
		if ok != tc.valid || ok && (e.Type != "credential" || e.Code != tc.status || e.Credential != tc.credential) {
			t.Errorf("credential summary %q: %+v ok=%v", tc.body, e, ok)
		}
	}
}

func TestCredentialJSONOmitsToken(t *testing.T) {
	token := strings.Repeat("a", 64)
	var out strings.Builder
	if err := writeEvent(json.NewEncoder(&out), event{Type: "credential", Code: "pending", Credential: token}); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(out.String(), token) || !strings.Contains(out.String(), `"type":"credential"`) {
		t.Fatal(out.String())
	}
}

func TestInstalledMarkerRequiresOneSuccessfulInstallOrResume(t *testing.T) {
	for _, tc := range []struct {
		action, script string
		exit           int
		want           bool
	}{
		{"install", "echo installed >&3", 0, true},
		{"resume", "echo installed >&3", 0, true},
		{"resume", "echo 'stage 9 9' >&3", 0, false},
		{"install", "echo installed >&3; exit 1", 1, false},
		{"repair", "echo installed >&3", 70, false},
		{"install", "echo 'installed extra' >&3", 70, false},
		{"install", "echo installed >&3; echo installed >&3", 70, false},
	} {
		var installed bool
		code := execute(t.Context(), exec.Command("/bin/sh", "-c", tc.script), tc.action, func(e event) {
			installed = installed || e.Type == "installed"
		})
		if code != tc.exit || installed != tc.want {
			t.Errorf("unexpected marker result for %+v", tc)
		}
	}
}

func credentialFixture(dir string) runner {
	return func(ctx context.Context, r request, send func(event)) int {
		return execute(ctx, shellCommand(dir, "en-US", r), r.Action, send)
	}
}

func TestReadCredentialParsesManagerResult(t *testing.T) {
	dir := t.TempDir()
	token := strings.Repeat("b", 64)
	script := filepath.Join(dir, "linksense-cli.sh")
	if err := os.WriteFile(script, []byte("#!/bin/sh\nprintf '{\"status\":\"pending\",\"credential\":\""+token+"\"}\\n'\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	e := readInstallDetail(t.Context(), credentialFixture(dir), "credential", time.Second)
	if e.Type != "credential" || e.Code != "pending" || e.Credential != token {
		t.Fatalf("unexpected credential status %q", e.Code)
	}
}

func TestReadCredentialReadsPendingTokenFromTrustedInstallation(t *testing.T) {
	installDir := t.TempDir()
	scriptsDir := t.TempDir()
	if err := os.CopyFS(scriptsDir, scripts); err != nil {
		t.Fatal(err)
	}
	binDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(binDir, "uname"), []byte(fixtureUname()), 0o700); err != nil {
		t.Fatal(err)
	}
	curl := filepath.Join(binDir, "curl")
	if err := os.WriteFile(curl, []byte("#!/bin/sh\nprintf '%s\\n' '{\"success\":true,\"data\":{\"initialized\":false,\"initialization_credential_required\":true}}'\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", binDir)
	t.Setenv("PATH", binDir+":/usr/bin:/bin")
	t.Setenv("LINKSENSE_RELEASE_BASE_URL", "")
	t.Setenv("LINKSENSE_INSTALL_DIR", installDir)
	token := strings.Repeat("c", 64)
	state := fmt.Sprintf("STATE_FORMAT=2\nSTATE_EDITION=core\nSTATE_PLATFORM=linux-amd64\nSTATE_RELEASE_VERSION=v0.3.16\nSTATE_INSTALL_DIR=%s\nSTATE_INSTALLED_AT=2026-01-01T00:00:00Z\nSTATE_HTTP_PORT=18081\n", installDir)
	env := fmt.Sprintf("LINKSENSE_HTTP_PORT=18081\nLINKSENSE_PUBLIC_BASE_URL=http://127.0.0.1:18081\nLINKSENSE_INITIALIZATION_TOKEN=%s\n", token)
	if err := os.WriteFile(filepath.Join(installDir, "install-state.env"), []byte(state), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(installDir, ".env"), []byte(env), 0o600); err != nil {
		t.Fatal(err)
	}
	e := readInstallDetail(t.Context(), credentialFixture(scriptsDir), "credential", 8*time.Second)
	if e.Type != "credential" || e.Code != "pending" || e.Credential != token {
		t.Fatalf("unexpected credential status %q", e.Code)
	}
	address := readInstallDetail(t.Context(), credentialFixture(scriptsDir), "address", 2*time.Second)
	if address.Address != "http://127.0.0.1:18081" {
		t.Error("address missing from an existing trusted installation")
	}
}

func TestEngineDoesNotExposeLogsOrMisreportFailure(t *testing.T) {
	cmd := exec.Command("/bin/sh", "-c", `
   echo unsafe-stdout
   echo unsafe-stderr >&2
   echo 'stage 4 7' >&3
   echo 'failure pull' >&3
   exit 42`)
	var events []event
	code := execute(context.Background(), cmd, "install", func(e event) { events = append(events, e) })
	if code != 42 || len(events) != 2 || events[0].Step != 4 || events[1].Code != "pull" {
		t.Fatal(code, events)
	}
}

func TestCancelWaitsForChildCleanupAndDefersDuringMigration(t *testing.T) {
	for _, step := range []string{"4", "7"} {
		t.Run(step, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			marker := filepath.Join(t.TempDir(), "clean")
			cmd := exec.Command("/bin/sh", "-c", `
    trap 'sleep 0.05; touch "$1"; exit 130' TERM
    echo "stage $2 9" >&3
    sleep 0.2
    touch "$1"`, "test", marker, step)
			code := execute(ctx, cmd, "upgrade", func(e event) {
				if e.Type == "stage" {
					cancel()
				}
			})
			if _, err := os.Stat(marker); err != nil || (step == "4" && code != 130) || (step == "7" && code != 0) {
				t.Fatal(code, err)
			}
		})
	}
}

func TestStatusAndDiagnosticsRespondWithSelectedFieldsOnly(t *testing.T) {
	for _, sample := range []struct {
		op, body string
		good     bool
	}{
		{"status", `{"version":"v0.3.15","edition":"core","http_port":18081,"ready":false,"pending":true,"secret":"not-in-output"}`, true},
		{"status", `{"version":"v0.3.15","edition":"core","http_port":18081,"ready":true,"pending":true}`, false},
		{"diagnose", `{"archive":"/opt/linksense/diagnostics/linksense-diagnostics-20261214T101212Z-313.tar.gz","edition":"core","version":"v0.3.15"}`, true},
		{"diagnose", `{"archive":"../../bad\u001b","edition":"core","version":"v0.3.15"}`, false},
		{"status", `{"version":"v0.3.15","edition":"core","http_port":80}`, false},
	} {
		summary, ok := parseSummary(sample.op, []byte(sample.body))
		if ok != sample.good || (ok && summary.Type == "status" && summary.Code != "pending") {
			t.Errorf("%s %v", sample.op, summary)
		}
	}
}

func TestMalformedEngineEventDoesNotBecomeSuccess(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	cmd := exec.Command("/bin/sh", "-c", `echo 'stage 1 7' >&3; echo 'failure SECRET' >&3; echo 'stage 2 7' >&3`)
	var last event
	code := execute(ctx, cmd, "install", func(e event) { last = e })
	if code == 0 || last.Code != "protocol" {
		t.Fatal(code, last)
	}
}
