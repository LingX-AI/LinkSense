//go:build darwin || linux || windows

package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

const (
	localCodexFixtureToken           = "linksense-stdio-test-fixture"
	localCodexFixtureThread          = "11111111-1111-7111-8111-111111111111"
	localCodexFixtureStallInitialize = "fixture-stall-initialize"
)

// Run the same test executable as a private stdio peer. Routine tests do not
// need a real Codex installation or account.
func init() {
	name := filepath.Base(os.Args[0])
	discoverable := name == "codex" || name == "codex.exe"
	if discoverable && len(os.Args) == 2 && os.Args[1] == "--version" {
		fmt.Println("codex-cli", localCodexMinimumVersion)
		os.Exit(0)
	}
	token := os.Getenv(localCodexBearerEnv)
	if len(os.Args) < 2 || os.Args[1] != "app-server" || token == "" ||
		(!discoverable && token != localCodexFixtureToken) {
		return
	}
	if localCodexFixture() != nil {
		os.Exit(1)
	}
	os.Exit(0)
}

func localCodexFixture() error {
	input, output := bufio.NewScanner(os.Stdin), json.NewEncoder(os.Stdout)
	home := os.Getenv("CODEX_HOME")
	var first localCodexRPCFrame
	var nextHistoryError json.RawMessage
	decisions := make(map[string]string)
	questionAnswers := make(map[string]map[string][]string)
	var lastSearch, renamed, steered, startedClientID, steeredClientID, historyClientID string
	var startedPolicy, openedPolicy, interruptedTurnID string
	var startedModel string
	threadCwd := home
	nativeThreadStatus := "idle"
	sandboxReadiness := "ready"
	var remoteConfig, managedRequirements json.RawMessage
	sandboxProbeResult := map[string]any{"exitCode": 0, "stdout": "LINKSENSE_SANDBOX_READY\r\n", "stderr": ""}
	var startedImages, steeredImages int
	var deleted bool
	for input.Scan() {
		var message localCodexRPCFrame
		if err := json.Unmarshal(input.Bytes(), &message); err != nil {
			return err
		}
		var result any = struct{}{}
		switch message.Method {
		case "initialize":
			marker := filepath.Join(home, localCodexFixtureStallInitialize)
			if _, err := os.Stat(marker); err == nil {
				if err := os.WriteFile(marker, []byte("received"), 0o600); err != nil {
					return err
				}
				continue
			}
			var params struct {
				Capabilities struct{ ExperimentalAPI bool }
			}
			if json.Unmarshal(message.Params, &params) != nil || !params.Capabilities.ExperimentalAPI {
				return errors.New("expected the named permission profile capability")
			}
			result = map[string]string{"codexHome": home, "platformFamily": "unix"}
		case "initialized":
			continue
		case "config/read":
			result = map[string]any{
				"layers": []any{
					map[string]any{"name": map[string]string{"type": "sessionFlags"}},
					map[string]any{"name": map[string]string{"type": "user", "file": filepath.Join(home, "config.toml")}, "config": remoteConfig},
					map[string]any{"name": map[string]string{"type": "system", "file": filepath.Join(filepath.Dir(home), "system", "config.toml")}},
				},
			}
		case "fixture/config":
			remoteConfig = message.Params
		case "configRequirements/read":
			result = map[string]json.RawMessage{"requirements": managedRequirements}
		case "fixture/config-requirements":
			managedRequirements = message.Params
		case "windowsSandbox/readiness":
			result = map[string]string{"status": sandboxReadiness}
		case "fixture/sandbox-readiness":
			if err := json.Unmarshal(message.Params, &sandboxReadiness); err != nil {
				return err
			}
		case "fixture/sandbox-probe-result":
			sandboxProbeResult = nil
			if err := json.Unmarshal(message.Params, &sandboxProbeResult); err != nil {
				return err
			}
		case "command/exec":
			var params struct {
				Command        []string
				Cwd            string
				TimeoutMs      int
				OutputBytesCap int
			}
			if json.Unmarshal(message.Params, &params) != nil || len(params.Command) != 5 ||
				!filepath.IsAbs(params.Cwd) || params.Command[0] != filepath.Join(params.Cwd, "cmd.exe") ||
				strings.Join(params.Command[1:], " ") != "/d /c echo LINKSENSE_SANDBOX_READY" ||
				params.TimeoutMs != 4000 || params.OutputBytesCap != 128 {
				return errors.New("invalid sandbox probe")
			}
			result = sandboxProbeResult
		case "thread/list":
			var params struct{ SearchTerm string }
			if json.Unmarshal(message.Params, &params) != nil {
				return errors.New("invalid thread list request")
			}
			lastSearch = params.SearchTerm
			result = map[string]any{"data": []any{}}
		case "thread/read":
			var params struct{ ThreadID string }
			if json.Unmarshal(message.Params, &params) != nil || params.ThreadID != localCodexFixtureThread {
				return errors.New("invalid thread read request")
			}
			result = map[string]any{"thread": map[string]any{
				"id": localCodexFixtureThread, "cwd": threadCwd, "modelProvider": localCodexProviderID,
				"status": map[string]string{"type": nativeThreadStatus},
			}}
		case "fixture/thread-cwd":
			if json.Unmarshal(message.Params, &threadCwd) != nil || !filepath.IsAbs(threadCwd) {
				return errors.New("invalid fixture thread cwd")
			}
		case "fixture/thread-status":
			if json.Unmarshal(message.Params, &nativeThreadStatus) != nil ||
				(nativeThreadStatus != "idle" && nativeThreadStatus != "active") {
				return errors.New("invalid fixture thread status")
			}
		case "thread/name/set":
			var params struct{ ThreadID, Name string }
			if json.Unmarshal(message.Params, &params) != nil || params.ThreadID != localCodexFixtureThread {
				return errors.New("invalid rename request")
			}
			renamed = params.Name
		case "thread/delete":
			var params struct{ ThreadID string }
			if json.Unmarshal(message.Params, &params) != nil || params.ThreadID != localCodexFixtureThread {
				return errors.New("invalid delete request")
			}
			deleted = true
		case "turn/steer":
			var params struct {
				ThreadID, ExpectedTurnID, ClientUserMessageID string
				Input                                         []struct{ Type, Text, Path string }
			}
			if json.Unmarshal(message.Params, &params) != nil || params.ThreadID != localCodexFixtureThread ||
				params.ExpectedTurnID != "turn" || !validUUID(params.ClientUserMessageID) {
				return errors.New("invalid steer request")
			}
			var ok bool
			steered, steeredImages, ok = localCodexFixtureInput(params.Input)
			if !ok {
				return errors.New("invalid steer input")
			}
			steeredClientID = params.ClientUserMessageID
			if steered == "Close before acknowledging" {
				return nil
			}
			result = map[string]string{"turnId": params.ExpectedTurnID}
		case "turn/start":
			var params struct {
				ThreadID, Model, ClientUserMessageID, ApprovalPolicy string
				Input                                                []struct{ Type, Text, Path string }
			}
			if json.Unmarshal(message.Params, &params) != nil || params.ThreadID != localCodexFixtureThread ||
				!validUUID(params.ClientUserMessageID) || (params.ApprovalPolicy != "on-request" && params.ApprovalPolicy != "never") {
				return errors.New("invalid turn start request")
			}
			var ok bool
			_, startedImages, ok = localCodexFixtureInput(params.Input)
			if !ok {
				return errors.New("invalid turn start input")
			}
			startedClientID, startedPolicy = params.ClientUserMessageID, params.ApprovalPolicy
			startedModel = params.Model
			if params.Model == "fixture-uncertain-start" {
				// A reply without a valid turn cannot establish whether the submission ran.
				break
			}
			if params.Model == "fixture-no-reply" {
				continue
			}
			if params.Model == "fixture-close-before-reply" {
				return nil
			}
			if err := output.Encode(map[string]any{
				"method": "item/completed",
				"params": map[string]any{
					"threadId": localCodexFixtureThread,
					"turnId":   "turn",
					"item": map[string]any{
						"id": "submitted-user-message", "type": "userMessage",
						"clientId": params.ClientUserMessageID, "content": params.Input,
					},
				},
			}); err != nil {
				return err
			}
			result = map[string]any{
				"turn": map[string]any{"id": "turn", "status": "inProgress", "items": []any{}},
			}
		case "turn/interrupt":
			var params struct{ ThreadID, TurnID string }
			if json.Unmarshal(message.Params, &params) != nil ||
				params.ThreadID != localCodexFixtureThread || params.TurnID != "turn" {
				return errors.New("invalid interrupt")
			}
			interruptedTurnID = params.TurnID
			switch startedModel {
			case "fixture-interrupt-rejected":
				if err := output.Encode(map[string]any{
					"id": message.ID, "error": map[string]any{"code": -32600, "message": "no active turn to interrupt"},
				}); err != nil {
					return err
				}
				continue
			case "fixture-interrupt-no-reply":
				continue
			}
			if err := output.Encode(map[string]any{
				"method": "turn/completed",
				"params": map[string]any{
					"threadId": localCodexFixtureThread,
					"turn":     map[string]any{"id": params.TurnID, "status": "interrupted", "items": []any{}},
				},
			}); err != nil {
				return err
			}
		case "review/start":
			var params struct {
				ThreadID, Delivery string
				Target             struct{ Type string }
			}
			if json.Unmarshal(message.Params, &params) != nil || params.ThreadID != localCodexFixtureThread ||
				params.Delivery != "inline" || params.Target.Type != "uncommittedChanges" {
				return errors.New("invalid review request")
			}
			result = map[string]any{
				"reviewThreadId": localCodexFixtureThread,
				"turn": map[string]any{
					"id": "review-turn", "status": "inProgress",
					"items": []any{map[string]any{
						"id": "review-entered", "type": "enteredReviewMode", "review": "current changes",
					}},
				},
			}
		case "thread/unsubscribe":
			var params struct{ ThreadID string }
			if json.Unmarshal(message.Params, &params) != nil || params.ThreadID != localCodexFixtureThread {
				return errors.New("invalid unsubscribe request")
			}
			result = map[string]string{"status": "unsubscribed"}
		case "thread/start", "thread/resume":
			var params struct {
				Cwd, Model, Sandbox, Permissions string
				RuntimeWorkspaceRoots            []string
				ApprovalPolicy                   json.RawMessage
				Config                           map[string]json.RawMessage
			}
			if json.Unmarshal(message.Params, &params) != nil || params.Sandbox != "" ||
				params.Permissions != localCodexPermissionID || len(params.RuntimeWorkspaceRoots) != 1 ||
				params.RuntimeWorkspaceRoots[0] != params.Cwd {
				return errors.New("unexpected thread permission request")
			}
			if len(params.ApprovalPolicy) == 0 && message.Method != "thread/resume" ||
				len(params.ApprovalPolicy) != 0 && (json.Unmarshal(params.ApprovalPolicy, &openedPolicy) != nil ||
					!validLocalCodexApprovalPolicy(openedPolicy)) {
				return errors.New("unexpected thread approval policy override")
			}
			if openedPolicy == "never" {
				for _, feature := range []string{"browser_use", "browser_use_external", "computer_use", "in_app_browser", "request_permissions_tool"} {
					if string(params.Config["features."+feature]) != "false" {
						return errors.New("unrestricted tool on remote thread")
					}
				}
			}
			var projects map[string]struct {
				TrustLevel string `json:"trust_level"`
			}
			if json.Unmarshal(params.Config["projects"], &projects) != nil {
				return errors.New("missing projects configuration")
			}
			for dir := params.Cwd; ; dir = filepath.Dir(dir) {
				if projects[dir].TrustLevel != "untrusted" {
					return errors.New("project configuration must remain untrusted")
				}
				if dir == filepath.Dir(dir) {
					break
				}
			}
			id, roots := localCodexPermissionID, params.RuntimeWorkspaceRoots
			policy, reviewer, sandbox := any("on-request"), "user", "workspaceWrite"
			threadCwd = params.Cwd
			if len(params.ApprovalPolicy) != 0 {
				policy = openedPolicy
			} else {
				openedPolicy = ""
			}
			var network bool
			var additionalWritableRoots []string
			switch params.Model {
			case "fixture-other-profile":
				id = ":workspace"
			case "fixture-extra-root":
				roots = append(roots, home)
			case "fixture-never-policy":
				policy = "never"
			case "fixture-unknown-policy":
				policy = "untrusted"
			case "fixture-granular-policy":
				policy = map[string]any{"granular": map[string]bool{"rules": false, "sandbox_approval": false, "mcp_elicitations": false}}
			case "fixture-missing-policy":
				policy = nil
			case "fixture-other-reviewer":
				reviewer = "guardian_subagent"
			case "fixture-other-sandbox":
				sandbox = "dangerFullAccess"
			case "fixture-network-access":
				network = true
			case "fixture-extra-writable-root":
				additionalWritableRoots = []string{home}
			}
			result = map[string]any{
				"thread": map[string]any{
					"id": localCodexFixtureThread, "cwd": params.Cwd, "modelProvider": localCodexProviderID,
					"status": map[string]string{"type": "idle"},
				},
				"cwd": params.Cwd, "approvalPolicy": policy, "approvalsReviewer": reviewer, "modelProvider": localCodexProviderID,
				"runtimeWorkspaceRoots": roots, "activePermissionProfile": map[string]string{"id": id},
				"sandbox": map[string]any{"type": sandbox, "networkAccess": network, "writableRoots": additionalWritableRoots},
			}
		case "thread/turns/list":
			var p struct {
				ThreadID, Cursor, ItemsView, SortDirection string
				Limit                                      int
			}
			if json.Unmarshal(message.Params, &p) != nil || p.ThreadID != localCodexFixtureThread || p.ItemsView != "full" || p.SortDirection != "desc" || p.Limit != localCodexTurnPageSize {
				return errors.New("unexpected history request")
			}
			if nextHistoryError != nil {
				if err := output.Encode(map[string]any{"id": message.ID, "error": nextHistoryError}); err != nil {
					return err
				}
				nextHistoryError = nil
				continue
			}
			turn, next := "newest", "turn-cursor"
			if p.Cursor == next {
				turn, next = "older", ""
			}
			items := []any{
				map[string]string{"id": "item-one", "type": "agentMessage", "text": "Report written."},
				map[string]string{"id": "item-two", "type": "reasoning", "text": "Private reasoning"},
			}
			if historyClientID != "" &&
				(historyClientID != "60000000-0000-4000-8000-000000000032" || p.Cursor == "turn-cursor") {
				items = append([]any{map[string]any{
					"id": "history-user", "type": "userMessage", "clientId": historyClientID,
					"content": []map[string]string{{"type": "text", "text": "Recovered request"}},
				}}, items...)
			}
			result = map[string]any{
				"data":       []any{map[string]any{"id": turn, "status": "completed", "items": items}},
				"nextCursor": next,
			}
		case "fixture/history-error":
			nextHistoryError = message.Params
		case "fixture/correlate":
			if len(first.ID) == 0 {
				first = message
				continue
			}
			if err := output.Encode(map[string]any{"id": message.ID, "result": message.Params}); err != nil {
				return err
			}
			message, result = first, first.Params
		case "fixture/approvals":
			for _, frame := range []string{
				`{"id":"network","method":"item/commandExecution/requestApproval","params":{"threadId":"` + localCodexFixtureThread + `","turnId":"turn","itemId":"network","networkApprovalContext":{}}}`,
				`{"id":"expansion","method":"item/commandExecution/requestApproval","params":{"threadId":"` + localCodexFixtureThread + `","turnId":"turn","itemId":"expanded-command","kind":"command","command":"printf 'fixture'","cwd":` + string(mustLocalCodexTestJSON(home)) + `,"additionalPermissions":{"network":{"enabled":true}}}}`,
				`{"id":12,"method":"item/commandExecution/requestApproval","params":{"threadId":"` + localCodexFixtureThread + `","turnId":"turn","itemId":"command","kind":"command","command":"cat report.md","cwd":` + string(mustLocalCodexTestJSON(home)) + `,"reason":"Read the generated report","commandActions":[{"type":"read","command":"cat report.md","name":"report.md","path":"report.md"}]}}`,
				`{"method":"item/started","params":{"threadId":"` + localCodexFixtureThread + `","turnId":"turn","item":{"type":"fileChange","id":"file","status":"inProgress","changes":[{"path":"report.md","kind":{"type":"update","move_path":null},"diff":"@@ -1 +1 @@\n-old\n+new\n"}]}}}`,
				`{"id":"file","method":"item/fileChange/requestApproval","params":{"threadId":"` + localCodexFixtureThread + `","turnId":"turn","itemId":"file"}}`,
			} {
				if err := output.Encode(json.RawMessage(frame)); err != nil {
					return err
				}
			}
		case "fixture/questions":
			for _, frame := range []string{
				`{"id":"blocking-questions","method":"item/tool/requestUserInput","params":{"threadId":"` + localCodexFixtureThread + `","turnId":"turn","itemId":"questions","isBlocking":true,"questions":[{"id":"approach","header":"Approach","question":"Which approach should Codex use?","options":[{"label":"Safe","description":"Prefer the conservative change."},{"label":"Fast","description":"Prefer the smaller change."}],"isOther":true,"isSecret":false},{"id":"token","header":"Secret","question":"Enter the temporary token.","options":null,"isOther":false,"isSecret":true}]}}`,
				`{"id":"nonblocking-question","method":"item/tool/requestUserInput","params":{"threadId":"` + localCodexFixtureThread + `","turnId":"turn","itemId":"optional-question","isBlocking":false,"questions":[{"id":"note","header":"Optional context","question":"Add any extra context.","options":null,"isOther":false,"isSecret":false}]}}`,
			} {
				if err := output.Encode(json.RawMessage(frame)); err != nil {
					return err
				}
			}
		case "fixture/duplicate-question":
			frame := `{"id":"duplicate-question","method":"item/tool/requestUserInput","params":{"threadId":"` +
				localCodexFixtureThread + `","turnId":"turn","itemId":"duplicate","isBlocking":true,"questions":[` +
				`{"id":"choice","header":"Choice","question":"Choose once.","options":[{"label":"One","description":""}],"isOther":false,"isSecret":false}]}}`
			if err := output.Encode(json.RawMessage(frame)); err != nil {
				return err
			}
			if err := output.Encode(json.RawMessage(frame)); err != nil {
				return err
			}
		case "fixture/plan":
			if err := output.Encode(json.RawMessage(`{"method":"turn/plan/updated","params":{"threadId":"` +
				localCodexFixtureThread + `","turnId":"turn","explanation":"Fixture plan","plan":[` +
				`{"step":"Inspect files","status":"completed"},{"step":"Write report","status":"inProgress"}]}}`)); err != nil {
				return err
			}
		case "fixture/harness-events":
			for _, frame := range []string{
				`{"method":"item/fileChange/patchUpdated","params":{"threadId":"` + localCodexFixtureThread + `","turnId":"turn","itemId":"file","changes":[{"path":"report.md","kind":{"type":"update","move_path":null},"diff":"@@ -1 +1 @@\n-old\n+new\n"}]}}`,
				`{"method":"turn/diff/updated","params":{"threadId":"` + localCodexFixtureThread + `","turnId":"turn","diff":"diff --git a/report.md b/report.md\n@@ -1 +1 @@\n-old\n+new\n"}}`,
				`{"method":"item/commandExecution/outputDelta","params":{"threadId":"` + localCodexFixtureThread + `","turnId":"turn","itemId":"command","delta":"still running\n"}}`,
				`{"method":"thread/tokenUsage/updated","params":{"threadId":"` + localCodexFixtureThread + `","turnId":"turn","tokenUsage":{"last":{"inputTokens":100,"cachedInputTokens":0,"outputTokens":20,"reasoningOutputTokens":0,"totalTokens":120},"total":{"inputTokens":100,"cachedInputTokens":0,"outputTokens":20,"reasoningOutputTokens":0,"totalTokens":120},"modelContextWindow":1000}}}`,
			} {
				if err := output.Encode(json.RawMessage(frame)); err != nil {
					return err
				}
			}
		case "fixture/history-client-id":
			if json.Unmarshal(message.Params, &historyClientID) != nil ||
				(historyClientID != "" && !validUUID(historyClientID)) {
				return errors.New("invalid history client id")
			}
		case "fixture/observe-submission":
			var clientID string
			if json.Unmarshal(message.Params, &clientID) != nil || !validUUID(clientID) {
				return errors.New("invalid observed client id")
			}
			if err := output.Encode(map[string]any{
				"method": "item/completed",
				"params": map[string]any{
					"threadId": localCodexFixtureThread, "turnId": "turn",
					"item": map[string]any{
						"id": "observed-user", "type": "userMessage", "clientId": clientID,
						"content": []map[string]string{{"type": "text", "text": "Observed request"}},
					},
				},
			}); err != nil {
				return err
			}
		case "":
			var questionResponse struct {
				Answers map[string]struct {
					Answers []string `json:"answers"`
				} `json:"answers"`
			}
			if json.Unmarshal(message.Result, &questionResponse) == nil && questionResponse.Answers != nil {
				projected := make(map[string][]string, len(questionResponse.Answers))
				for id, answer := range questionResponse.Answers {
					projected[id] = answer.Answers
				}
				questionAnswers[string(message.ID)] = projected
				if err := output.Encode(map[string]any{"method": "serverRequest/resolved", "params": map[string]any{
					"threadId": localCodexFixtureThread, "requestId": message.ID,
				}}); err != nil {
					return err
				}
				continue
			}
			var decision struct{ Decision string }
			if err := json.Unmarshal(message.Result, &decision); err != nil {
				return err
			}
			wireID := string(message.ID)
			if _, duplicate := decisions[wireID]; duplicate {
				return errors.New("approval answered twice")
			}
			decisions[wireID] = decision.Decision
			if err := output.Encode(map[string]any{"method": "serverRequest/resolved", "params": map[string]any{
				"threadId": localCodexFixtureThread, "requestId": message.ID,
			}}); err != nil {
				return err
			}
			continue
		case "fixture/decisions":
			result = decisions
		case "fixture/question-answers":
			result = questionAnswers
		case "fixture/state":
			result = map[string]any{
				"search": lastSearch, "renamed": renamed, "deleted": deleted, "steered": steered,
				"startedClientId": startedClientID, "steeredClientId": steeredClientID,
				"startedImages": startedImages, "steeredImages": steeredImages,
				"startedPolicy": startedPolicy, "openedPolicy": openedPolicy, "interruptedTurnId": interruptedTurnID,
			}
		case "fixture/exit":
			return nil
		default:
			return errors.New("unexpected fixture method")
		}
		if err := output.Encode(map[string]any{"id": message.ID, "result": result}); err != nil {
			return err
		}
	}
	return input.Err()
}

