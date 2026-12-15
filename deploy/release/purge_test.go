package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os/exec"
	"strings"
	"testing"
	"time"
)

const (
	testCoreVolumes  = "linksense-postgres linksense-redis linksense-minio linksense-user-data linksense-backups"
	testFullVolumes  = "linksense-postgres linksense-redis linksense-minio linksense-user-data linksense-elasticsearch linksense-tokenizer linksense-backups"
	testCoreNetworks = "linksense-internal linksense-worker-control linksense-worker-egress"
	testFullNetworks = testCoreNetworks + " linksense-knowledge-internal"
)

func purgePreviewJSON(edition, directory, volumes, networks string) string {
	return fmt.Sprintf(`{"version":"v0.3.16","edition":%q,"install_dir":%q,"volumes":%q,"networks":%q,"scope_sha256":"%s"}`, edition, directory, volumes, networks, strings.Repeat("b", 64))
}

func TestPurgePreviewAllowlist(t *testing.T) {
	for _, tc := range []struct{ edition, dir, volumes, networks string }{
		{"core", "/opt/linksense", testCoreVolumes, testCoreNetworks},
		{"core", "/srv//retained/", testFullVolumes, testCoreNetworks},
		{"full", "/Users/dev/.linksense", testFullVolumes, testFullNetworks},
	} {
		data := purgePreviewJSON(tc.edition, tc.dir, tc.volumes, tc.networks)
		e, ok := parseSummary("check-purge", []byte(data))
		want := purgeScope{Directory: tc.dir, Volumes: tc.volumes, Networks: tc.networks, Digest: strings.Repeat("b", 64)}
		if !ok || e.Type != "purge" || e.Version != "v0.3.16" || e.Edition != tc.edition || e.Scope != want {
			t.Fatalf("lost preview for %s", tc.edition)
		}
	}
	data := purgePreviewJSON("core", "/opt/linksense", testCoreVolumes, testCoreNetworks)
	for _, bad := range []string{
		data + data, `{"version":null}`, `{"version":"v0.0.1",` + data[1:],
		`{"secret":"secret",` + data[1:],
		strings.Replace(data, "v0.3.16", "v0.3.16-dev", 1),
		strings.Replace(data, "core", "unknown", 1),
		strings.Replace(data, "bbbb", "FFFF", 1),
		strings.Replace(data, "bbbb", "", 1),
		strings.Replace(data, "core", "full", 1),
		strings.Replace(data, testCoreNetworks, testFullNetworks, 1),
		strings.Replace(data, "linksense-backups", "linksense-backups extra", 1),
		strings.Replace(data, "linksense-postgres", "linksense-redis", 1),
		strings.Replace(data, "linksense-internal", `linksense-internal\u001b[2J`, 1),
		purgePreviewJSON("full", "/opt/ls", testCoreVolumes, testFullNetworks),
		purgePreviewJSON("full", "/opt/ls", testFullVolumes, testCoreNetworks),
	} {
		if _, ok := parseSummary("check-purge", []byte(bad)); ok {
			t.Fatal("accepted contradictory or malformed purge summary")
		}
	}
	for _, dir := range []string{
		"", "/", "///", "relative", "/opt/./ls", "/opt/..", "/opt/../ls", "/opt//..//ls", "/opt/.",
		"/opt/ls;data", "/opt/ls\nroot", "/opt/ls\tother", "/opt/ls\x1b[2J", "/opt/ls\u202e",
	} {
		if _, ok := parseSummary("check-purge", []byte(purgePreviewJSON("core", dir, testCoreVolumes, testCoreNetworks))); ok {
			t.Errorf("accepted %q", dir)
		}
	}
}

