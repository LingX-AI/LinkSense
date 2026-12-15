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

func TestDoctorRequiresExactlyOneValidatedResult(t *testing.T) {
	for _, output := range []string{"", "doctor unknown", "doctor installed host", "doctor host\ndoctor installed", "doctor host\nfailure docker", "stage 1 7\ndoctor installed"} {
		cmd := exec.Command("/bin/sh", "-c", `printf '%s' "$1" >&3`, "test", output)
		var events []event
		code := execute(t.Context(), cmd, "doctor", func(e event) { events = append(events, e) })
		if code != 70 || len(events) != 1 || events[0].Code != "protocol" {
			t.Fatalf("%q: %d %+v", output, code, events)
		}
	}
}

func TestDoctorCancellationStopsTheReadOnlyProcessGroup(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
	defer cancel()
	cmd := exec.Command("/bin/sh", "-c", `trap '' TERM; sleep 3; echo 'doctor host' >&3`)
	start := time.Now()
	if code := execute(ctx, cmd, "doctor", func(e event) { t.Errorf("unexpected %v", e) }); code != 130 || time.Since(start) > 2*time.Second {
		t.Fatal("timed out doctor hung or reported success", code)
	}
}

// Match the file owner without ever asking the real host for sudo.
func fixtureUname() string {
	osName := "Darwin"
	if os.Geteuid() == 0 {
		osName = "Linux"
	}
	return "#!/bin/sh\ncase $1 in -s) echo " + osName + ";; -m) echo x86_64;; esac\n"
}

func TestDoctorUsesLocalChecksOnlyAndPreservesState(t *testing.T) {
	for _, tc := range []struct{ scenario, want string }{
		{"fresh", "host"}, {"installed", "installed"}, {"missing-compose", "compose_missing"},
		{"stopped", "docker_unreachable"}, {"no-client", "docker_missing"},
		{"remote", "docker_context"}, {"remote-context", "docker_context"}, {"damaged", "invalid_config"}, {"symlink", "invalid_config"},
		{"pending", "operation_pending"}, {"unhealthy", "stability"},
	} {
		t.Run(tc.scenario, func(t *testing.T) {
			dir := t.TempDir()
			instance := filepath.Join(dir, "custom")
			write := func(name, data string, mode os.FileMode) {
				t.Helper()
				if err := os.WriteFile(filepath.Join(dir, name), []byte(data), mode); err != nil {
					t.Fatal(err)
				}
			}
			write("uname", fixtureUname(), 0700)
			write("docker", `#!/bin/sh
echo "$1" >> "$HOME/calls"
case "$1" in
  context) if [ "$SCENARIO" = remote-context ]; then echo ssh://remote.invalid; else echo "unix://$HOME/docker.sock"; fi ;;
  info) [ "$SCENARIO" != stopped ] || exit 1; echo true ;;
  compose)
    case " $* " in
      *" version "*) [ "$SCENARIO" != missing-compose ] ;;
      *" ps --all -q "*) echo postgres redis minio runner api web gateway ;;
      *" config --quiet "*|*" ps --all "*) echo private-output ;;
      *) exit 64 ;;
    esac ;;
  volume)
    [ "$2" = inspect ] || exit 64
    if [ "$3" = --format ]; then echo "$5:local:null:linksense-production:critical:${5#linksense-}:::"; fi ;;
  inspect)
    for service in postgres redis minio runner api web gateway; do
      echo "linksense $service $service 0 0 true false healthy"
    done ;;
  *) exit 64 ;;
esac`, 0700)
			write("curl", `#!/bin/sh
for arg do url=$arg; done
case "$url" in http://127.0.0.1:18081/*) [ "$SCENARIO" != unhealthy ] ;; *) exit 64 ;; esac`, 0700)
			switch tc.scenario {
			case "symlink":
				if err := os.Symlink("missing", instance); err != nil {
					t.Fatal(err)
				}
			case "damaged", "installed", "pending", "unhealthy", "remote-context":
				if err := os.Mkdir(instance, 0700); err != nil {
					t.Fatal(err)
				}
				if tc.scenario != "damaged" {
					write("custom/install-state.env", "STATE_INSTALL_DIR="+instance+"\nSTATE_RELEASE_VERSION=v0.3.16\nSTATE_PLATFORM=linux-amd64\nSTATE_EDITION=core\nSTATE_HTTP_PORT=18081\nSTATE_INSTALLED_AT=1\nSTATE_DATA_VOLUMES=linksense-user-data,linksense-backups\n", 0600)
					write("custom/.env", "LINKSENSE_EDITION=core\nLINKSENSE_VERSION=v0.3.16\nLINKSENSE_PLATFORM=linux-amd64\nLINKSENSE_HTTP_PORT=18081\nLINKSENSE_PUBLIC_BASE_URL=http://127.0.0.1:18081\nLINKSENSE_USER_DATA_VOLUME=linksense-user-data\nLINKSENSE_BACKUP_VOLUME=linksense-backups\n", 0600)
				}
				if tc.scenario == "pending" {
					write("custom/upgrade.pending", "pending", 0600)
				}
			}
			cmd := shellCommand(".", "en-US", request{Action: "doctor"})
			if tc.scenario == "no-client" {
				// Isolate discovery even when the runner has Docker Desktop.
				src, err := os.ReadFile("linksense-cli.sh")
				if err != nil {
					t.Fatal(err)
				}
				host, err := os.ReadFile("linksense-host.sh")
				if err != nil {
					t.Fatal(err)
				}
				write("linksense-cli.sh", string(src), 0700)
				write("linksense-host.sh", string(host)+"\nDOCKER_CLI=\n", 0600)
				cmd = shellCommand(dir, "en-US", request{Action: "doctor"})
			}
			cmd.Env = []string{"HOME=" + dir, "TMPDIR=" + dir, "PATH=" + dir + ":/usr/bin:/bin", "SCENARIO=" + tc.scenario, "LINKSENSE_INSTALL_DIR=" + instance, "LINKSENSE_MANAGER_EVENTS=1"}
			if tc.scenario == "remote" || tc.scenario == "pending" {
				cmd.Env = append(cmd.Env, "DOCKER_HOST=tcp://remote.invalid:2375")
			} else if tc.scenario == "remote-context" {
				cmd.Env = append(cmd.Env, "DOCKER_CONTEXT=remote", "DOCKER_HOST=unix:///local.sock")
			}
			var events []event
			code := execute(t.Context(), cmd, "doctor", func(e event) { events = append(events, e) })
			ok := tc.want == "host" || tc.want == "installed"
			if (code == 0) != ok || len(events) != 1 || events[0].Code != tc.want || (events[0].Type == "doctor") != ok {
				t.Fatalf("exit %d, events %+v", code, events)
			}
			calls, _ := os.ReadFile(filepath.Join(dir, "calls"))
			switch tc.scenario {
			case "fresh":
				if _, err := os.Lstat(instance); !os.IsNotExist(err) || string(calls) != "context\ninfo\ncompose\n" {
					t.Fatalf("fresh check modified state or ran unexpected checks: %v %q", err, calls)
				}
			case "remote-context":
				if string(calls) != "context\n" {
					t.Fatalf("used remote context: %q", calls)
				}
			case "remote", "pending", "damaged", "symlink", "no-client":
				if len(calls) != 0 {
					t.Fatalf("unexpected Docker calls: %q", calls)
				}
			case "installed":
				if !strings.Contains(string(calls), "volume\n") || !strings.Contains(string(calls), "inspect\n") {
					t.Fatalf("skipped existing installation checks: %q", calls)
				}
			}
		})
	}
}