func localCodexFixtureInput(input []struct{ Type, Text, Path string }) (string, int, bool) {
	var text string
	var images int
	if len(input) == 0 {
		return "", 0, false
	}
	for _, item := range input {
		switch item.Type {
		case "text":
			if text != "" || strings.TrimSpace(item.Text) == "" || item.Path != "" {
				return "", 0, false
			}
			text = item.Text
		case "localImage":
			if item.Text != "" || !filepath.IsAbs(item.Path) {
				return "", 0, false
			}
			images++
		default:
			return "", 0, false
		}
	}
	return text, images, text != "" || images > 0
}

func mustLocalCodexTestJSON(path string) json.RawMessage {
	data, _ := json.Marshal(path)
	return data
}

func startLocalCodexFixture(t *testing.T, publish func(LocalCodexEvent)) (*localCodexClient, context.Context) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	t.Cleanup(cancel)
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	client, err := startLocalCodex(ctx, localCodexExecutable{path: binary, searchPath: os.Getenv("PATH")},
		filepath.Join(root, "account"), root, "http://127.0.0.1:1/v1", localCodexFixtureToken, publish)
	if err != nil {
		t.Fatalf("start fixture: %v", err)
	}
	t.Cleanup(client.Close)
	return client, ctx
}

func TestLocalCodexRequiresNativeSandboxProbeSuccess(t *testing.T) {
	client, ctx := startLocalCodexFixture(t, nil)
	probeDir := t.TempDir()
	if err := client.probeWindowsSandbox(ctx, probeDir); err != nil {
		t.Fatalf("successful native sandbox probe = %v", err)
	}
	for _, reply := range []map[string]any{
		{"exitCode": 1, "stdout": "LINKSENSE_SANDBOX_READY"},
		{"exitCode": 0, "stdout": "unexpected response"},
		{"stdout": "LINKSENSE_SANDBOX_READY"},
	} {
		if err := client.call(ctx, "fixture/sandbox-probe-result", reply, nil); err != nil {
			t.Fatal(err)
		}
		if err := client.probeWindowsSandbox(ctx, probeDir); !errors.Is(err, errLocalCodexSandboxUnavailable) {
			t.Fatalf("native sandbox probe result %v did not block execution: %v", reply, err)
		}
	}
	if err := client.call(ctx, "fixture/sandbox-probe-result", map[string]any{
		"exitCode": 0, "stdout": "LINKSENSE_SANDBOX_READY",
	}, nil); err != nil {
		t.Fatal(err)
	}
	for _, status := range []string{"notConfigured", "updateRequired", "unexpected"} {
		if err := client.call(ctx, "fixture/sandbox-readiness", status, nil); err != nil {
			t.Fatal(err)
		}
		if err := client.probeWindowsSandbox(ctx, probeDir); !errors.Is(err, errLocalCodexSandboxUnavailable) {
			t.Fatalf("sandbox readiness %q did not block execution: %v", status, err)
		}
	}
}

