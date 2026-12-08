//go:build desktop_local_codex_integration

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func collectCodexSchemaMethods(value any, methods map[string]struct{}) {
	switch value := value.(type) {
	case []any:
		for _, item := range value {
			collectCodexSchemaMethods(item, methods)
		}
	case map[string]any:
		if method, ok := value["method"].(map[string]any); ok {
			if values, ok := method["enum"].([]any); ok && len(values) == 1 {
				if name, ok := values[0].(string); ok {
					methods[name] = struct{}{}
				}
			}
		}
		for _, item := range value {
			collectCodexSchemaMethods(item, methods)
		}
	}
}

func TestLocalCodexInstalledCLISchemaCompatibility(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	cli, status := discoverLocalCodex(ctx, os.Getenv("LINKSENSE_TEST_CODEX_PATH"))
	if status.State != LocalCodexReady {
		t.Fatalf("installed CLI not ready: %+v", status)
	}
	output := t.TempDir()
	command := exec.CommandContext(
		ctx,
		cli.commandPath(),
		cli.arguments("app-server", "generate-json-schema", "--experimental", "--out", output)...,
	)
	command.Env = localCodexEnvironment(cli.searchPath, t.TempDir())
	if err := command.Run(); err != nil {
		t.Fatalf("generate installed Codex schema: %v", err)
	}
	methods := make(map[string]struct{})
	for _, name := range []string{
		"codex_app_server_protocol.schemas.json",
		"codex_app_server_protocol.v2.schemas.json",
	} {
		data, err := os.ReadFile(filepath.Join(output, name))
		if err != nil {
			t.Fatal(err)
		}
		var schema any
		if json.Unmarshal(data, &schema) != nil {
			t.Fatalf("invalid generated schema %s", name)
		}
		collectCodexSchemaMethods(schema, methods)
	}
	required := []string{
		"initialize",
		"initialized",
		"windowsSandbox/readiness",
		"command/exec",
		"config/read",
		"configRequirements/read",
		"mcpServerStatus/list",
		"thread/list",
		"thread/read",
		"thread/turns/list",
		"thread/start",
		"thread/resume",
		"thread/unsubscribe",
		"thread/name/set",
		"thread/delete",
		"turn/start",
		"turn/steer",
		"turn/interrupt",
		"review/start",
		"turn/started",
		"turn/completed",
		"item/started",
		"item/completed",
		"item/agentMessage/delta",
		"item/commandExecution/outputDelta",
		"item/fileChange/patchUpdated",
		"turn/diff/updated",
		"thread/tokenUsage/updated",
		"turn/plan/updated",
		"item/commandExecution/requestApproval",
		"item/fileChange/requestApproval",
		"item/tool/requestUserInput",
		"serverRequest/resolved",
	}
	for _, method := range required {
		if _, ok := methods[method]; !ok {
			t.Errorf("installed Codex %s schema lacks required method %q", status.Version, method)
		}
	}
	// Thread admission depends on these experimental response fields.
	for _, name := range []string{"ThreadStartResponse", "ThreadResumeResponse"} {
		t.Run(name, func(t *testing.T) {
			type definitionRef struct {
				Ref string `json:"$ref"`
			}
			var schema struct {
				Properties struct {
					RuntimeWorkspaceRoots struct {
						Type  string
						Items definitionRef
					}
					ActivePermissionProfile struct{ AnyOf []definitionRef }
				}
				Definitions struct {
					AbsolutePathBuf         struct{ Type string }
					ActivePermissionProfile struct {
						Type       string
						Properties struct{ ID struct{ Type string } }
						Required   []string
					}
				}
			}
			data, err := os.ReadFile(filepath.Join(output, "v2", name+".json"))
			if err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(data, &schema); err != nil {
				t.Fatal(err)
			}
			roots := schema.Properties.RuntimeWorkspaceRoots
			if roots.Type != "array" || roots.Items.Ref != "#/definitions/AbsolutePathBuf" ||
				schema.Definitions.AbsolutePathBuf.Type != "string" {
				t.Errorf("installed Codex %s schema %s lacks runtimeWorkspaceRoots as an absolute path array", status.Version, name)
			}
			profile := schema.Definitions.ActivePermissionProfile
			profileRef := definitionRef{Ref: "#/definitions/ActivePermissionProfile"}
			if !slices.Contains(schema.Properties.ActivePermissionProfile.AnyOf, profileRef) ||
				profile.Type != "object" || profile.Properties.ID.Type != "string" || !slices.Contains(profile.Required, "id") {
				t.Errorf("installed Codex %s schema %s lacks activePermissionProfile with a string id", status.Version, name)
			}
		})
	}
}