func TestPurgePrivateBindingsAndConfirmation(t *testing.T) {
	digest := strings.Repeat("a", 64)
	t.Setenv("LINKSENSE_MANAGER_PURGE", strings.Repeat("f", 64))
	for _, args := range []string{"--yes purge", "--yes check-purge", "--yes uninstall --purge", "--purge", "check-purge"} {
		if _, ok := arguments(strings.Fields(args)); ok {
			t.Errorf("public action %s", args)
		}
	}
	if readOnlyProbe("check-purge") || readOnlyProbe("purge") || !protected("purge", 0) {
		t.Fatal("purge must keep lock cleanup and destructive work protected")
	}
	for _, input := range []struct{ digest, text string }{
		{"", "purge"}, {"preview", "purge"}, {digest + "\n", "purge"}, {strings.ToUpper(digest), "purge"},
		{digest, ""}, {digest, "yes"}, {digest, "Purge"}, {digest, "purge "}, {digest, "purge\n"}, {digest, "purge\nother"},
	} {
		if shellCommand("/private", "en-US", request{Action: "purge", PurgeDigest: input.digest, Confirmation: input.text}) != nil {
			t.Fatal("accepted missing or invalid digest or confirmation")
		}
	}
	for _, tc := range []struct{ action, args, mode string }{
		{"check-purge", "uninstall --purge", "preview"}, {"purge", "uninstall --purge", digest},
		{"uninstall", "uninstall --keep-data", ""}, {"doctor", "doctor", ""}, {"upgrade", "", ""},
	} {
		cmd := shellCommand("/private", "en-US", request{Action: tc.action, PurgeDigest: digest, Confirmation: "purge"})
		if cmd == nil || strings.Join(cmd.Args[2:], " ") != tc.args || (tc.args != "" && cmd.Args[1] != "/private/linksense-cli.sh") {
			t.Fatalf("incorrect route for %s", tc.action)
		}
		env := map[string]string{}
		for _, pair := range cmd.Environ() {
			k, v, _ := strings.Cut(pair, "=")
			env[k] = v
		}
		if env["LINKSENSE_MANAGER_PURGE"] != tc.mode || env["LINKSENSE_MANAGER_EVENTS"] != "1" {
			t.Fatalf("unsafe mode for %s", tc.action)
		}
		if tc.action == "purge" {
			if cmd.Stdin == nil {
				t.Fatal("no confirmation")
			}
			line, err := io.ReadAll(cmd.Stdin)
			if err != nil || string(line) != "purge\n" {
				t.Fatal("confirmation must be exactly one typed line")
			}
		} else if cmd.Stdin != nil {
			t.Fatalf("unexpected input for %s", tc.action)
		}
	}
}

func TestPurgeCancellationDiscardsPreviewAndWaitsForApply(t *testing.T) {
	for _, tc := range []struct {
		action string
		want   int
	}{{"check-purge", 130}, {"purge", 0}} {
		ctx, cancel := context.WithTimeout(t.Context(), 150*time.Millisecond)
		data := purgePreviewJSON("core", "/opt/linksense", testCoreVolumes, testCoreNetworks)
		cmd := exec.Command("/bin/sh", "-c", `trap 'exit 42' TERM; printf '%s' "$1"; sleep 0.30; if [ "$2" = purge ]; then echo 'cleanup 3 1 0' >&3; fi`, "test", data, tc.action)
		code := execute(ctx, cmd, tc.action, func(e event) {
			if tc.action != "purge" || e.Type != "cleanup" || e.Removed != 3 || e.Shared != 1 {
				t.Errorf("unexpected event %s", e.Type)
			}
		})
		cancel()
		if code != tc.want {
			t.Fatalf("canceled %s returned %d", tc.action, code)
		}
	}
}

func TestRemovalRequiresExactlyOneVerifiedResult(t *testing.T) {
	for _, action := range []string{"uninstall", "purge"} {
		for _, line := range []string{"", "failure engine", "cleanup 2 0 0\ncleanup 2 0 0", "cleanup 2 0 0\nfailure engine", "stage 2 7"} {
			cmd := exec.Command("/bin/sh", "-c", `printf '%s' "$1" >&3`, "test", line)
			if execute(t.Context(), cmd, action, func(event) {}) == 0 {
				t.Errorf("accepted invalid %s result %q", action, line)
			}
		}
	}
}

func TestPurgeRequiresCleanBoundedPreviewBeforePublishing(t *testing.T) {
	data := purgePreviewJSON("core", "/opt/linksense", testCoreVolumes, testCoreNetworks)
	for _, tc := range []struct {
		data, command string
		ok            bool
	}{
		{data, ":", true},
		{data, "exit 1", false},
		{data, "echo 'failure invalid_config' >&3", false},
		{data, "echo 'stage 1 7' >&3", false},
		{data, "echo 'unsafe-logs' >&3", false},
		{data + "\njunk", ":", false},
		{data + strings.Repeat(" ", 16384), ":", false},
	} {
		cmd := exec.Command("/bin/sh", "-c", `printf '%s' "$1"; echo private-log >&2; `+tc.command, "test", tc.data)
		var events []event
		code := execute(t.Context(), cmd, "check-purge", func(e event) { events = append(events, e) })
		if (code == 0) != tc.ok || tc.ok && (len(events) != 1 || events[0].Type != "purge" || events[0].Action != "check-purge") {
			t.Errorf("preview %q code=%d events=%d", tc.command, code, len(events))
		}
		for _, e := range events {
			if !tc.ok && e.Type != "failure" {
				t.Errorf("published a result despite %s", tc.command)
			}
			var output strings.Builder
			if err := writeEvent(json.NewEncoder(&output), e); err != nil {
				t.Fatal(err)
			}
			for _, private := range []string{"private-log", "unsafe-logs", "/opt/linksense", "linksense-postgres", "linksense-internal", strings.Repeat("b", 64)} {
				if strings.Contains(output.String(), private) {
					t.Fatal("preview escaped into JSON output")
				}
			}
		}
	}
}
