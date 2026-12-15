package main

import (
	"context"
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
	} {
		t.Run(tc.op, func(t *testing.T) {
			cmd := shellCommand("/private", "en-US", request{Action: tc.op, Edition: tc.edition})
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