func TestLocalCodexFindsCompatibleNpmInstallFromFinderPath(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows npm shim coverage is in local_codex_windows_test.go")
	}
	userHome := t.TempDir()
	fnmBin := filepath.Join(userHome, "Library", "Application Support", "fnm", "aliases", "default", "bin")
	outdatedBin := filepath.Join(userHome, "existing-bin")
	for _, bin := range []string{fnmBin, outdatedBin} {
		if err := os.MkdirAll(bin, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	outdated := filepath.Join(outdatedBin, "codex")
	installed := filepath.Join(fnmBin, "codex")
	for path, script := range map[string]string{
		outdated:                      "#!/bin/sh\nprintf 'codex-cli 0.171.99\\n'\n",
		installed:                     "#!/usr/bin/env node\n",
		filepath.Join(fnmBin, "node"): "#!/bin/sh\n[ \"$2\" = \"--version\" ] && printf 'codex-cli " + localCodexMinimumVersion + "\\n'\n",
	} {
		if err := os.WriteFile(path, []byte(script), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	search := localCodexSearchDirs(".:"+outdatedBin+":/usr/bin:/bin", userHome, "")
	exe, status := findLocalCodex(t.Context(), "", search)
	canonicalInstalled, err := canonicalLocalCodexExecutable(installed)
	if err != nil {
		t.Fatal(err)
	}
	if status.State != LocalCodexReady || status.Version != localCodexMinimumVersion ||
		status.Path != canonicalInstalled || exe.path != canonicalInstalled {
		t.Fatalf("compatible install was not discovered: %+v", status)
	}
	_, status = findLocalCodex(t.Context(), outdated, search)
	if status.State != LocalCodexOutdated || status.Version != "0.171.99" {
		t.Fatalf("explicit outdated installation: %+v", status)
	}
	_, status = findLocalCodex(t.Context(), filepath.Join(userHome, "missing"), search)
	if status.State != LocalCodexMissing {
		t.Fatalf("missing installation: %+v", status)
	}
	if _, compatible := parseLocalCodexVersion("codex-cli " + localCodexMinimumVersion + "-rc.1"); compatible {
		t.Error("prereleases must not be treated as stable")
	}
	if _, compatible := parseLocalCodexVersion("codex-cli 0.175.0"); !compatible {
		t.Error("the verified current Codex release was rejected")
	}
	if _, compatible := parseLocalCodexVersion("codex-cli 0.176.0"); compatible {
		t.Error("an unverified newer Codex release was accepted outside the compatibility matrix")
	}
}

func TestLocalCodexCheckRecoversFromMissingSavedExecutable(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("installed CLI discovery is macOS-only")
	}
	dir := t.TempDir()
	replacement := filepath.Join(dir, "codex")
	outdated := filepath.Join(dir, "outdated-codex")
	const oldVersion = "0.171.99"
	for path, version := range map[string]string{replacement: localCodexMinimumVersion, outdated: oldVersion} {
		if err := os.WriteFile(path, []byte("#!/bin/sh\nprintf 'codex-cli "+version+"\\n'\n"), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	nonExecutable := filepath.Join(dir, "non-executable-codex")
	if err := os.WriteFile(nonExecutable, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	removed := filepath.Join(dir, "old-codex")
	if err := os.Symlink(filepath.Join(dir, "removed-install"), removed); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name, selected, saved string
		dirs                  []string
		state                 LocalCodexState
		path, version         string
	}{
		{"automatic check finds the replacement", "", removed, []string{dir}, LocalCodexReady, replacement, localCodexMinimumVersion},
		{"automatic check still reports missing without a replacement", "", removed, []string{}, LocalCodexMissing, "", ""},
		{"fresh selection checks only the chosen path", removed, replacement, []string{dir}, LocalCodexMissing, "", ""},
		{"automatic check honors a working saved path", "", replacement, []string{}, LocalCodexReady, replacement, localCodexMinimumVersion},
		{"automatic check reports an outdated saved CLI despite a compatible install", "", outdated, []string{dir}, LocalCodexOutdated, outdated, oldVersion},
		{"automatic check reports a non-executable saved CLI despite a compatible install", "", nonExecutable, []string{dir}, LocalCodexUnavailable, nonExecutable, ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			executable, status := discoverLocalCodexForCheck(t.Context(), tt.selected, tt.saved, tt.dirs)
			want := LocalCodexStatus{State: tt.state, Path: tt.path, Version: tt.version, MinimumVersion: localCodexMinimumVersion}
			var wantExecutable string
			if tt.state == LocalCodexReady || tt.state == LocalCodexOutdated {
				canonical, err := canonicalLocalCodexExecutable(tt.path)
				if err != nil {
					t.Fatal(err)
				}
				want.Path = canonical
				if tt.state == LocalCodexReady {
					wantExecutable = canonical
				}
			}
			if status != want || executable.path != wantExecutable {
				t.Fatalf("discovery returned executable %q and status %+v, want executable %q and status %+v", executable.path, status, wantExecutable, want)
			}
		})
	}
}

func TestLocalCodexCorrelatesOutOfOrderResponsesAndUnblocksOnExit(t *testing.T) {
	client, ctx := startLocalCodexFixture(t, nil)
	results := make(chan error, 2)
	for _, want := range []string{"first", "second"} {
		go func() {
			var got string
			err := client.call(ctx, "fixture/correlate", want, &got)
			if err == nil && got != want {
				err = errors.New("response was assigned to the wrong caller")
			}
			results <- err
		}()
	}
	for range 2 {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
	if err := client.call(ctx, "fixture/exit", nil, nil); !errors.Is(err, errLocalCodexUnavailable) {
		t.Fatalf("pending call on process exit: %v", err)
	}
	select {
	case <-client.Done():
	case <-ctx.Done():
		t.Fatal("dead process was not reported")
	}
}

func TestLocalCodexPagesNativeHistoryAndOnlyProjectsDisplayItems(t *testing.T) {
	client, ctx := startLocalCodexFixture(t, nil)
	page, err := client.History(ctx, localCodexFixtureThread, "")
	if err != nil || page.NextCursor != "turn-cursor" || len(page.Turns) != 1 || page.Turns[0].ID != "newest" {
		t.Fatalf("first history page: %+v, %v", page, err)
	}
	if items := page.Turns[0].Items; len(items) != 1 || items[0].Kind != "assistant" || items[0].Text != "Report written." {
		t.Fatalf("visible history: %+v", items)
	}
	page, err = client.History(ctx, localCodexFixtureThread, page.NextCursor)
	if err != nil || page.NextCursor != "" || len(page.Turns) != 1 || page.Turns[0].ID != "older" {
		t.Fatalf("second history page: %+v, %v", page, err)
	}
	if _, err := client.History(ctx, localCodexFixtureThread, "invalid\ncursor"); !errors.Is(err, errLocalCodexRequest) {
		t.Fatalf("invalid cursor error: %v", err)
	}
}

func TestLocalCodexFirstHistoryPageBeforeFirstUserMessage(t *testing.T) {
	client, ctx := startLocalCodexFixture(t, nil)
	const suffix = " is not materialized yet; thread/turns/list is unavailable before first user message"
	const nativeMessage = "thread " + localCodexFixtureThread + suffix
	for _, tt := range []struct {
		name, message, cursor string
		code                  int
		empty                 bool
	}{
		{name: "before first user message", message: nativeMessage, code: -32600, empty: true},
		{name: "cursor specified", message: nativeMessage, code: -32600, cursor: "turn-cursor"},
		{name: "different thread ID", message: "thread 22222222-2222-7222-8222-222222222222" + suffix, code: -32600},
		{name: "thread missing", message: "thread not loaded: " + localCodexFixtureThread, code: -32600},
		{name: "different code", message: nativeMessage, code: -32603},
	} {
		t.Run(tt.name, func(t *testing.T) {
			err := client.call(ctx, "fixture/history-error", map[string]any{"code": tt.code, "message": tt.message}, nil)
			if err != nil {
				t.Fatal(err)
			}
			page, err := client.History(ctx, localCodexFixtureThread, tt.cursor)
			if tt.empty {
				if err != nil || page.Turns == nil || len(page.Turns) != 0 || page.NextCursor != "" {
					t.Fatalf("initial empty history page: %+v, %v", page, err)
				}
			} else if err != errLocalCodexRequest {
				t.Fatalf("expected sanitized request failure, got %+v, %v", page, err)
			}
		})
	}
}

func TestLocalCodexThreadRequiresSelectedPermissionProfileAndOnlyWorkspaceRoot(t *testing.T) {
	client, ctx := startLocalCodexFixture(t, nil)
	workspace := t.TempDir()
	thread, err := client.Create(ctx, workspace, "fixture-model")
	if err != nil || thread.ID != localCodexFixtureThread {
		t.Fatalf("create with pinned permissions: %+v, %v", thread, err)
	}
	if _, err = client.Create(ctx, workspace, "fixture-other-profile"); !errors.Is(err, errLocalCodexRequest) {
		t.Fatalf("create accepted an unexpected profile: %v", err)
	}
	for _, model := range []string{
		"fixture-extra-root", "fixture-other-reviewer", "fixture-other-sandbox",
		"fixture-network-access", "fixture-extra-writable-root",
	} {
		if _, err := client.Resume(ctx, thread.ID, workspace, model); !errors.Is(err, errLocalCodexRequest) {
			t.Errorf("resume accepted %s: %v", model, err)
		}
	}
}

func TestLocalCodexThreadCreateUsesDefaultAndResumeAcceptsKnownApprovalPolicies(t *testing.T) {
	client, ctx := startLocalCodexFixture(t, nil)
	workspace := t.TempDir()
	if _, err := client.Create(ctx, workspace, "fixture-never-policy"); !errors.Is(err, errLocalCodexRequest) {
		t.Errorf("create accepted a non-default approval policy: %v", err)
	}
	for _, model := range []string{"fixture-model", "fixture-never-policy"} {
		if _, err := client.Resume(ctx, localCodexFixtureThread, workspace, model); err != nil {
			t.Errorf("resume rejected known approval policy from %s: %v", model, err)
		}
	}
	for _, model := range []string{"fixture-unknown-policy", "fixture-granular-policy", "fixture-missing-policy"} {
		if _, err := client.Resume(ctx, localCodexFixtureThread, workspace, model); !errors.Is(err, errLocalCodexRequest) {
			t.Errorf("resume accepted an unexpected approval policy from %s: %v", model, err)
		}
	}
}

func TestLocalCodexRejectsUnsupportedTurnApprovalPolicies(t *testing.T) {
	const clientID = "60000000-0000-4000-8000-000000000039"
	client, ctx := startLocalCodexFixture(t, nil)
	var desktop Desktop
	for _, policy := range []string{"", "NEVER", "never ", "untrusted", "danger-full-access", `{"granular":{}}`} {
		if _, err := desktop.StartLocalCodexTask(ctx, "workspace", "fixture-model", "", "Prompt", clientID, nil, policy); !errors.Is(err, errLocalCodexRequest) {
			t.Errorf("start task accepted approval policy %q: %v", policy, err)
		}
		if _, err := desktop.ContinueLocalCodexTask(ctx, localCodexFixtureThread, "fixture-model", "", "Prompt", clientID, nil, policy); !errors.Is(err, errLocalCodexRequest) {
			t.Errorf("continue task accepted approval policy %q: %v", policy, err)
		}
		if _, uncertain, err := client.StartTurnWithClientID(ctx, localCodexFixtureThread, "fixture-model", "", "Prompt", clientID, policy); uncertain || !errors.Is(err, errLocalCodexRequest) {
			t.Errorf("turn with approval policy %q: uncertain=%t, error=%v", policy, uncertain, err)
		}
	}
	var state struct{ StartedClientID string }
	if err := client.call(ctx, "fixture/state", nil, &state); err != nil || state.StartedClientID != "" {
		t.Fatalf("invalid approval policy reached the fixture: %+v, %v", state, err)
	}
}

func TestRecoveredActiveThreadCanResumeAndStartNewTurn(t *testing.T) {
	client, ctx := startLocalCodexFixture(t, nil)
	if err := client.call(ctx, "fixture/thread-status", "active", nil); err != nil {
		t.Fatal(err)
	}
	thread, err := client.Read(ctx, localCodexFixtureThread)
	if err != nil || thread.Status != "idle" {
		t.Fatalf("recovered thread = %+v, %v", thread, err)
	}
	if _, err := client.Resume(ctx, thread.ID, thread.Cwd, "fixture-model"); err != nil {
		t.Fatalf("resume recovered thread: %v", err)
	}
	turn, err := client.StartTurn(ctx, thread.ID, "fixture-model", "", "Continue recovered task.")
	if err != nil || turn.Status != "inProgress" {
		t.Fatalf("continue recovered thread = %+v, %v", turn, err)
	}
	active, err := client.Read(ctx, localCodexFixtureThread)
	if err != nil || active.Status != "active" {
		t.Fatalf("current runtime active thread = %+v, %v", active, err)
	}
}

func TestLocalCodexApprovalIsScopedAndSingleUse(t *testing.T) {
	events := make(chan LocalCodexEvent, 16)
	client, ctx := startLocalCodexFixture(t, func(event LocalCodexEvent) { events <- event })
	if err := client.call(ctx, "fixture/approvals", nil, nil); err != nil {
		t.Fatal(err)
	}
	otherThread := "22222222-2222-7222-8222-222222222222"
	pending := client.PendingApprovals(localCodexFixtureThread)
	if len(pending) != 2 || len(client.PendingApprovals(otherThread)) != 0 {
		t.Fatalf("unexpected approval scope: %+v", pending)
	}
	for _, approval := range pending {
		if approval.Kind == "fileChange" {
			if strings.Join(approval.Paths, ",") != "report.md" || len(approval.Changes) != 1 ||
				approval.Changes[0].Kind != "update" || !strings.Contains(approval.Changes[0].Diff, "+new") {
				t.Errorf("file confirmation lacks the patch: %+v", approval)
			}
		}
		if approval.Kind == "command" {
			if approval.Reason != "Read the generated report" || len(approval.CommandActions) != 1 ||
				approval.CommandActions[0] != (LocalCodexCommandAction{Type: "read", Name: "report.md", Path: "report.md"}) {
				t.Errorf("command confirmation lacks the summary: %+v", approval)
			}
		}
		if err := client.Approve(ctx, otherThread, approval.ID, true); !errors.Is(err, errLocalCodexRequest) {
			t.Fatalf("other thread approved an action: %v", err)
		}
		if err := client.Approve(ctx, localCodexFixtureThread, approval.ID, approval.Kind == "command"); err != nil {
			t.Fatal(err)
		}
		if err := client.Approve(ctx, localCodexFixtureThread, approval.ID, true); !errors.Is(err, errLocalCodexRequest) {
			t.Fatalf("approval was reusable: %v", err)
		}
	}
	var decisions map[string]string
	if err := client.call(ctx, "fixture/decisions", nil, &decisions); err != nil {
		t.Fatal(err)
	}
	if len(decisions) != 4 || decisions[`"network"`] != "decline" || decisions[`"expansion"`] != "decline" ||
		decisions["12"] != "accept" || decisions[`"file"`] != "decline" {
		t.Fatalf("native decisions: %+v", decisions)
	}
	if len(client.PendingApprovals(localCodexFixtureThread)) != 0 {
		t.Fatal("resolved approval is still pending")
	}
	requested, resolved := 0, 0
	for len(events) > 0 {
		event := <-events
		switch event.Kind {
		case "approvalRequested":
			requested++
		case "approvalResolved":
			resolved++
		}
	}
	if requested != 2 || resolved != requested {
		t.Fatalf("approval events: %d requested, %d resolved", requested, resolved)
	}
}

func TestLocalCodexQuestionRequestsAreScopedValidatedAndSingleUse(t *testing.T) {
	events := make(chan LocalCodexEvent, 16)
	client, ctx := startLocalCodexFixture(t, func(event LocalCodexEvent) { events <- event })
	if err := client.call(ctx, "fixture/questions", nil, nil); err != nil {
		t.Fatal(err)
	}
	pending := client.PendingQuestions(localCodexFixtureThread)
	if len(pending) != 2 || len(client.PendingQuestions("22222222-2222-7222-8222-222222222222")) != 0 {
		t.Fatalf("unexpected question scope: %+v", pending)
	}
	var blocking, optional LocalCodexQuestionRequest
	for _, request := range pending {
		if request.IsBlocking {
			blocking = request
		} else {
			optional = request
		}
	}
	if blocking.ID == "" || blocking.ItemID != "questions" || len(blocking.Questions) != 2 ||
		len(blocking.Questions[0].Options) != 2 || !blocking.Questions[0].IsOther ||
		!blocking.Questions[1].IsSecret || optional.ID == "" || optional.ItemID != "optional-question" {
		t.Fatalf("question projection lost native fields: blocking=%+v optional=%+v", blocking, optional)
	}
	valid := []LocalCodexQuestionAnswer{
		{QuestionID: "approach", Value: "Fast"},
		{QuestionID: "token", Value: "temporary-secret", Custom: true},
	}
	if err := client.AnswerQuestions(ctx, "22222222-2222-7222-8222-222222222222", blocking.TurnID, blocking.ID, valid); !errors.Is(err, errLocalCodexRequest) {
		t.Fatalf("other thread answered the request: %v", err)
	}
	if err := client.AnswerQuestions(ctx, blocking.ThreadID, "other-turn", blocking.ID, valid); !errors.Is(err, errLocalCodexRequest) {
		t.Fatalf("other turn answered the request: %v", err)
	}
	if err := client.AnswerQuestions(ctx, blocking.ThreadID, blocking.TurnID, blocking.ID, valid[:1]); !errors.Is(err, errLocalCodexRequest) {
		t.Fatalf("incomplete answers were accepted: %v", err)
	}
	invalidChoice := append([]LocalCodexQuestionAnswer(nil), valid...)
	invalidChoice[0].Value = "Unknown"
	if err := client.AnswerQuestions(ctx, blocking.ThreadID, blocking.TurnID, blocking.ID, invalidChoice); !errors.Is(err, errLocalCodexRequest) {
		t.Fatalf("unknown option was accepted: %v", err)
	}
	if err := client.AnswerQuestions(ctx, blocking.ThreadID, blocking.TurnID, blocking.ID, valid); err != nil {
		t.Fatal(err)
	}
	if err := client.AnswerQuestions(ctx, blocking.ThreadID, blocking.TurnID, blocking.ID, valid); !errors.Is(err, errLocalCodexRequest) {
		t.Fatalf("question request was reusable: %v", err)
	}
	optionalAnswer := []LocalCodexQuestionAnswer{{QuestionID: "note", Value: "extra context", Custom: true}}
	if err := client.AnswerQuestions(ctx, optional.ThreadID, optional.TurnID, optional.ID, optionalAnswer); err != nil {
		t.Fatal(err)
	}
	if pending := client.PendingQuestions(localCodexFixtureThread); len(pending) != 0 {
		t.Fatalf("answered questions are still pending: %+v", pending)
	}
	var answers map[string]map[string][]string
	if err := client.call(ctx, "fixture/question-answers", nil, &answers); err != nil {
		t.Fatal(err)
	}
	if strings.Join(answers[`"blocking-questions"`]["approach"], "|") != "Fast" ||
		strings.Join(answers[`"blocking-questions"`]["token"], "|") != "user_note: temporary-secret" ||
		strings.Join(answers[`"nonblocking-question"`]["note"], "|") != "user_note: extra context" {
		t.Fatalf("unexpected native question answers: %+v", answers)
	}
	requested, resolved := 0, 0
	for len(events) > 0 {
		switch (<-events).Kind {
		case "questionRequested":
			requested++
		case "questionResolved":
			resolved++
		}
	}
	if requested != 2 || resolved != 2 {
		t.Fatalf("question events: %d requested, %d resolved", requested, resolved)
	}
}

func TestLocalCodexQuestionProjectionRejectsMalformedContent(t *testing.T) {
	for _, raw := range []string{
		`{"threadId":"` + localCodexFixtureThread + `","turnId":"turn","itemId":"item","isBlocking":true,"questions":[]}`,
		`{"threadId":"` + localCodexFixtureThread + `","turnId":"turn","itemId":"item","isBlocking":true,"questions":[{"id":"same","header":"One","question":"First?","options":[]},{"id":"same","header":"Two","question":"Second?","options":[]}]}`,
		`{"threadId":"` + localCodexFixtureThread + `","turnId":"turn","itemId":"item","isBlocking":true,"questions":[{"id":"choice","header":"Bad\nheader","question":"Choose?","options":[]}]}`,
		`{"threadId":"` + localCodexFixtureThread + `","turnId":"turn","itemId":"item","isBlocking":true,"questions":[{"id":"choice","header":"Choice","question":"Choose?","options":[{"label":"same","description":""},{"label":"same","description":""}]}]}`,
	} {
		var wire localCodexQuestionRequestWire
		if json.Unmarshal([]byte(raw), &wire) != nil {
			t.Fatalf("invalid test fixture: %s", raw)
		}
		if projected, ok := projectLocalCodexQuestionRequest(wire); ok {
			t.Fatalf("malformed request was projected: %+v", projected)
		}
	}
}

func TestLocalCodexDuplicateQuestionWireIDEndsTheTransport(t *testing.T) {
	client, ctx := startLocalCodexFixture(t, func(LocalCodexEvent) {})
	_ = client.call(ctx, "fixture/duplicate-question", nil, nil)
	select {
	case <-client.Done():
	case <-ctx.Done():
		t.Fatal("duplicate server request id did not stop the transport")
	}
}

func TestLocalCodexTurnCompletionClearsPendingQuestions(t *testing.T) {
	client := &localCodexClient{
		questions: map[string]localCodexPendingQuestion{
			"s:question": {
				view: LocalCodexQuestionRequest{
					ID:       "60000000-0000-4000-8000-000000000001",
					ThreadID: localCodexFixtureThread,
					TurnID:   "turn",
				},
			},
		},
		activeTurns:   map[string]localCodexTurnExecution{},
		approvals:     map[string]localCodexPendingApproval{},
		fileChanges:   map[localCodexItemKey]localCodexChangeSnapshot{},
		turnDiffs:     map[localCodexTurnKey]localCodexDiffSnapshot{},
		computerItems: map[localCodexItemKey]localCodexComputerItem{},
	}
	client.handleNotification("turn/completed", []byte(`{"threadId":"`+
		localCodexFixtureThread+`","turn":{"id":"turn","status":"completed","items":[]}}`))
	if pending := client.PendingQuestions(localCodexFixtureThread); len(pending) != 0 {
		t.Fatalf("completed turn left questions pending: %+v", pending)
	}
}

func TestLocalCodexProjectsNativePlanUpdatesWithoutPersistingThem(t *testing.T) {
	events := make(chan LocalCodexEvent, 1)
	client, ctx := startLocalCodexFixture(t, func(event LocalCodexEvent) { events <- event })
	if err := client.call(ctx, "fixture/plan", nil, nil); err != nil {
		t.Fatal(err)
	}
	select {
	case event := <-events:
		if event.Kind != "planUpdated" || event.ThreadID != localCodexFixtureThread ||
			event.TurnID != "turn" || event.Plan == nil || event.Plan.Explanation == nil ||
			*event.Plan.Explanation != "Fixture plan" || len(event.Plan.Steps) != 2 ||
			event.Plan.Steps[0] != (LocalCodexPlanStep{Step: "Inspect files", Status: "completed"}) ||
			event.Plan.Steps[1] != (LocalCodexPlanStep{Step: "Write report", Status: "inProgress"}) {
			t.Fatalf("projected plan = %+v", event)
		}
	case <-ctx.Done():
		t.Fatal("native plan notification was not projected")
	}
}

func TestLocalCodexProjectsBoundedDiffOutputAndTokenUsage(t *testing.T) {
	events := make(chan LocalCodexEvent, 4)
	client, ctx := startLocalCodexFixture(t, func(event LocalCodexEvent) { events <- event })
	if err := client.call(ctx, "fixture/harness-events", nil, nil); err != nil {
		t.Fatal(err)
	}
	got := make(map[string]LocalCodexEvent)
	for range 4 {
		select {
		case event := <-events:
			got[event.Kind] = event
		case <-ctx.Done():
			t.Fatal("native harness events were not projected")
		}
	}
	if event := got["fileChangeUpdated"]; event.ItemID != "file" || len(event.Changes) != 1 ||
		event.Changes[0].Path != "report.md" || event.Changes[0].Kind != "update" ||
		!strings.Contains(event.Changes[0].Diff, "+new") {
		t.Fatalf("file patch event = %+v", event)
	}
	if event := got["turnDiffUpdated"]; event.Diff == nil || !strings.Contains(*event.Diff, "diff --git") || event.Truncated {
		t.Fatalf("turn diff event = %+v", event)
	}
	if event := got["commandOutputDelta"]; event.ItemID != "command" || event.Delta != "still running\n" {
		t.Fatalf("command output event = %+v", event)
	}
	if event := got["tokenUsageUpdated"]; event.TokenUsage == nil ||
		*event.TokenUsage != (LocalCodexTokenUsage{UsedTokens: 120, ContextWindow: 1000}) {
		t.Fatalf("token usage event = %+v", event)
	}
}

func TestLocalCodexSendsEmptyAggregateDiffThroughCompletion(t *testing.T) {
	var events []LocalCodexEvent
	client := &localCodexClient{publish: func(event LocalCodexEvent) { events = append(events, event) }}
	client.handleNotification("turn/diff/updated", json.RawMessage(`{"threadId":"`+
		localCodexFixtureThread+`","turnId":"turn","diff":""}`))
	client.handleNotification("turn/completed", json.RawMessage(`{"threadId":"`+
		localCodexFixtureThread+`","turn":{"id":"turn","status":"completed","items":[]}}`))
	if len(events) != 2 || events[0].Kind != "turnDiffUpdated" ||
		events[1].Kind != "turnCompleted" || events[1].Turn == nil {
		t.Fatalf("missing update or completion: %+v", events)
	}
	for _, value := range []any{events[0], events[1].Turn} {
		wire, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		var result struct{ Diff *string }
		if err := json.Unmarshal(wire, &result); err != nil {
			t.Fatal(err)
		}
		if result.Diff == nil || *result.Diff != "" {
			t.Fatalf("expected a present empty aggregate diff: %s", wire)
		}
	}
}

func TestLocalCodexUsesNativeSearchRenameDeleteAndSteer(t *testing.T) {
	client, ctx := startLocalCodexFixture(t, nil)
	if _, err := client.List(ctx, "", " report "); err != nil {
		t.Fatal(err)
	}
	if err := client.Rename(ctx, localCodexFixtureThread, " Renamed fixture "); err != nil {
		t.Fatal(err)
	}
	if err := client.Steer(ctx, localCodexFixtureThread, "turn", "Focus on the failing test."); err != nil {
		t.Fatal(err)
	}
	if err := client.Delete(ctx, localCodexFixtureThread); err != nil {
		t.Fatal(err)
	}
	var state struct {
		Search, Renamed, Steered string
		Deleted                  bool
	}
	if err := client.call(ctx, "fixture/state", nil, &state); err != nil {
		t.Fatal(err)
	}
	if state.Search != "report" || state.Renamed != "Renamed fixture" ||
		state.Steered != "Focus on the failing test." || !state.Deleted {
		t.Fatalf("native thread operations = %+v", state)
	}
	client.mu.Lock()
	client.activeTurns[localCodexFixtureThread] = localCodexTurnExecution{turnID: "turn"}
	client.mu.Unlock()
	if err := client.Delete(ctx, localCodexFixtureThread); !errors.Is(err, errLocalCodexBusy) {
		t.Fatalf("active thread delete error = %v", err)
	}
	for _, invalid := range []string{"\n", strings.Repeat("x", localCodexMaxSearch+1)} {
		if _, err := client.List(ctx, "", invalid); !errors.Is(err, errLocalCodexRequest) {
			t.Fatalf("invalid search %q error = %v", invalid, err)
		}
	}
}

func TestLocalCodexProjectsStableClientMessageIDsForStartAndSteer(t *testing.T) {
	const startClientID = "60000000-0000-4000-8000-000000000011"
	const steerClientID = "60000000-0000-4000-8000-000000000012"
	events := make(chan LocalCodexEvent, 4)
	client, ctx := startLocalCodexFixture(t, func(event LocalCodexEvent) { events <- event })
	turn, uncertain, err := client.StartTurnWithClientID(
		ctx, localCodexFixtureThread, "fixture-model", "", "Correlated prompt", startClientID, localCodexApprovalOnRequest,
	)
	if err != nil || uncertain || turn.ID != "turn" {
		t.Fatalf("correlated start = %+v, uncertain=%t, err=%v", turn, uncertain, err)
	}
	select {
	case event := <-events:
		if event.Kind != "itemCompleted" || event.Item == nil || event.Item.Kind != "user" ||
			event.Item.ClientUserMessageID != startClientID || event.Item.Text != "Correlated prompt" {
			t.Fatalf("projected user message = %+v", event)
		}
	case <-ctx.Done():
		t.Fatal("correlated user message was not projected")
	}
	uncertain, err = client.SteerWithClientID(
		ctx, localCodexFixtureThread, "turn", "Correlated correction", steerClientID,
	)
	if err != nil || uncertain {
		t.Fatalf("correlated steer uncertain=%t, err=%v", uncertain, err)
	}
	var state struct {
		StartedClientID, SteeredClientID string
	}
	if err := client.call(ctx, "fixture/state", nil, &state); err != nil {
		t.Fatal(err)
	}
	if state.StartedClientID != startClientID || state.SteeredClientID != steerClientID {
		t.Fatalf("native client message ids = %+v", state)
	}
}

func TestLocalCodexProjectsNativeImageInputAndReviewLifecycle(t *testing.T) {
	const clientID = "60000000-0000-4000-8000-000000000013"
	imagePath := filepath.Join(t.TempDir(), "screenshot.png")
	events := make(chan LocalCodexEvent, 4)
	client, ctx := startLocalCodexFixture(t, func(event LocalCodexEvent) { events <- event })
	turn, uncertain, err := client.StartTurnWithClientID(
		ctx, localCodexFixtureThread, "fixture-model", "", "Inspect this.", clientID, localCodexApprovalOnRequest, imagePath,
	)
	if err != nil || uncertain || turn.ID != "turn" {
		t.Fatalf("image start = %+v, uncertain=%t, err=%v", turn, uncertain, err)
	}
	select {
	case event := <-events:
		if event.Kind != "itemCompleted" || event.Item == nil || event.Item.Kind != "user" ||
			event.Item.ClientUserMessageID != clientID || event.Item.Text != "Inspect this." ||
			event.Item.ImageCount != 1 {
			t.Fatalf("projected image message = %+v", event)
		}
	case <-ctx.Done():
		t.Fatal("image user message was not projected")
	}
	var state struct{ StartedImages int }
	if err := client.call(ctx, "fixture/state", nil, &state); err != nil || state.StartedImages != 1 {
		t.Fatalf("native image count = %+v, %v", state, err)
	}

	reviewClient, reviewCtx := startLocalCodexFixture(t, nil)
	review, err := reviewClient.Review(reviewCtx, localCodexFixtureThread)
	if err != nil || review.ID != "review-turn" || review.Status != "inProgress" ||
		len(review.Items) != 1 || review.Items[0].Kind != "review" ||
		review.Items[0].Status != "inProgress" || review.Items[0].Text != "current changes" {
		t.Fatalf("native review = %+v, %v", review, err)
	}
	completed, ok := projectLocalCodexItem(localCodexItemWire{
		ID: "review-exited", Type: "exitedReviewMode", Review: "Finding at app.go:10",
	})
	if !ok || completed.Kind != "review" || completed.Status != "completed" ||
		completed.Text != "Finding at app.go:10" {
		t.Fatalf("completed review item = %+v, %t", completed, ok)
	}
}

func TestLocalCodexReconcilesLostRepliesBeforeAllowingRetry(t *testing.T) {
	const clientID = "60000000-0000-4000-8000-000000000021"
	client, fixtureCtx := startLocalCodexFixture(t, func(LocalCodexEvent) {})
	ctx, cancel := context.WithTimeout(fixtureCtx, 25*time.Millisecond)
	defer cancel()
	_, uncertain, err := client.StartTurnWithClientID(
		ctx, localCodexFixtureThread, "fixture-no-reply", "", "Reply may be lost", clientID, localCodexApprovalOnRequest,
	)
	if err != nil || !uncertain {
		t.Fatalf("lost reply uncertain=%t, err=%v", uncertain, err)
	}
	resolution, err := client.ReconcileSubmission(fixtureCtx, localCodexFixtureThread, clientID)
	if err != nil || resolution.State != "pending" {
		t.Fatalf("pending reconciliation = %+v, %v", resolution, err)
	}
	if err := client.call(fixtureCtx, "fixture/observe-submission", clientID, nil); err != nil {
		t.Fatal(err)
	}
	resolution, err = client.ReconcileSubmission(fixtureCtx, localCodexFixtureThread, clientID)
	if err != nil || resolution.State != "accepted" || resolution.TurnID != "turn" {
		t.Fatalf("observed reconciliation = %+v, %v", resolution, err)
	}
	resolution, err = client.ReconcileSubmission(
		fixtureCtx, localCodexFixtureThread, "60000000-0000-4000-8000-000000000022",
	)
	if err != nil || resolution.State != "notFound" {
		t.Fatalf("safe retry reconciliation = %+v, %v", resolution, err)
	}
}

func TestLocalCodexReconcilesSubmissionHistoryAfterRuntimeRestart(t *testing.T) {
	const clientID = "60000000-0000-4000-8000-000000000031"
	client, ctx := startLocalCodexFixture(t, nil)
	if err := client.call(ctx, "fixture/history-client-id", clientID, nil); err != nil {
		t.Fatal(err)
	}
	resolution, err := client.ReconcileSubmission(ctx, localCodexFixtureThread, clientID)
	if err != nil || resolution.State != "accepted" || resolution.ClientUserMessageID != clientID ||
		resolution.TurnID != "newest" {
		t.Fatalf("restarted history reconciliation = %+v, %v", resolution, err)
	}
	page, err := client.History(ctx, localCodexFixtureThread, "")
	if err != nil || len(page.Turns) != 1 || len(page.Turns[0].Items) < 1 ||
		page.Turns[0].Items[0].ClientUserMessageID != clientID {
		t.Fatalf("history lost the client id: %+v, %v", page, err)
	}
}

func TestLocalCodexClassifiesSubmissionAsUncertainIfAppServerExitsBeforeReply(t *testing.T) {
	const clientID = "60000000-0000-4000-8000-000000000033"
	t.Run("turn start", func(t *testing.T) {
		client, ctx := startLocalCodexFixture(t, nil)
		_, uncertain, err := client.StartTurnWithClientID(
			ctx, localCodexFixtureThread, "fixture-close-before-reply", "", "Example request", clientID, localCodexApprovalOnRequest,
		)
		if err != nil || !uncertain {
			t.Fatalf("submission after pipe closure = uncertain %t, error %v", uncertain, err)
		}
	})
	t.Run("turn steer", func(t *testing.T) {
		client, ctx := startLocalCodexFixture(t, nil)
		uncertain, err := client.SteerWithClientID(
			ctx, localCodexFixtureThread, "turn", "Close before acknowledging", clientID,
		)
		if err != nil || !uncertain {
			t.Fatalf("steering after pipe closure = uncertain %t, error %v", uncertain, err)
		}
	})
}

func TestLocalCodexDoesNotAllowRetryWhenOlderHistoryContainsSubmission(t *testing.T) {
	const clientID = "60000000-0000-4000-8000-000000000032"
	client, ctx := startLocalCodexFixture(t, nil)
	if err := client.call(ctx, "fixture/history-client-id", clientID, nil); err != nil {
		t.Fatal(err)
	}
	resolved, err := client.ReconcileSubmission(ctx, localCodexFixtureThread, clientID)
	if err != nil || resolved.State != "accepted" || resolved.TurnID != "older" {
		t.Fatalf("submission in older history = %+v, %v", resolved, err)
	}
}

func TestLocalCodexReconcilesAbsentFirstTurnOnlyOnNativeMissingHistory(t *testing.T) {
	const clientID = "60000000-0000-4000-8000-000000000034"
	client, ctx := startLocalCodexFixture(t, nil)
	for _, test := range []struct {
		nativeMessage string
		missing       bool
	}{
		{"thread not loaded: " + localCodexFixtureThread, true},
		{"thread not loaded: 11111111-1111-7111-8111-111111111112", false},
		{"native history unavailable", false},
	} {
		if err := client.call(ctx, "fixture/history-error", map[string]any{
			"code": -32600, "message": test.nativeMessage,
		}, nil); err != nil {
			t.Fatal(err)
		}
		result, err := client.ReconcileSubmission(ctx, localCodexFixtureThread, clientID)
		if test.missing && (err != nil || result.State != "notFound") {
			t.Fatalf("native absence = %+v, %v", result, err)
		}
		if !test.missing && !errors.Is(err, errLocalCodexRequest) {
			t.Fatalf("unverified history = %+v, %v", result, err)
		}
	}
}

func TestLocalCodexBoundsFileDiffsAndCommandOutput(t *testing.T) {
	changes := []localCodexFileChangeWire{
		{Path: "full.txt", Diff: "full\n"},
		{Path: "partial.txt", Diff: strings.Repeat("changed\n", localCodexMaxDiffLines)},
		{Path: "clipped.txt", Diff: "clipped\n"},
		{Path: "empty.txt"},
	}
	for i := range changes {
		changes[i].Kind.Type = "add"
	}
	turn, ok := projectLocalCodexTurn(localCodexTurnWire{
		ID: "turn", Status: "completed",
		Items: []localCodexItemWire{{ID: "patch", Type: "fileChange", Status: "completed", Changes: changes}},
	})
	if !ok || len(turn.Items) != 1 || !turn.Items[0].Truncated {
		t.Fatalf("history did not report aggregate file-change truncation")
	}
	payload, err := json.Marshal(turn.Items[0].Changes)
	if err != nil {
		t.Fatal(err)
	}
	var projected []struct {
		Path, Diff string
		Truncated  *bool
	}
	if err := json.Unmarshal(payload, &projected); err != nil || len(projected) != len(changes) {
		t.Fatalf("invalid projected file changes: count=%d, err=%v", len(projected), err)
	}
	wantDiff := []string{"full\n", strings.Repeat("changed\n", localCodexMaxDiffLines-1), "", ""}
	for i, change := range projected {
		wantTruncated := i == 1 || i == 2
		if change.Path != changes[i].Path || change.Diff != wantDiff[i] ||
			(wantTruncated && (change.Truncated == nil || !*change.Truncated)) ||
			(!wantTruncated && change.Truncated != nil) {
			t.Errorf("file %q: projected diff length=%d, truncated=%v; want length=%d, truncated=%t",
				change.Path, len(change.Diff), change.Truncated != nil && *change.Truncated, len(wantDiff[i]), wantTruncated)
		}
	}
	output := strings.Repeat("a", localCodexMaxText) + "tail"
	item, ok := projectLocalCodexItem(localCodexItemWire{
		ID: "command", Type: "commandExecution", Command: "build", AggregatedOutput: output,
	})
	if !ok || !item.Truncated || len(item.Output) != localCodexMaxText || !strings.HasSuffix(item.Output, "tail") {
		t.Fatalf("bounded command item = %+v, %v", item, ok)
	}
}

func TestLocalCodexProjectsOnlyStableTurnErrorCodes(t *testing.T) {
	for _, tc := range []struct {
		raw  string
		want LocalCodexErrorCode
	}{
		{`"contextWindowExceeded"`, LocalCodexErrorContextWindow},
		{`"apiKeySpendLimitExceeded"`, LocalCodexErrorUsageLimit},
		{`"rateLimitExceeded"`, LocalCodexErrorRateLimit},
		{`"serverOverloaded"`, LocalCodexErrorServerOverloaded},
		{`"modelNotFound"`, LocalCodexErrorModelNotFound},
		{`"unauthorized"`, LocalCodexErrorUnauthorized},
		{`"sandboxError"`, LocalCodexErrorSandbox},
		{`{"responseStreamDisconnected":{"httpStatusCode":503}}`, LocalCodexErrorTransport},
		{`{"responseTooManyFailedAttempts":{"httpStatusCode":413}}`, LocalCodexErrorRequestTooLarge},
		{`{"httpConnectionFailed":{"httpStatusCode":413,"message":"private provider detail"}}`, LocalCodexErrorRequestTooLarge},
		{`{"responseStreamConnectionFailed":{"httpStatusCode":"413"}}`, LocalCodexErrorTransport},
		{`{"activeTurnNotSteerable":{"turnKind":"review"}}`, LocalCodexErrorActiveTurnNotSteerable},
		{`"other"`, ""},
		{`{"futureError":{"message":"private provider detail"}}`, ""},
		{`{"responseStreamDisconnected":{},"futureError":{}}`, ""},
	} {
		if got := projectLocalCodexError(json.RawMessage(tc.raw)); got != tc.want {
			t.Fatalf("projectLocalCodexError(%s) = %q, want %q", tc.raw, got, tc.want)
		}
	}

	var wire localCodexTurnWire
	if err := json.Unmarshal([]byte(`{
		"id":"turn","status":"failed","items":[],
		"error":{
			"message":"provider secret and /private/path",
			"additionalDetails":"raw response",
			"codexErrorInfo":"unauthorized"
		}
	}`), &wire); err != nil {
		t.Fatal(err)
	}
	turn, ok := projectLocalCodexTurn(wire)
	if !ok || turn.ErrorCode != LocalCodexErrorUnauthorized {
		t.Fatalf("projected turn = %+v, ok=%t", turn, ok)
	}
	payload, err := json.Marshal(turn)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(payload), "provider secret") ||
		strings.Contains(string(payload), "/private/path") ||
		strings.Contains(string(payload), "raw response") {
		t.Fatalf("turn projection leaked native error content: %s", payload)
	}
}
