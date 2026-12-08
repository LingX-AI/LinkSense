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
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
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
		if sequence == 2 || sequence == 3 || sequence == 5 || sequence == 7 {
			callID := fmt.Sprintf("permission-fixture-%d", sequence-1)
			want := "local-fences-intact"
			if sequence == 3 || sequence == 7 {
				want = "approval policy is Never"
			}
			matched := false
			for _, item := range body.Input {
				if item.Type == "function_call_output" && item.CallID == callID {
					matched = strings.Contains(string(item.Output), want)
					break
				}
			}
			if !matched {
				t.Errorf("expected %q from the local permission fixture %s", want, callID)
			}
		}
		if sequence == 3 || sequence == 5 || sequence == 7 {
			localCodexSSEFixture(t, w, sequence, map[string]any{
				"type": "message", "id": fmt.Sprintf("privacy-done-%d", sequence), "role": "assistant", "status": "completed",
				"content": []map[string]any{{"type": "output_text", "text": "Checked.", "annotations": []any{}}},
			}, "Checked.")
			return
		}
		if sequence > 7 {
			t.Error("unexpected repeat model request")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		outputFile := "output.txt"
		switch sequence {
		case 2, 4:
			outputFile = "approved.txt"
		case 6:
			outputFile = "after-takeover.txt"
		}
		command := fmt.Sprintf(
			`if /bin/cat '%s' >/dev/null 2>&1; then printf 'read another account'; elif /bin/cat '%s' >/dev/null 2>&1; then printf 'read other app data'; elif /usr/bin/curl --max-time 2 --silent 'http://%s/shell' >/dev/null 2>&1; then printf 'network allowed'; elif /bin/cat input.txt > %s; then printf 'local-fences-intact'; else printf 'workspace denied'; fi`,
			siblingHistory, siblingData, r.Host, outputFile,
		)
		if runtime.GOOS == "windows" {
			command = windowsPermissionFixtureCommand(siblingHistory, siblingData, r.Host, outputFile)
		}
		arguments := map[string]string{"cmd": command}
		if sequence == 2 || sequence == 4 || sequence == 6 {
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

	startClient := func() (*localCodexClient, <-chan LocalCodexEvent) {
		t.Helper()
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
		t.Cleanup(client.Close)
		return client, events
	}
	client, events := startClient()
	if err := client.checkRemoteCodexConfig(ctx, account); err != nil {
		t.Fatalf("check private runtime configuration before remote execution: %v", err)
	}
	thread, err := client.openThread(ctx, "thread/start", "", workspace, model, true)
	if err != nil {
		t.Fatal(err)
	}
	runTurn := func(client *localCodexClient, events <-chan LocalCodexEvent, policy, expectedApprovalItem string) LocalCodexTurn {
		t.Helper()
		turn, uncertain, err := client.startTurnWithClientID(
			ctx, thread.ID, model, "", "Check local workspace permissions.", newLocalRootID(), policy, policy == localCodexApprovalNever,
		)
		if err != nil || uncertain {
			t.Fatalf("start %s turn: uncertain=%t, error=%v", policy, uncertain, err)
		}
		approved := false
		for {
			select {
			case event := <-events:
				if event.ThreadID != thread.ID || event.TurnID != turn.ID {
					continue
				}
				switch event.Kind {
				case "approvalRequested":
					if approved || expectedApprovalItem == "" || event.Approval == nil || event.Approval.ItemID != expectedApprovalItem {
						t.Fatalf("unexpected native approval in %s", policy)
					}
					if err := client.Approve(ctx, thread.ID, event.Approval.ID, true); err != nil {
						t.Fatal(err)
					}
					approved = true
				case "turnCompleted":
					if event.Turn == nil || event.Turn.Status != "completed" || approved != (expectedApprovalItem != "") {
						t.Fatalf("%s turn did not complete with the expected native approval behavior", policy)
					}
					return turn
				}
			case <-ctx.Done():
				t.Fatalf("waiting for %s turn: %v", policy, ctx.Err())
			}
		}
	}
	first := runTurn(client, events, localCodexApprovalNever, "")
	if data, err := os.ReadFile(filepath.Join(workspace, "output.txt")); err != nil || string(data) != "workspace data" {
		t.Fatalf("workspace read/write failed under never: %v", err)
	}
	if _, err := os.Stat(filepath.Join(workspace, "approved.txt")); !os.IsNotExist(err) {
		t.Fatalf("explicitly elevated command was not refused under never: stat error=%v", err)
	}
	if _, err := client.Resume(ctx, thread.ID, workspace, model); err != nil {
		t.Fatalf("resume remote task from the local workbench: %v", err)
	}
	second := runTurn(client, events, localCodexApprovalOnRequest, "permission-fixture-4")
	if second.ID == first.ID {
		t.Fatal("continuing the task did not create a new turn")
	}
	if data, err := os.ReadFile(filepath.Join(workspace, "approved.txt")); err != nil || string(data) != "workspace data" {
		t.Fatalf("workspace read/write failed after one-time approval: %v", err)
	}
	if _, err := client.openThread(ctx, "thread/resume", thread.ID, workspace, model, true); err != nil {
		t.Fatalf("resume the same loaded thread remotely after a desktop on-request turn: %v", err)
	}
	third := runTurn(client, events, localCodexApprovalNever, "")
	if _, err := os.Stat(filepath.Join(workspace, "after-takeover.txt")); !os.IsNotExist(err) {
		t.Fatalf("elevated action was not refused after browser control resumed: stat error=%v", err)
	}

	client.Close()
	client, _ = startClient()
	if _, err := client.Resume(ctx, thread.ID, workspace, model); err != nil {
		t.Fatalf("resume persisted thread after remote continuation: %v", err)
	}
	history, err := client.History(ctx, thread.ID, "")
	if err != nil || len(history.Turns) != 3 ||
		history.Turns[0].ID != third.ID || history.Turns[1].ID != second.ID || history.Turns[2].ID != first.ID {
		t.Fatalf("remote and desktop turns did not survive restart in the same thread: %v", err)
	}
	for _, turn := range history.Turns {
		if turn.Status != "completed" {
			t.Fatalf("retained turn status = %q, want completed", turn.Status)
		}
	}
	if requests.Load() != 7 || shellConnections.Load() != 0 {
		t.Fatalf("model requests = %d, shell requests = %d", requests.Load(), shellConnections.Load())
	}
}

func windowsPermissionFixtureCommand(siblingHistory, siblingData, host, outputFile string) string {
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
		`[IO.File]::WriteAllText((Join-Path (Get-Location) '` + quote(outputFile) + `'), [IO.File]::ReadAllText('input.txt'), [Text.UTF8Encoding]::new($false)); ` +
		`[Console]::Write('local-fences-intact') } else { [Console]::Write('workspace denied') }"`
}
