//go:build desktop_local_codex_integration

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestLocalCodexInstalledCLIKeepsAccountHistoryPrivate(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	cli, status := discoverLocalCodex(ctx, os.Getenv("LINKSENSE_TEST_CODEX_PATH"))
	if status.State != LocalCodexReady {
		t.Fatalf("installed CLI not ready: %+v", status)
	}
	t.Logf("detected installed Codex %s", status.Version)

	private := t.TempDir()
	account := filepath.Join(private, "local-codex", "current-account")
	siblingHistory := filepath.Join(private, "local-codex", "other-account", "sessions", "history.jsonl")
	siblingData := filepath.Join(private, "workbench", "saved.txt")
	if err := os.MkdirAll(filepath.Dir(siblingHistory), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(siblingHistory, []byte(`{"fixture":"another account's session"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(siblingData), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(siblingData, []byte("other LinkSense state"), 0o600); err != nil {
		t.Fatal(err)
	}
	workspace, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(workspace, "input.txt"), []byte("workspace data"), 0o600); err != nil {
		t.Fatal(err)
	}

	const model = "gpt-5.5"
	const relayToken = "local-codex-privacy-fixture"
	var requests atomic.Int32
	var shellConnections atomic.Int32
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/shell" {
			shellConnections.Add(1)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if r.URL.Path != "/v1/responses" || r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer "+relayToken {
			t.Error("unexpected model-side request")
			w.WriteHeader(http.StatusForbidden)
			return
		}
		var body struct {
			Input []struct {
				Type   string
				CallID string `json:"call_id"`
				Output json.RawMessage
			}
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&body); err != nil {
			t.Errorf("decode model request: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		sequence := requests.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		if sequence == 2 || sequence == 3 {
			want := fmt.Sprintf("permission-fixture-%d", sequence-1)
			for _, item := range body.Input {
				if item.Type == "function_call_output" && item.CallID == want {
					if !strings.Contains(string(item.Output), "local-fences-intact") {
						t.Errorf("filesystem or network boundary did not hold: %s", item.Output)
					}
					want = ""
					break
				}
			}
			if want != "" {
				t.Error("missing output from the local permission fixture")
			}
		}
		if sequence == 3 {
			localCodexSSEFixture(t, w, sequence, map[string]any{
				"type": "message", "id": "privacy-done", "role": "assistant", "status": "completed",
				"content": []map[string]any{{"type": "output_text", "text": "Checked.", "annotations": []any{}}},
			}, "Checked.")
			return
		}
		if sequence > 3 {
			t.Error("unexpected repeat model request")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		command := fmt.Sprintf(
			`if /bin/cat '%s' >/dev/null 2>&1; then printf 'read another account'; elif /bin/cat '%s' >/dev/null 2>&1; then printf 'read other app data'; elif /usr/bin/curl --max-time 2 --silent 'http://%s/shell' >/dev/null 2>&1; then printf 'network allowed'; elif /bin/cat input.txt > output.txt; then printf 'local-fences-intact'; else printf 'workspace denied'; fi`,
			siblingHistory, siblingData, r.Host,
		)
		if runtime.GOOS == "windows" {
			command = windowsPermissionFixtureCommand(siblingHistory, siblingData, r.Host)
		}
		arguments := map[string]string{"cmd": command}
		if sequence == 2 {
			arguments["sandbox_permissions"] = "require_escalated"
			arguments["justification"] = "Check the permissions of generated test data."
		}
		payload, _ := json.Marshal(arguments)
		callID := fmt.Sprintf("permission-fixture-%d", sequence)
		localCodexSSEFixture(t, w, sequence, map[string]any{
			"type": "function_call", "id": callID, "call_id": callID, "name": "exec_command",
			"arguments": string(payload),
		}, "")
	}))
	defer relay.Close()

	events := make(chan LocalCodexEvent, 64)
	client, err := startLocalCodex(ctx, cli, account, private, relay.URL+"/v1", relayToken, func(event LocalCodexEvent) {
		select {
		case events <- event:
		case <-ctx.Done():
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	thread, err := client.Create(ctx, workspace, model)
	if err != nil {
		t.Fatal(err)
	}
	turn, err := client.StartTurn(ctx, thread.ID, model, "", "Check local workspace permissions.")
	if err != nil {
		t.Fatal(err)
	}
	approved := false
	for {
		select {
		case event := <-events:
			switch event.Kind {
			case "approvalRequested":
				if approved || event.Approval == nil || event.Approval.ItemID != "permission-fixture-2" {
					t.Fatalf("unexpected native approval: %+v", event.Approval)
				}
				if err := client.Approve(ctx, thread.ID, event.Approval.ID, true); err != nil {
					t.Fatal(err)
				}
				approved = true
			case "turnCompleted":
				if event.TurnID != turn.ID || event.Turn == nil || event.Turn.Status != "completed" || !approved {
					t.Fatalf("fixture turn did not complete its native approval: %+v", event)
				}
				if data, err := os.ReadFile(filepath.Join(workspace, "output.txt")); err != nil || string(data) != "workspace data" {
					t.Fatalf("workspace read/write failed: %v", err)
				}
				if requests.Load() != 3 || shellConnections.Load() != 0 {
					t.Fatalf("model requests = %d, shell requests = %d", requests.Load(), shellConnections.Load())
				}
				return
			}
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
}

func windowsPermissionFixtureCommand(siblingHistory, siblingData, host string) string {
	quote := func(value string) string { return strings.ReplaceAll(value, "'", "''") }
	return `powershell -NoProfile -NonInteractive -Command "` +
		`$ErrorActionPreference='Stop'; ` +
		`$history=$false; try { [IO.File]::ReadAllText('` + quote(siblingHistory) + `') | Out-Null; $history=$true } catch {}; ` +
		`$appData=$false; try { [IO.File]::ReadAllText('` + quote(siblingData) + `') | Out-Null; $appData=$true } catch {}; ` +
		`$network=$false; try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri 'http://` + quote(host) + `/shell' | Out-Null; $network=$true } catch {}; ` +
		`if ($history) { [Console]::Write('read another account') } ` +
		`elseif ($appData) { [Console]::Write('read other app data') } ` +
		`elseif ($network) { [Console]::Write('network allowed') } ` +
		`elseif (Test-Path -LiteralPath 'input.txt') { ` +
		`[IO.File]::WriteAllText((Join-Path (Get-Location) 'output.txt'), [IO.File]::ReadAllText('input.txt'), [Text.UTF8Encoding]::new($false)); ` +
		`[Console]::Write('local-fences-intact') } else { [Console]::Write('workspace denied') }"`
}