// The opt-in test exercises an installed CLI without using a LinkSense or
// OpenAI account. The only model responses are loopback test fixtures.
func TestLocalCodexInstalledCLI(t *testing.T) {
	const owner = accountFixture
	const access = "ignored" // The synthetic token from refreshSessionBody.
	const model = "gpt-5.5"
	approvedCommand := "printf 'local-approval-confirmed'"
	tokenIsolationCommand := `test -z "${LINKSENSE_LOCAL_CODEX_RELAY_TOKEN+x}" && printf 'relay-token-absent'`
	if runtime.GOOS == "windows" {
		approvedCommand = `powershell -NoProfile -Command "Write-Output 'local-approval-confirmed'"`
		tokenIsolationCommand = `powershell -NoProfile -Command "if (-not (Test-Path Env:LINKSENSE_LOCAL_CODEX_RELAY_TOKEN)) { Write-Output 'relay-token-absent' }"`
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cli, status := discoverLocalCodex(ctx, os.Getenv("LINKSENSE_TEST_CODEX_PATH"))
	if status.State != LocalCodexReady {
		t.Fatalf("installed CLI not ready: %+v", status)
	}
	t.Logf("detected installed Codex %s", status.Version)
	var grants, requests, refreshes atomic.Int32
	var offline atomic.Bool
	var issued sync.Map
	parked := make(chan struct{})
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == refreshSessionPath {
			w.Header().Set(desktopProtocolHeader, desktopProtocolVersion)
			sequence := refreshes.Add(1)
			want := "seed-fixture-refresh"
			if sequence > 1 {
				want = "rotated-fixture-refresh-1"
			}
			cookie, err := r.Cookie(refreshCookieName)
			if r.Method != http.MethodPost || err != nil || cookie.Value != want || r.Header.Get("Authorization") != "" {
				t.Error("the account refresh did not carry only the native fixture credential")
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			if offline.Load() {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			w.Header().Set("Set-Cookie", rotationCookie(fmt.Sprintf("rotated-fixture-refresh-%d", sequence), 3600))
			_, _ = io.WriteString(w, refreshSessionBody(owner, time.Now().Add(time.Hour)))
			return
		}
		if r.Method != http.MethodPost || r.Header.Get("Cookie") != "" {
			t.Error("the model relay made an unexpected HTTP request")
			w.WriteHeader(http.StatusForbidden)
			return
		}
		auth := r.Header.Get("Authorization")
		switch r.URL.Path {
		case localModelGrantPath:
			var body map[string]string
			if auth != "Bearer "+access || json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body) != nil ||
				len(body) != 1 || body["model"] != model {
				t.Error("grant request did not carry exactly the native credential and model")
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			grant := fmt.Sprintf("fixture-inference-%d", grants.Add(1))
			issued.Store("Bearer "+grant, struct{}{})
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, `{"success":true,"data":{"token":%q}}`, grant)
			return
		case localModelResponsesPath:
			if _, ok := issued.LoadAndDelete(auth); !ok {
				t.Error("model request did not carry a single-use inference grant")
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
		default:
			t.Errorf("unexpected LinkSense endpoint %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		var body map[string]json.RawMessage
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&body); err != nil || string(body["model"]) != `"`+model+`"` || string(body["stream"]) != "true" {
			t.Errorf("receiver did not get a valid streaming model request: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		sequence := requests.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		switch sequence {
		case 1:
			tokenArguments, _ := json.Marshal(map[string]string{"cmd": tokenIsolationCommand})
			var keys []string
			for key := range body {
				keys = append(keys, key)
			}
			slices.Sort(keys)
			var tools []struct{ Type, Name string }
			if err := json.Unmarshal(body["tools"], &tools); err != nil {
				t.Errorf("invalid tools: %v", err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			t.Logf("Codex request keys=%v tools=%+v", keys, tools)
			if !slices.ContainsFunc(tools, func(tool struct{ Type, Name string }) bool {
				return tool.Type == "function" && tool.Name == "exec_command"
			}) {
				t.Error("fixture expected Codex to advertise exec_command")
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			localCodexSSEFixture(t, w, sequence, map[string]any{
				"type": "function_call", "id": "exec-item", "call_id": "exec-call", "name": "exec_command",
				"arguments": string(tokenArguments),
			}, "")
		case 2:
			var input []struct {
				Type   string
				CallID string `json:"call_id"`
				Output json.RawMessage
			}
			if err := json.Unmarshal(body["input"], &input); err != nil ||
				!slices.ContainsFunc(input, func(item struct {
					Type   string
					CallID string `json:"call_id"`
					Output json.RawMessage
				}) bool {
					return item.Type == "function_call_output" && item.CallID == "exec-call" &&
						strings.Contains(string(item.Output), "relay-token-absent")
				}) {
				t.Error("local tool did not confirm the relay token was absent")
			}
			arguments, _ := json.Marshal(map[string]string{
				"cmd": approvedCommand, "sandbox_permissions": "require_escalated",
				"justification": "May this local test print a fixture marker?",
			})
			localCodexSSEFixture(t, w, sequence, map[string]any{
				"type": "function_call", "id": "approved-item", "call_id": "approved-call", "name": "exec_command",
				"arguments": string(arguments),
			}, "")
		case 3:
			localCodexSSEFixture(t, w, sequence, map[string]any{
				"type": "custom_tool_call", "id": "patch-item", "call_id": "patch-call", "name": "apply_patch",
				"input": "*** Begin Patch\n*** Add File: result.md\n+# Test result\n*** End Patch",
			}, "")
		case 4, 6:
			text := "Finished locally."
			if sequence == 6 {
				text = "Resumed locally."
			}
			item := map[string]any{
				"type": "message", "id": fmt.Sprintf("message-%d", sequence), "role": "assistant", "status": "completed",
				"content": []map[string]any{{"type": "output_text", "text": text, "annotations": []any{}}},
			}
			localCodexSSEFixture(t, w, sequence, item, text)
		case 5:
			w.WriteHeader(http.StatusOK)
			w.(http.Flusher).Flush()
			close(parked)
			select {
			case <-r.Context().Done():
			case <-ctx.Done():
			}
		default:
			t.Errorf("unexpected repeat model request %d", sequence)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer gateway.Close()
	server, err := url.Parse(gateway.URL)
	if err != nil {
		t.Fatal(err)
	}
	private := t.TempDir()
	workspace, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	profile := testServerProfile(server.String())
	home := filepath.Join(
		private, localCodexDirectory, serverCredentialKey(profile.InstanceID, server, owner),
	)
	newDesktop := func() *Desktop {
		d := &Desktop{server: server, serverProfile: profile, dataRoot: private}
		d.session = newOfflineAccountFixtureTransport(server, private, &d.account)
		d.session.base = gateway.Client().Transport
		return d
	}
	d := newDesktop()
	seedRefreshSession(t, d.session, "seed-fixture-refresh", time.Now().Add(time.Hour))
	runOfflineFixtureRefresh(t, d.session)
	lease, ok := d.account.lease()
	if !ok || lease.id != owner {
		t.Fatal("the fixture could not establish a native account lease")
	}
	events := make(chan LocalCodexEvent, 256)
	publish := func(event LocalCodexEvent) {
		select {
		case events <- event:
		default:
			t.Error("test event buffer exhausted")
		}
	}
	start := func(relay *localCodexRelay) *localCodexClient {
		t.Helper()
		var baseURL, token string
		if relay != nil {
			baseURL, token = relay.url, relay.token
		}
		client, err := startLocalCodex(ctx, cli, home, private, baseURL, token, publish)
		if err != nil {
			t.Fatalf("start installed CLI: %v", err)
		}
		t.Cleanup(client.Close)
		return client
	}
	relay, err := d.startLocalCodexRelay(ctx, lease)
	if err != nil {
		t.Fatal(err)
	}
	defer relay.close()
	client := start(relay)
	if requests.Load() != 0 {
		t.Fatal("startup made a model request")
	}
	thread, err := client.Create(ctx, workspace, model)
	if err != nil {
		t.Fatalf("create thread: %v", err)
	}
	initialHistory, err := client.History(ctx, thread.ID, "")
	if err != nil || initialHistory.Turns == nil || len(initialHistory.Turns) != 0 || initialHistory.NextCursor != "" {
		t.Fatalf("native history before first user message: %+v, %v", initialHistory, err)
	}
	// An App Server restart before the first request materializes the thread
	// must allow the user to explicitly start again.
	emptyThread, err := client.Create(ctx, workspace, model)
	if err != nil {
		t.Fatal(err)
	}
	startTurn := func(client *localCodexClient, prompt string) LocalCodexTurn {
		t.Helper()
		turn, err := client.StartTurn(ctx, thread.ID, model, "", prompt)
		if err != nil {
			t.Fatalf("start turn: %v", err)
		}
		return turn
	}
	waitTurn := func(turn LocalCodexTurn, expectedStatus string, allowFixtureApproval bool) []LocalCodexEvent {
		t.Helper()
		var seen []LocalCodexEvent
		for {
			select {
			case event := <-events:
				if event.ThreadID != thread.ID || event.TurnID != turn.ID {
					continue
				}
				seen = append(seen, event)
				if event.Kind == "approvalRequested" {
					approval := event.Approval
					if !allowFixtureApproval || approval == nil || approval.ItemID != "approved-call" ||
						approval.Kind != "command" || !strings.Contains(approval.Command, approvedCommand) ||
						!sameLocalCodexDirectory(approval.Cwd, workspace) {
						t.Fatalf("unexpected approval: %+v", approval)
					}
					if err := client.Approve(ctx, thread.ID, approval.ID, true); err != nil {
						t.Fatalf("native command approval: %v", err)
					}
					allowFixtureApproval = false
				}
				if event.Kind == "turnCompleted" {
					if event.Turn == nil || event.Turn.Status != expectedStatus {
						t.Fatalf("turn terminal state: %+v", event.Turn)
					}
					return seen
				}
			case <-ctx.Done():
				t.Fatalf("waiting for %s: observed events %+v", expectedStatus, seen)
			}
		}
	}
	const firstClientID = "60000000-0000-4000-8000-000000000037"
	first, uncertain, err := client.StartTurnWithClientID(
		ctx, thread.ID, model, "", "Create the fixture report.", firstClientID, localCodexApprovalOnRequest,
	)
	if err != nil || uncertain {
		t.Fatalf("start correlated turn: uncertain=%t, %v", uncertain, err)
	}
	seen := waitTurn(first, "completed", true)
	if !slices.ContainsFunc(seen, func(event LocalCodexEvent) bool { return event.Kind == "approvalResolved" }) ||
		!slices.ContainsFunc(seen, func(event LocalCodexEvent) bool {
			return event.Kind == "itemCompleted" && event.Item != nil && event.Item.Kind == "command" &&
				event.Item.Status == "completed" && strings.Contains(event.Item.Output, "local-approval-confirmed")
		}) {
		t.Error("the installed CLI did not complete the one-time command approval")
	}
	if !slices.ContainsFunc(seen, func(event LocalCodexEvent) bool {
		return event.Kind == "assistantDelta" && event.Delta == "Finished locally."
	}) {
		t.Error("did not observe native assistant streaming")
	}
	if !slices.ContainsFunc(seen, func(event LocalCodexEvent) bool {
		return event.Kind == "itemCompleted" && event.Item != nil && event.Item.Kind == "fileChange" &&
			slices.ContainsFunc(event.Item.Paths, func(path string) bool { return filepath.Base(path) == "result.md" })
	}) {
		t.Error("did not observe completed file change with artifact path")
	}
	if data, err := os.ReadFile(filepath.Join(workspace, "result.md")); err != nil || string(data) != "# Test result\n" {
		t.Errorf("fixture artifact incorrect: %v", err)
	}
	second := startTurn(client, "Wait for interruption.")
	select {
	case <-parked:
	case <-ctx.Done():
		t.Fatal("interrupt fixture did not start its model stream")
	}
	if err := client.Interrupt(ctx, thread.ID, second.ID); err != nil {
		t.Fatalf("interrupt: %v", err)
	}
	waitTurn(second, "interrupted", false)
	client.Close()
	relay.close()
	offline.Store(true)
	d = newDesktop()
	offlineLease := requireOfflineFixtureLease(t, d.session)
	if blockedRelay, err := d.startLocalCodexRelay(ctx, offlineLease); !errors.Is(err, errAccountRequired) {
		if blockedRelay != nil {
			blockedRelay.close()
		}
		t.Fatalf("the restored account could create a model relay: %v", err)
	}
	client = start(nil)
	if !client.readOnly {
		t.Fatal("offline restoration did not start a read-only Codex client")
	}
	if accepted, err := client.ReconcileSubmission(ctx, thread.ID, firstClientID); err != nil ||
		accepted.State != "accepted" || accepted.TurnID != first.ID {
		t.Fatalf("installed Codex did not persist the submission correlation: %+v, %v", accepted, err)
	}
	if absent, err := client.ReconcileSubmission(ctx, emptyThread.ID, firstClientID); err != nil ||
		absent.State != "notFound" {
		t.Fatalf("installed Codex did not confirm an unmaterialized submission: %+v, %v", absent, err)
	}
	page, err := client.List(ctx, "", "")
	if err != nil || len(page.Threads) != 1 || page.Threads[0].ID != thread.ID {
		t.Fatalf("native list after restart: %+v, %v", page, err)
	}
	reopened, err := client.Read(ctx, thread.ID)
	if err != nil || !sameLocalCodexDirectory(workspace, reopened.Cwd) {
		t.Fatalf("native read after restart: %+v, %v", reopened, err)
	}
	history, err := client.History(ctx, thread.ID, "")
	if err != nil || len(history.Turns) != 2 || history.Turns[0].ID != second.ID || history.Turns[0].Status != "interrupted" || history.Turns[1].ID != first.ID {
		t.Fatalf("native history after restart: %+v, %v", history, err)
	}
	if !slices.ContainsFunc(history.Turns[1].Items, func(item LocalCodexItem) bool {
		return item.Kind == "fileChange" && slices.ContainsFunc(item.Paths, func(path string) bool { return filepath.Base(path) == "result.md" })
	}) {
		t.Error("the saved history did not include the artifact path")
	}
	root, name, err := d.localCodexArtifactPath(ctx, &desktopLocalCodexRun{client: client}, thread.ID, "result.md")
	if err != nil {
		t.Fatal(err)
	}
	if artifact, err := readLocalCodexArtifact(root, name); err != nil ||
		artifact.State != "text" || artifact.Text != "# Test result\n" {
		t.Fatalf("offline artifact preview: %+v, %v", artifact, err)
	}
	if _, err := client.Create(ctx, workspace, model); !errors.Is(err, errAccountRequired) {
		t.Fatalf("offline thread creation was admitted: %v", err)
	}
	if _, err := client.Resume(ctx, thread.ID, reopened.Cwd, model); !errors.Is(err, errAccountRequired) {
		t.Fatalf("offline thread resume was admitted: %v", err)
	}
	if _, err := client.StartTurn(ctx, thread.ID, model, "", "Offline turn must be refused."); !errors.Is(err, errAccountRequired) {
		t.Fatalf("offline inference was admitted: %v", err)
	}
	if err := client.Interrupt(ctx, thread.ID, second.ID); !errors.Is(err, errAccountRequired) {
		t.Fatalf("offline turn mutation was admitted: %v", err)
	}
	if len(client.PendingApprovals(thread.ID)) != 0 || grants.Load() != 5 || requests.Load() != 5 {
		t.Fatal("offline history published an approval or made an inference request")
	}
	client.Close()
	offline.Store(false)
	runOfflineFixtureRefresh(t, d.session)
	lease, ok = d.account.lease()
	if !ok || lease.id != owner || offlineLease.sessionCtx.Err() == nil {
		t.Fatal("reconnection did not replace the offline lease")
	}
	relay, err = d.startLocalCodexRelay(ctx, lease)
	if err != nil {
		t.Fatal(err)
	}
	defer relay.close()
	client = start(relay)
	if _, err := client.Resume(ctx, thread.ID, reopened.Cwd, model); err != nil {
		t.Fatalf("native resume: %v", err)
	}
	waitTurn(startTurn(client, "Confirm this conversation resumed."), "completed", false)
	if grants.Load() != 6 || requests.Load() != 6 || refreshes.Load() != 3 {
		t.Errorf("got %d refreshes, %d grants and %d inference requests, want 3/6/6", refreshes.Load(), grants.Load(), requests.Load())
	}
}

func localCodexSSEFixture(t *testing.T, w http.ResponseWriter, sequence int32, item map[string]any, delta string) {
	t.Helper()
	id := fmt.Sprintf("resp-%d", sequence)
	write := func(event string, data map[string]any) {
		data["type"] = event
		payload, err := json.Marshal(data)
		if err != nil {
			t.Errorf("encode fixture: %v", err)
			return
		}
		fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, payload)
	}
	write("response.created", map[string]any{"response": map[string]any{"id": id, "status": "in_progress"}})
	write("response.output_item.added", map[string]any{"output_index": 0, "item": item})
	if delta != "" {
		write("response.output_text.delta", map[string]any{"output_index": 0, "content_index": 0, "item_id": item["id"], "delta": delta})
	}
	write("response.output_item.done", map[string]any{"output_index": 0, "item": item})
	write("response.completed", map[string]any{"response": map[string]any{
		"id": id, "status": "completed", "output": []any{item},
		"usage": map[string]any{"input_tokens": 10, "output_tokens": 2, "total_tokens": 12},
	}})
}
