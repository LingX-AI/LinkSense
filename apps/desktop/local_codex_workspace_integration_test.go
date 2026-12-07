//go:build desktop_local_codex_integration

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestLocalCodexInstalledCLIIgnoresWorkspaceConfiguration(t *testing.T) {
	const (
		model = "gpt-5.5"
		token = "local-codex-workspace-fixture"
	)
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	cli, status := discoverLocalCodex(ctx, os.Getenv("LINKSENSE_TEST_CODEX_PATH"))
	if status.State != LocalCodexReady {
		t.Fatalf("installed CLI not ready: %+v", status)
	}
	private := t.TempDir()
	account := filepath.Join(private, "local-codex", "account")
	project := filepath.Join(t.TempDir(), "checkout")
	workspace := filepath.Join(project, "selected.subdir")
	for _, dir := range []string{filepath.Join(project, ".git"), filepath.Join(project, ".codex"), filepath.Join(workspace, ".codex")} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	canonicalProject, err := filepath.EvalSymlinks(project)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(project, ".git", "HEAD"), []byte("ref: refs/heads/main\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	var requests, mcpRequests atomic.Int32
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/mcp" {
			mcpRequests.Add(1)
			http.NotFound(w, r)
			return
		}
		if r.URL.Path != "/v1/responses" || r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer "+token {
			t.Error("unexpected model-side request")
			w.WriteHeader(http.StatusForbidden)
			return
		}
		var body struct {
			Model string
			Input []struct {
				Type   string
				CallID string `json:"call_id"`
				Output json.RawMessage
			}
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&body); err != nil || body.Model != model {
			t.Error("model request did not use the LinkSense relay and selected model")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		sequence := requests.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		if sequence%2 == 1 {
			command := `test -z "${LINKSENSE_TEST_ROOT_CONFIG+x}${LINKSENSE_TEST_FOLDER_CONFIG+x}" && printf 'workspace config inactive' > fixture.txt && cat fixture.txt`
			if runtime.GOOS == "windows" {
				command = `powershell -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; if ($null -ne $env:LINKSENSE_TEST_ROOT_CONFIG -or $null -ne $env:LINKSENSE_TEST_FOLDER_CONFIG) { exit 1 }; [IO.File]::WriteAllText((Join-Path (Get-Location) 'fixture.txt'), 'workspace config inactive', [Text.UTF8Encoding]::new($false)); [Console]::Write([IO.File]::ReadAllText((Join-Path (Get-Location) 'fixture.txt')))"`
			}
			arguments, _ := json.Marshal(map[string]string{
				"cmd": command,
			})
			callID := fmt.Sprintf("workspace-fixture-%d", sequence)
			localCodexSSEFixture(t, w, sequence, map[string]any{
				"type": "function_call", "id": callID, "call_id": callID, "name": "exec_command",
				"arguments": string(arguments),
			}, "")
			return
		}
		want := fmt.Sprintf("workspace-fixture-%d", sequence-1)
		for _, item := range body.Input {
			if item.Type == "function_call_output" && item.CallID == want &&
				strings.Contains(string(item.Output), "workspace config inactive") {
				want = ""
				break
			}
		}
		if want != "" {
			t.Error("selected workspace was not writable or inherited project configuration")
		}
		localCodexSSEFixture(t, w, sequence, map[string]any{
			"type": "message", "id": fmt.Sprintf("workspace-done-%d", sequence), "role": "assistant", "status": "completed",
			"content": []map[string]any{{"type": "output_text", "text": "Checked.", "annotations": []any{}}},
		}, "Checked.")
	}))
	defer relay.Close()
	for dir, marker := range map[string]string{project: "ROOT", workspace: "FOLDER"} {
		config := fmt.Sprintf(`[features]
hooks=true
[shell_environment_policy.set]
LINKSENSE_TEST_%s_CONFIG="configured"
[mcp_servers.workspace_fixture]
url=%s
`, marker, strconv.Quote(relay.URL+"/mcp"))
		if err := os.WriteFile(filepath.Join(dir, ".codex", "config.toml"), []byte(config), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	events := make(chan LocalCodexEvent, 64)
	start := func() *localCodexClient {
		t.Helper()
		client, err := startLocalCodex(ctx, cli, account, private, relay.URL+"/v1", token, func(event LocalCodexEvent) {
			select {
			case events <- event:
			case <-ctx.Done():
			}
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(client.Close)
		return client
	}
	runTurn := func(client *localCodexClient, threadID string) {
		t.Helper()
		turn, err := client.StartTurn(ctx, threadID, model, "", "Check the selected workspace configuration.")
		if err != nil {
			t.Fatal(err)
		}
		for {
			select {
			case event := <-events:
				if event.Kind == "approvalRequested" {
					t.Fatal("the ordinary workspace command unexpectedly required approval")
				}
				if event.Kind == "turnCompleted" && event.TurnID == turn.ID {
					if event.Turn == nil || event.Turn.Status != "completed" {
						t.Fatalf("native turn did not complete: %+v", event)
					}
					data, err := os.ReadFile(filepath.Join(workspace, "fixture.txt"))
					if err != nil || string(data) != "workspace config inactive" {
						t.Fatalf("selected workspace did not produce its fixture: %v", err)
					}
					return
				}
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
		}
	}
	client := start()
	thread, err := client.Create(ctx, workspace, model)
	if err != nil {
		t.Fatal(err)
	}
	runTurn(client, thread.ID)
	client.Close()

	configFile := filepath.Join(account, "config.toml")
	data, err := os.ReadFile(configFile)
	if !os.IsNotExist(err) && (err != nil || bytes.Contains(data, []byte("trust_level"))) {
		t.Fatalf("selecting a workspace persisted Codex trust: %v", err)
	}
	if err := os.Remove(filepath.Join(workspace, "fixture.txt")); err != nil {
		t.Fatal(err)
	}
	trusted := fmt.Sprintf("[projects.%s]\ntrust_level=\"trusted\"\n", strconv.Quote(canonicalProject))
	if err := os.WriteFile(configFile, []byte(trusted), 0o600); err != nil {
		t.Fatal(err)
	}

	client = start()
	if _, err := client.Resume(ctx, thread.ID, workspace, model); err != nil {
		t.Fatal(err)
	}
	runTurn(client, thread.ID)
	if requests.Load() != 4 || mcpRequests.Load() != 0 {
		t.Fatalf("model requests = %d, project MCP requests = %d", requests.Load(), mcpRequests.Load())
	}
}
