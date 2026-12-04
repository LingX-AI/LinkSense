//go:build darwin || linux

package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

const (
	localCodexFixtureToken  = "linksense-stdio-test-fixture"
	localCodexFixtureThread = "11111111-1111-7111-8111-111111111111"
)

// Run the same test executable as a private stdio peer. Routine tests do not
// need a real Codex installation or account.
func init() {
	if len(os.Args) < 2 || os.Args[1] != "app-server" || os.Getenv(localCodexBearerEnv) != localCodexFixtureToken {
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
	for input.Scan() {
		var message localCodexRPCFrame
		if err := json.Unmarshal(input.Bytes(), &message); err != nil {
			return err
		}
		var result any = struct{}{}
		switch message.Method {
		case "initialize":
			var params struct {
				Capabilities struct{ ExperimentalAPI bool }
			}
			if json.Unmarshal(message.Params, &params) != nil || !params.Capabilities.ExperimentalAPI {
				return errors.New("expected the named permission profile capability")
			}
			result = map[string]string{"codexHome": home, "platformFamily": "unix"}
		case "initialized":
			continue
		case "thread/list":
			result = map[string]any{"data": []any{}}
		case "thread/start", "thread/resume":
			var params struct {
				Cwd, Model, Sandbox, Permissions string
				RuntimeWorkspaceRoots            []string
				Config                           struct {
					Projects map[string]struct {
						TrustLevel string `json:"trust_level"`
					}
				}
			}
			if json.Unmarshal(message.Params, &params) != nil || params.Sandbox != "" ||
				params.Permissions != localCodexPermissionID || len(params.RuntimeWorkspaceRoots) != 1 ||
				params.RuntimeWorkspaceRoots[0] != params.Cwd {
				return errors.New("unexpected thread permission request")
			}
			for dir := params.Cwd; ; dir = filepath.Dir(dir) {
				if params.Config.Projects[dir].TrustLevel != "untrusted" {
					return errors.New("project configuration must remain untrusted")
				}
				if dir == filepath.Dir(dir) {
					break
				}
			}
			id, roots := localCodexPermissionID, params.RuntimeWorkspaceRoots
			switch params.Model {
			case "fixture-other-profile":
				id = ":workspace"
			case "fixture-extra-root":
				roots = append(roots, home)
			}
			result = map[string]any{
				"thread": map[string]any{
					"id": localCodexFixtureThread, "cwd": params.Cwd, "modelProvider": localCodexProviderID,
					"status": map[string]string{"type": "idle"},
				},
				"cwd": params.Cwd, "approvalPolicy": "on-request", "approvalsReviewer": "user",
				"runtimeWorkspaceRoots": roots, "activePermissionProfile": map[string]string{"id": id},
				"sandbox": map[string]any{"type": "workspaceWrite", "networkAccess": false, "writableRoots": []string{}},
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
			result = map[string]any{
				"data": []any{map[string]any{"id": turn, "status": "completed", "items": []any{
					map[string]string{"id": "item-one", "type": "agentMessage", "text": "Report written."},
					map[string]string{"id": "item-two", "type": "reasoning", "text": "Private reasoning"},
				}}},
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
				`{"id":12,"method":"item/commandExecution/requestApproval","params":{"threadId":"` + localCodexFixtureThread + `","turnId":"turn","itemId":"command","kind":"command","command":"printf 'fixture'","cwd":` + string(mustLocalCodexTestJSON(home)) + `}}`,
				`{"method":"item/started","params":{"threadId":"` + localCodexFixtureThread + `","turnId":"turn","item":{"type":"fileChange","id":"file","status":"inProgress","changes":[{"path":"report.md"}]}}}`,
				`{"id":"file","method":"item/fileChange/requestApproval","params":{"threadId":"` + localCodexFixtureThread + `","turnId":"turn","itemId":"file"}}`,
			} {
				if err := output.Encode(json.RawMessage(frame)); err != nil {
					return err
				}
			}
		case "":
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
	client, err := startLocalCodex(ctx, localCodexExecutable{path: binary, searchPath: "/usr/bin:/bin"},
		filepath.Join(root, "account"), root, "http://127.0.0.1:1/v1", localCodexFixtureToken, publish)
	if err != nil {
		t.Fatalf("start fixture: %v", err)
	}
	t.Cleanup(client.Close)
	return client, ctx
}

func TestLocalCodexFindsCompatibleNpmInstallFromFinderPath(t *testing.T) {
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
	if status.State != LocalCodexReady || status.Version != localCodexMinimumVersion || status.Path != installed || exe.path != installed {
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
			if tt.state == LocalCodexReady {
				wantExecutable = tt.path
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
	if _, err = client.Resume(ctx, thread.ID, workspace, "fixture-extra-root"); !errors.Is(err, errLocalCodexRequest) {
		t.Fatalf("resume accepted an additional runtime workspace root: %v", err)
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
		if approval.Kind == "fileChange" && strings.Join(approval.Paths, ",") != "report.md" {
			t.Errorf("file confirmation lacks the path: %+v", approval)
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
