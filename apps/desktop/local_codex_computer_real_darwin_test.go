//go:build desktop_local_codex_integration

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestLocalCodexInstalledCLIComputerApprovals(t *testing.T) {
	t.Run("on-request", func(t *testing.T) {
		testLocalCodexInstalledCLIComputerApprovals(t, localCodexApprovalOnRequest)
	})
	t.Run("sandbox-only", func(t *testing.T) {
		testLocalCodexInstalledCLIComputerApprovals(t, localCodexApprovalNever)
	})
}

func testLocalCodexInstalledCLIComputerApprovals(t *testing.T, policy string) {
	t.Helper()
	const model = "gpt-5.5"
	const text = "  synthetic\n文字  "
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	cli, status := discoverLocalCodex(ctx, os.Getenv("LINKSENSE_TEST_CODEX_PATH"))
	if status.State != LocalCodexReady {
		t.Fatalf("installed CLI not ready: %+v", status)
	}
	t.Logf("detected installed Codex %s", status.Version)

	type computerStep struct {
		id, tool string
		allow    bool
	}
	steps := []computerStep{
		{"declined-observe", "computer_observe", false},
		{"approved-observe", "computer_observe", true},
		{"approved-click", "computer_click", true},
		{"approved-type", "computer_type", true},
	}
	sandboxOnly := policy == localCodexApprovalNever
	if sandboxOnly {
		steps = []computerStep{{"sandbox-only-observe", "computer_observe", false}}
	}
	var grants, requests atomic.Int32
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reject := func(reason string) {
			t.Error(reason)
			w.WriteHeader(http.StatusBadRequest)
		}
		if r.Method != http.MethodPost || r.Header.Get("Cookie") != "" {
			reject("unexpected model gateway transport")
			return
		}
		switch r.URL.Path {
		case localModelGrantPath:
			if r.Header.Get("Authorization") != "Bearer fixture-access" {
				reject("model grant lost the fixture account credential")
				return
			}
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprintf(w, `{"success":true,"data":{"token":"fixture-inference-%d"}}`, grants.Add(1))
			return
		case localModelResponsesPath:
		default:
			reject("unexpected model gateway endpoint")
			return
		}
		sequence := requests.Add(1)
		if r.Header.Get("Authorization") != fmt.Sprintf("Bearer fixture-inference-%d", sequence) {
			reject("model request lost the exact fixture inference credential")
			return
		}
		type tool struct {
			Type, Name string
			Tools      []struct{ Name string }
		}
		var body struct {
			Model  string
			Stream bool
			Tools  []tool
			Input  []struct {
				Type   string
				CallID string `json:"call_id"`
				Tools  []tool
				Output json.RawMessage
			}
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&body) != nil || body.Model != model || !body.Stream {
			reject("expected a bounded streaming Responses request")
			return
		}
		var item map[string]any
		var delta string
		if sequence == 1 {
			searchAvailable := false
			for _, tool := range body.Tools {
				searchAvailable = searchAvailable || tool.Type == "tool_search"
			}
			if !searchAvailable {
				reject("Codex did not advertise tool discovery")
				return
			}
			item = map[string]any{
				"id": "search-item", "type": "tool_search_call", "execution": "client", "call_id": "search-call", "status": "completed",
				"arguments": map[string]any{"query": "computer observe click type accessibility"},
			}
		} else {
			index := int(sequence) - 2
			if index > 0 {
				prev := steps[index-1]
				want := "user cancelled MCP tool call"
				if sandboxOnly {
					want = "MCP tool call requires approval, but approval policy is never"
				} else if prev.tool == "computer_observe" && prev.allow {
					want = localComputerFixtureObs
				} else if prev.allow {
					want = "done"
				}
				found := false
				for _, input := range body.Input {
					found = found || (input.Type == "function_call_output" && input.CallID == prev.id && strings.Contains(string(input.Output), want))
				}
				if !found {
					reject("missing native result for " + prev.id)
					return
				}
			}
			if index == len(steps) {
				delta = "Synthetic Computer Use finished."
				item = map[string]any{"id": "answer", "type": "message", "role": "assistant", "status": "completed",
					"content": []map[string]any{{"type": "output_text", "text": delta, "annotations": []any{}}},
				}
			} else if index < len(steps) {
				step := steps[index]
				var toolName, namespace string
				for _, input := range body.Input {
					if input.Type != "tool_search_output" || input.CallID != "search-call" {
						continue
					}
					for _, candidate := range input.Tools {
						if candidate.Name == step.tool || strings.HasSuffix(candidate.Name, "__"+step.tool) {
							toolName = candidate.Name
						}
						for _, child := range candidate.Tools {
							if candidate.Type == "namespace" && child.Name == step.tool {
								toolName, namespace = child.Name, candidate.Name
							}
						}
					}
				}
				if toolName == "" {
					reject("native tool discovery did not expose " + step.tool)
					return
				}
				args := map[string]string{}
				if step.tool != "computer_observe" {
					args["observation_id"], args["ref"] = localComputerFixtureObs, localComputerFixtureRef
				}
				if step.tool == "computer_type" {
					args["text"] = text
				}
				encoded, _ := json.Marshal(args)
				item = map[string]any{"id": "item-" + step.id, "type": "function_call", "call_id": step.id, "name": toolName, "arguments": string(encoded)}
				if namespace != "" {
					item["namespace"] = namespace
				}
			} else {
				reject("unexpected repeated model request")
				return
			}
		}
		w.Header().Set("Content-Type", "text/event-stream")
		localCodexSSEFixture(t, w, sequence, item, delta)
	}))
	defer gateway.Close()

	root, workspace := t.TempDir(), t.TempDir()
	server, err := url.Parse(gateway.URL)
	if err != nil {
		t.Fatal(err)
	}
	d := &Desktop{
		server: server, serverProfile: testServerProfile(server.String()),
		dataRoot: root, desktopWorkbench: true,
	}
	d.session = &sessionTransport{server: server, account: &d.account, base: gateway.Client().Transport}
	expires := time.Now().Add(time.Hour)
	d.account.set(accountFixture, expires)
	lease, ok := d.account.localLease(false)
	if !ok || !d.account.setAccessToken(lease, "fixture-access", expires) {
		t.Fatal("could not create fixture account")
	}
	platform, executor := localComputerFixtureDriver()
	executed := make(chan m1bComputerAct, 2)
	executor.actFixture = func(_ context.Context, act m1bComputerAct) m1bComputerResult {
		executed <- act
		return m1bComputerActOutcome(m1bComputerActResult{OK: true, Effect: "done"})
	}
	d.localCodex.computerPlatform = platform
	run := &desktopLocalCodexRun{id: newLocalRootID(), lease: lease, ctx: ctx}
	run.computer = d.newLocalCodexComputer(run)
	if !run.computer.isAvailable() {
		t.Fatal("eligible Computer Use platform was not installed")
	}
	defer run.computer.session.close()
	relay, err := d.startLocalCodexRelay(ctx, lease, run.computer)
	if err != nil {
		t.Fatal(err)
	}
	defer relay.close()
	events := make(chan LocalCodexEvent, 64)
	client, err := startLocalCodex(ctx, cli, filepath.Join(root, "account"), root, relay.url, relay.token,
		func(event LocalCodexEvent) { events <- event }, run.computer)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	if client.computer == nil || client.computer.endpoint == "" {
		t.Fatal("the installed Codex did not receive the Computer Use MCP")
	}
	run.client = client
	if !sandboxOnly {
		remote, err := client.openThread(ctx, "thread/start", "", workspace, model, true)
		if err != nil {
			t.Fatalf("open remote turn without Computer Use: %v", err)
		}
		var inventory struct {
			Data []struct {
				Name, RuntimeStatus string
				Tools               map[string]json.RawMessage
			}
			NextCursor string
		}
		err = client.call(ctx, "mcpServerStatus/list", map[string]string{
			"threadId": remote.ID, "serverName": localCodexComputerServer, "detail": "toolsAndAuthOnly",
		}, &inventory)
		if err != nil || inventory.Data == nil || inventory.NextCursor != "" {
			t.Fatalf("read remote MCP inventory: %v", err)
		}
		for _, server := range inventory.Data {
			if server.Name != localCodexComputerServer || server.RuntimeStatus != "disabled" || len(server.Tools) != 0 {
				t.Fatal("Computer Use remained enabled on a remote thread")
			}
		}
	}
	thread, err := client.Create(ctx, workspace, model)
	if err != nil {
		t.Fatal(err)
	}
	turn, uncertain, err := client.StartTurnWithClientID(
		ctx, thread.ID, model, "", "Use the synthetic Computer Use fixture.", newLocalRootID(), policy,
	)
	if err != nil || uncertain {
		t.Fatalf("fixture turn did not start: uncertain=%v err=%v", uncertain, err)
	}
	index, resolutions := 0, 0
	for {
		select {
		case event := <-events:
			if event.ThreadID != thread.ID || event.TurnID != turn.ID {
				continue
			}
			switch event.Kind {
			case "approvalRequested":
				if sandboxOnly || index >= len(steps) || event.Approval == nil {
					t.Fatalf("unexpected native approval: %+v", event)
				}
				step, approval := steps[index], event.Approval
				wantKind := map[string]string{"computer_observe": "computerObserve", "computer_click": "computerClick", "computer_type": "computerType"}[step.tool]
				wantObserves, wantActs := 0, 0
				if index >= 2 {
					wantObserves = 1
				}
				if index == 3 {
					wantActs = 1
				}
				if approval.Kind != wantKind || approval.ItemID != step.id || executor.observeCount() != wantObserves || len(executed) != wantActs {
					t.Fatalf("wrong approval or premature driver action at %s: %+v", step.id, approval)
				}
				if index < 2 && (platform.picks.Load() != 0 || approval.Target != "") {
					t.Fatalf("window selected before explicit observation approval: %+v", approval)
				}
				if index >= 2 && (approval.Target != "Synthetic Editor" || approval.Ref != localComputerFixtureRef) {
					t.Fatalf("missing exact window and ref: %+v", approval)
				}
				if step.tool == "computer_type" && approval.Text != text {
					t.Fatalf("approval text changed: %+v", approval)
				}
				if err := client.Approve(ctx, thread.ID, approval.ID, step.allow); err != nil {
					t.Fatal(err)
				}
				index++
			case "approvalResolved":
				resolutions++
			case "turnCompleted":
				if sandboxOnly {
					if event.Turn == nil || event.Turn.Status != "completed" || index != 0 || resolutions != 0 ||
						requests.Load() != 3 || grants.Load() != 3 || platform.picks.Load() != 0 ||
						executor.observeCount() != 0 || len(executed) != 0 || len(client.PendingApprovals(thread.ID)) != 0 {
						t.Fatalf("sandbox-only native rejection was not isolated: turn=%+v approvals=%d resolutions=%d requests=%d grants=%d picks=%d observes=%d acts=%d",
							event.Turn, index, resolutions, requests.Load(), grants.Load(), platform.picks.Load(), executor.observeCount(), len(executed))
					}
					return
				}
				if event.Turn == nil || event.Turn.Status != "completed" || index != len(steps) || resolutions != len(steps) ||
					requests.Load() != 6 || grants.Load() != 6 || platform.picks.Load() != 1 ||
					executor.observeCount() != 1 || len(executed) != 2 || len(client.PendingApprovals(thread.ID)) != 0 {
					t.Fatalf("incomplete native proof: turn=%+v index=%d resolutions=%d requests=%d grants=%d picks=%d observes=%d acts=%d",
						event.Turn, index, resolutions, requests.Load(), grants.Load(), platform.picks.Load(), executor.observeCount(), len(executed))
				}
				click, typed := <-executed, <-executed
				if click.Action != "click" || click.Ref != localComputerFixtureRef || click.ObservationID != localComputerFixtureObs ||
					typed.Action != "type" || typed.Ref != click.Ref || typed.ObservationID != click.ObservationID || typed.Text != text {
					t.Fatalf("driver input changed: click=%+v type=%+v", click, typed)
				}
				executor.awaitClosed(t)
				return
			}
		case <-ctx.Done():
			t.Fatalf("native turn timed out at approval %d after %d model requests", index, requests.Load())
		}
	}
}
