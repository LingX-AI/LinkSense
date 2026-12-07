//go:build darwin

package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const (
	localComputerFixtureThread = localCodexFixtureThread
	localComputerFixtureTurn   = "22222222-2222-7222-8222-222222222222"
	localComputerFixtureObs    = "73ea93d7860fde79295d3ca6e9932553"
	localComputerFixtureRef    = "@synthetic:e1"
)

type controlTestPlatform struct {
	eligible bool
	pick     func(context.Context, *Desktop) (computerSelectedTarget, error)
	executor func(context.Context, *Desktop, computerSelectedTarget, m1bComputerSelection) (computerProductExecutor, error)
	picks    atomic.Int32
}

func (platform *controlTestPlatform) driverEligible() bool { return platform.eligible }

func (platform *controlTestPlatform) pickTarget(
	ctx context.Context,
	desktop *Desktop,
) (computerSelectedTarget, error) {
	platform.picks.Add(1)
	if platform.pick == nil {
		return computerSelectedTarget{}, errComputerPickerCanceled
	}
	return platform.pick(ctx, desktop)
}

func (platform *controlTestPlatform) newExecutor(
	ctx context.Context,
	desktop *Desktop,
	target computerSelectedTarget,
	selection m1bComputerSelection,
) (computerProductExecutor, error) {
	if platform.executor == nil {
		return nil, errComputerUnavailable
	}
	return platform.executor(ctx, desktop, target, selection)
}

type controlTestExecutor struct {
	mu             sync.Mutex
	binding        m1bComputerSelection
	closed         bool
	authorizations int
	invalidations  int
	selects        int
	observes       int
	closedDone     chan struct{}
	closedOnce     sync.Once
}

func (executor *controlTestExecutor) selection() m1bComputerSelection {
	executor.mu.Lock()
	defer executor.mu.Unlock()
	return executor.binding
}

func (executor *controlTestExecutor) selectHostSelection(selection m1bComputerSelection) error {
	executor.mu.Lock()
	executor.binding = selection
	executor.selects++
	executor.mu.Unlock()
	return nil
}

func (executor *controlTestExecutor) selectCount() int {
	executor.mu.Lock()
	defer executor.mu.Unlock()
	return executor.selects
}

func (executor *controlTestExecutor) authorize(computerHostAuthorization) error {
	executor.mu.Lock()
	executor.authorizations++
	executor.mu.Unlock()
	return nil
}

func (executor *controlTestExecutor) status(
	context.Context,
	m1bComputerSelection,
) m1bComputerResult {
	return m1bComputerStatusResult(m1bComputerStatus{
		Available: true,
		Permissions: m1bComputerPermissions{
			Accessibility: "granted",
		},
	})
}

func (executor *controlTestExecutor) observe(
	context.Context,
	m1bComputerSelection,
) m1bComputerResult {
	executor.mu.Lock()
	executor.observes++
	executor.mu.Unlock()
	return m1bComputerObservationResult(m1bComputerObservation{
		ObservationID: localComputerFixtureObs,
		TreeQuality:   "good",
	})
}

func (executor *controlTestExecutor) observeCount() int {
	executor.mu.Lock()
	defer executor.mu.Unlock()
	return executor.observes
}

func (executor *controlTestExecutor) wait(
	context.Context,
	m1bComputerSelection,
	m1bComputerWait,
) m1bComputerResult {
	return m1bComputerWaitOutcome(m1bComputerWaitResult{
		Result: computerWaitMet, WaitedMS: 1,
	})
}

func (executor *controlTestExecutor) act(
	context.Context,
	m1bComputerSelection,
	string,
	m1bComputerAct,
) m1bComputerResult {
	return m1bComputerActOutcome(m1bComputerActResult{
		OK: true, Effect: "done", WaitedMS: 1,
	})
}

func (executor *controlTestExecutor) invalidate(m1bComputerSelection) {
	executor.mu.Lock()
	executor.invalidations++
	executor.mu.Unlock()
}

func (executor *controlTestExecutor) close() error {
	executor.mu.Lock()
	executor.closed = true
	executor.mu.Unlock()
	executor.closedOnce.Do(func() { close(executor.closedDone) })
	return nil
}

func (executor *controlTestExecutor) awaitClosed(t *testing.T) {
	t.Helper()
	select {
	case <-executor.closedDone:
	case <-time.After(3 * time.Second):
		t.Fatal("the fixture executor was not closed")
	}
}

func (executor *controlTestExecutor) snapshot() (bool, int, int) {
	executor.mu.Lock()
	defer executor.mu.Unlock()
	return executor.closed, executor.authorizations, executor.invalidations
}

func controlFixtureTarget() computerSelectedTarget {
	return computerSelectedTarget{
		BundleID: "com.example.editor", WindowID: "4242", PID: 99,
		ProcessInstance: "instance-1",
	}
}

func localComputerFixture(t *testing.T) (*Desktop, *desktopLocalCodexRun, *controlTestPlatform, *localComputerFixtureExecutor, *bufio.Scanner) {
	t.Helper()
	server, _ := url.Parse("https://linksense.fixture")
	d := &Desktop{
		server: server, serverProfile: testServerProfile(server.String()),
		desktopWorkbench: true, session: &sessionTransport{}, dataRoot: t.TempDir(),
	}
	d.session.account = &d.account
	d.account.set(accountFixture, time.Now().Add(time.Hour))
	lease, ok := d.account.localLease(false)
	if !ok {
		t.Fatal("missing fixture account")
	}
	ctx, cancel := context.WithCancel(lease.sessionCtx)
	t.Cleanup(cancel)
	run := &desktopLocalCodexRun{id: newLocalRootID(), lease: lease, ctx: ctx, cancel: cancel, done: make(chan struct{})}
	platform, executor := localComputerFixtureDriver()
	d.localCodex.computerPlatform = platform
	run.computer = d.newLocalCodexComputer(run)
	t.Cleanup(run.computer.session.close)
	input, output, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = input.Close(); _ = output.Close() })
	if err := input.SetReadDeadline(time.Now().Add(10 * time.Second)); err != nil {
		t.Fatal(err)
	}
	client := &localCodexClient{
		input: output, output: input, writeLock: make(chan struct{}, 1), done: make(chan struct{}),
		publish: func(LocalCodexEvent) {}, computer: run.computer,
		stopProcess: func() {}, approvals: make(map[string]localCodexPendingApproval),
		computerItems: make(map[localCodexItemKey]localCodexComputerItem), waiting: make(map[uint64]chan localCodexRPCFrame),
	}
	t.Cleanup(client.terminate)
	d.localCodex.run = run
	run.client = client
	run.computer.client.Store(client)
	// A reserved turn is already correlated by native start notification before
	// its turn/start RPC response is delivered.
	client.activeTurns = map[string]localCodexTurnExecution{localComputerFixtureThread: {requestID: 1}}
	client.handleNotification("turn/started", []byte(fmt.Sprintf(`{"threadId":%q,"turn":{"id":%q,"status":"inProgress"}}`,
		localComputerFixtureThread, localComputerFixtureTurn)))
	return d, run, platform, executor, bufio.NewScanner(input)
}

func localComputerFixtureDriver() (*controlTestPlatform, *localComputerFixtureExecutor) {
	executor := &localComputerFixtureExecutor{controlTestExecutor: controlTestExecutor{closedDone: make(chan struct{})}}
	return &controlTestPlatform{
		eligible: true,
		pick: func(context.Context, *Desktop) (computerSelectedTarget, error) {
			target := controlFixtureTarget()
			target.Label = "Synthetic Editor"
			return target, nil
		},
		executor: func(_ context.Context, _ *Desktop, _ computerSelectedTarget, selection m1bComputerSelection) (computerProductExecutor, error) {
			if err := executor.selectHostSelection(selection); err != nil {
				return nil, err
			}
			return executor, nil
		},
	}, executor
}

type localComputerFixtureExecutor struct {
	controlTestExecutor
	observeFailure string
	accessibility  string
	actFixture     func(context.Context, m1bComputerAct) m1bComputerResult
}

func (e *localComputerFixtureExecutor) observe(ctx context.Context, selection m1bComputerSelection) m1bComputerResult {
	_ = e.controlTestExecutor.observe(ctx, selection)
	if e.observeFailure != "" {
		return m1bComputerFailure(e.observeFailure)
	}
	return m1bComputerObservationResult(m1bComputerObservation{
		ObservationID: localComputerFixtureObs, TreeQuality: "good",
		Nodes: []m1bComputerNode{{Ref: localComputerFixtureRef, Role: "AXButton"}},
	})
}

func (e *localComputerFixtureExecutor) status(ctx context.Context, selection m1bComputerSelection) m1bComputerResult {
	if e.accessibility == "" {
		return e.controlTestExecutor.status(ctx, selection)
	}
	return m1bComputerStatusResult(m1bComputerStatus{Permissions: m1bComputerPermissions{Accessibility: e.accessibility}})
}

func (e *localComputerFixtureExecutor) act(ctx context.Context, selection m1bComputerSelection, id string, input m1bComputerAct) m1bComputerResult {
	if e.actFixture != nil {
		return e.actFixture(ctx, input)
	}
	return e.controlTestExecutor.act(ctx, selection, id, input)
}

func requestLocalComputerFixture(t *testing.T, client *localCodexClient, itemID, tool, args string) LocalCodexApproval {
	t.Helper()
	client.handleNotification("item/started", []byte(fmt.Sprintf(`{"threadId":%q,"turnId":%q,"item":{"id":%q,"type":"mcpToolCall","server":%q,"tool":%q,"status":"inProgress","arguments":%s}}`,
		localComputerFixtureThread, localComputerFixtureTurn, itemID, localCodexComputerServer, tool, args)))
	client.handleRequest(localCodexRPCFrame{Method: "item/tool/requestUserInput", ID: mustLocalCodexTestJSON(itemID), Params: []byte(fmt.Sprintf(
		`{"threadId":%q,"turnId":%q,"itemId":%q,"questions":[{"id":%q,"options":[{"label":"Allow"},{"label":"Cancel"}]}],"isBlocking":true}`,
		localComputerFixtureThread, localComputerFixtureTurn, itemID, "mcp_tool_call_approval_"+itemID))})
	pending := client.PendingApprovals(localComputerFixtureThread)
	if len(pending) != 1 {
		t.Fatalf("expected one exact pending approval, got %+v", pending)
	}
	return pending[0]
}

func expectLocalComputerAnswer(t *testing.T, scanner *bufio.Scanner, item, answer string) {
	t.Helper()
	if !scanner.Scan() {
		t.Fatalf("no native approval response: %v", scanner.Err())
	}
	var frame struct {
		ID     string
		Result struct {
			Answers map[string]struct{ Answers []string }
		}
	}
	if json.Unmarshal(scanner.Bytes(), &frame) != nil || frame.ID != item ||
		strings.Join(frame.Result.Answers["mcp_tool_call_approval_"+item].Answers, "|") != answer {
		t.Fatalf("unexpected native approval response: %s", scanner.Bytes())
	}
}

func callLocalComputerFixture(t *testing.T, run *desktopLocalCodexRun, token, thread, turn, item, tool, args string) string {
	t.Helper()
	body := fmt.Sprintf(`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":%q,"arguments":%s,"_meta":{"threadId":%q,"callId":%q,"itemId":"unrelated-output-id","x-codex-turn-metadata":{"thread_id":%q,"turn_id":%q}}}}`,
		tool, args, thread, item, thread, turn)
	r := httptest.NewRequest(http.MethodPost, localCodexComputerPath, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	run.computer.serve(w, r)
	return w.Body.String()
}

func TestLocalCodexComputerCancelAndExactSingleUseMCP(t *testing.T) {
	_, run, platform, executor, response := localComputerFixture(t)
	call := func(item, tool, args string) string {
		return callLocalComputerFixture(t, run, run.computer.token, localComputerFixtureThread, localComputerFixtureTurn, item, tool, args)
	}
	client := run.client
	deny := requestLocalComputerFixture(t, client, "denied", "computer_observe", `{}`)
	if err := client.Approve(t.Context(), deny.ThreadID, deny.ID, false); err != nil {
		t.Fatal(err)
	}
	expectLocalComputerAnswer(t, response, "denied", "Cancel")
	if result := call("denied", "computer_observe", `{}`); !strings.Contains(result, "COMPUTER_ACCESS_DENIED") || platform.picks.Load() != 0 || executor.observeCount() != 0 {
		t.Fatalf("cancel did not block all native work: %s", result)
	}

	observe := requestLocalComputerFixture(t, client, "allowed-observe", "computer_observe", `{}`)
	if err := client.Approve(t.Context(), observe.ThreadID, observe.ID, true); err != nil {
		t.Fatal(err)
	}
	expectLocalComputerAnswer(t, response, "allowed-observe", "Allow")
	if result := callLocalComputerFixture(t, run, "MODEL-RELAY-TOKEN", observe.ThreadID, observe.TurnID, observe.ItemID, "computer_observe", `{}`); strings.Contains(result, localComputerFixtureObs) || executor.observeCount() != 0 {
		t.Fatalf("the model relay bearer accessed the MCP endpoint: %s", result)
	}
	if result := callLocalComputerFixture(t, run, run.computer.token, observe.ThreadID, newLocalRootID(), observe.ItemID, "computer_observe", `{}`); !strings.Contains(result, "COMPUTER_ACCESS_DENIED") || executor.observeCount() != 0 {
		t.Fatalf("forged turn reached the observation driver: %s", result)
	}
	if result := call("allowed-observe", "computer_observe", `{}`); !strings.Contains(result, localComputerFixtureObs) || platform.picks.Load() != 1 || executor.observeCount() != 1 {
		t.Fatalf("approved observation did not reach exact executor: %s", result)
	}
	if result := call("allowed-observe", "computer_observe", `{}`); !strings.Contains(result, "COMPUTER_ACCESS_DENIED") || executor.observeCount() != 1 {
		t.Fatalf("observation approval was replayed: %s", result)
	}

	typeArgs := fmt.Sprintf(`{"ref":%q,"observation_id":%q,"text":"  exact\n文字  "}`, localComputerFixtureRef, localComputerFixtureObs)
	approval := requestLocalComputerFixture(t, client, "allowed-type", "computer_type", typeArgs)
	if approval.Kind != "computerType" || approval.Text != "  exact\n文字  " || approval.Target != "Synthetic Editor" || approval.Ref != localComputerFixtureRef {
		t.Fatalf("type approval failed to show the validated input: %+v", approval)
	}
	if err := client.Approve(t.Context(), approval.ThreadID, approval.ID, true); err != nil {
		t.Fatal(err)
	}
	expectLocalComputerAnswer(t, response, "allowed-type", "Allow")
	if result := call("allowed-type", "computer_type", strings.Replace(typeArgs, "exact", "changed", 1)); !strings.Contains(result, "COMPUTER_ACCESS_DENIED") {
		t.Fatalf("altered text was admitted: %s", result)
	}
	if _, count, _ := executor.snapshot(); count != 0 {
		t.Fatal("altered text received driver authorization")
	}
	if result := call("allowed-type", "computer_type", typeArgs); !strings.Contains(result, "done") {
		t.Fatalf("approved type did not dispatch: %s", result)
	}
	if result := call("allowed-type", "computer_type", typeArgs); !strings.Contains(result, "COMPUTER_ACCESS_DENIED") {
		t.Fatalf("type approval was replayed: %s", result)
	}
	if _, count, _ := executor.snapshot(); count != 1 {
		t.Fatalf("expected exactly one driver authorization, got %d", count)
	}
}

func TestLocalCodexComputerReportsUnavailableWithoutRemovingCodex(t *testing.T) {
	server, _ := url.Parse("https://linksense.fixture")
	d := &Desktop{
		server: server, serverProfile: testServerProfile(server.String()),
		desktopWorkbench: true, dataRoot: t.TempDir(),
	}
	d.session = &sessionTransport{server: server, account: &d.account}
	d.account.set(accountFixture, time.Now().Add(time.Hour))
	d.localCodex.computerPlatform = &controlTestPlatform{eligible: false}
	run := &desktopLocalCodexRun{id: newLocalRootID(), ctx: t.Context()}
	run.computer = d.newLocalCodexComputer(run)
	if run.computer.isAvailable() || run.computer.session == nil {
		t.Fatal("an ineligible driver was exposed as available")
	}
	status, err := readLocalCodexComputerStatus(run, localComputerFixtureThread)
	if err != nil || status.State != "error" || status.Error != computerExecutorUnavailable {
		t.Fatalf("Computer Use unavailability was hidden: %+v, %v", status, err)
	}
}

func TestLocalCodexComputerShortcutUsesWorkbenchEligibility(t *testing.T) {
	d := &Desktop{desktopWorkbench: true, dataRoot: t.TempDir()}
	if !desktopComputerShortcutEligible(d) {
		t.Fatal("an unbuilt workbench disabled its runtime check")
	}
	d.dataRoot = ""
	if desktopComputerShortcutEligible(d) {
		t.Fatal("an unconfigured workbench enabled the shortcut")
	}
}

func TestLocalCodexComputerBackgroundStopFollowsWorkbenchEligibility(t *testing.T) {
	d, run, _, _, response := localComputerFixture(t)
	fixture := newShortcutFixture()
	pressed := make(chan string, 1)
	shortcut := newShortcutUnderTest(fixture, func(string) {}, func(id string) { pressed <- id })
	shortcut.schedule = func(reconcile func()) { go reconcile() }
	d.computerShortcut = shortcut
	shortcut.setEligible(desktopComputerShortcutEligible(d))
	shortcut.setForeground(false)
	allowLocalComputerFixture(t, run, response, "background-stop", "computer_observe", `{}`)
	deadline := time.Now().Add(time.Second)
	for !fixture.isBound(computerEmergencyStopAccelerator) && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if !fixture.isBound(computerEmergencyStopAccelerator) {
		t.Fatal("local Codex selection did not arm the background stop")
	}
	fixture.press(computerEmergencyStopAccelerator)
	selection := run.computer.session.(*localCodexComputerDarwin).grant.selection.SelectionID
	awaitShortcutSelection(t, pressed, selection, "local Computer Use stop")
}

func allowLocalComputerFixture(t *testing.T, run *desktopLocalCodexRun, scanner *bufio.Scanner, id, tool, args string) LocalCodexApproval {
	t.Helper()
	approval := requestLocalComputerFixture(t, run.client, id, tool, args)
	if err := run.client.Approve(t.Context(), approval.ThreadID, approval.ID, true); err != nil {
		t.Fatal(err)
	}
	expectLocalComputerAnswer(t, scanner, id, "Allow")
	resolveLocalComputerFixture(run.client, id)
	return approval
}

func resolveLocalComputerFixture(client *localCodexClient, itemID string) {
	client.handleNotification("serverRequest/resolved", []byte(fmt.Sprintf(`{"threadId":%q,"requestId":%q}`, localComputerFixtureThread, itemID)))
}

func completeLocalComputerFixture(client *localCodexClient, status string) {
	client.handleNotification("turn/completed", []byte(fmt.Sprintf(`{"threadId":%q,"turn":{"id":%q,"status":%q}}`,
		localComputerFixtureThread, localComputerFixtureTurn, status)))
}

func awaitLocalComputerFixture[T any](t *testing.T, value <-chan T) T {
	t.Helper()
	select {
	case result := <-value:
		return result
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for synthetic Computer Use fixture")
		var zero T
		return zero
	}
}

func TestLocalCodexComputerStopPickerResolvesNativeApproval(t *testing.T) {
	d, run, platform, executor, response := localComputerFixture(t)
	pickStarted := make(chan struct{})
	platform.pick = func(ctx context.Context, _ *Desktop) (computerSelectedTarget, error) {
		close(pickStarted)
		<-ctx.Done()
		return computerSelectedTarget{}, errComputerPickerCanceled
	}
	approval := requestLocalComputerFixture(t, run.client, "picker", "computer_observe", `{}`)
	approved := make(chan error, 1)
	go func() { approved <- run.client.Approve(t.Context(), approval.ThreadID, approval.ID, true) }()
	awaitLocalComputerFixture(t, pickStarted)
	if st := run.computer.session.status(approval.ThreadID); st.State != "selecting" || st.TurnID != approval.TurnID {
		t.Fatalf("picker status: %+v", st)
	}
	d.emergencyStopLocalCodexComputer("")
	if err := awaitLocalComputerFixture(t, approved); err != nil {
		t.Fatal(err)
	}
	expectLocalComputerAnswer(t, response, "picker", "Cancel")
	if done := run.computer.session.stop(localCodexComputerScope{approval.ThreadID, approval.TurnID}, true); done != nil {
		awaitLocalComputerFixture(t, done)
	}
	resolveLocalComputerFixture(run.client, "picker")
	if pending := run.client.PendingApprovals(approval.ThreadID); len(pending) != 0 {
		t.Fatalf("stopped picker left a native request awaiting approval: %+v", pending)
	}
	if st := run.computer.session.status(approval.ThreadID); st.State != "stopped" || st.TurnID != approval.TurnID ||
		executor.selectCount() != 0 || executor.observeCount() != 0 {
		t.Fatalf("stopping the picker permitted native work or lost status: %+v", st)
	}
}

func TestLocalCodexComputerStopWhileActIsInFlightFencesNewWork(t *testing.T) {
	d, run, _, executor, response := localComputerFixture(t)
	observe := allowLocalComputerFixture(t, run, response, "observe", "computer_observe", `{}`)
	call := func(id, tool, args string) string {
		return callLocalComputerFixture(t, run, run.computer.token, observe.ThreadID, observe.TurnID, id, tool, args)
	}
	if result := call("observe", "computer_observe", `{}`); !strings.Contains(result, localComputerFixtureObs) {
		t.Fatal(result)
	}
	args := fmt.Sprintf(`{"ref":%q,"observation_id":%q}`, localComputerFixtureRef, localComputerFixtureObs)
	allowLocalComputerFixture(t, run, response, "click", "computer_click", args)
	allowLocalComputerFixture(t, run, response, "not-yet-dispatched", "computer_click", args)
	pending := requestLocalComputerFixture(t, run.client, "pending-click", "computer_click", args)

	started, canceled, released := make(chan struct{}), make(chan struct{}), make(chan struct{})
	defer close(released)
	executor.actFixture = func(ctx context.Context, _ m1bComputerAct) m1bComputerResult {
		close(started)
		<-ctx.Done()
		close(canceled)
		<-released
		return m1bComputerActOutcome(m1bComputerActResult{OK: true, Effect: "done"})
	}
	result := make(chan string, 1)
	go func() { result <- call("click", "computer_click", args) }()
	awaitLocalComputerFixture(t, started)
	d.emergencyStopLocalCodexComputer(newLocalRootID())
	if got := run.computer.session.status(observe.ThreadID); got.State != "active" {
		t.Fatalf("an old shortcut callback changed the active grant: %+v", got)
	}
	caller, cancel := context.WithCancel(t.Context())
	cancel()
	responseErr := make(chan error, 1)
	run.client.publish = func(event LocalCodexEvent) {
		if event.Kind == "approvalResolved" && event.ApprovalID == pending.ID {
			responseErr <- nil
		}
	}
	// A canceled renderer cannot suppress the Cancel owed to the native turn.
	if err := run.client.Interrupt(caller, observe.ThreadID, observe.TurnID); err != errLocalCodexTimeout {
		t.Fatalf("interrupt with canceled IPC returned %v", err)
	}
	awaitLocalComputerFixture(t, canceled)
	answer := make(chan string, 1)
	go func() {
		if !response.Scan() {
			answer <- ""
			return
		}
		answer <- response.Text()
	}()
	native := awaitLocalComputerFixture(t, answer)
	if !strings.Contains(native, `"id":"pending-click"`) || !strings.Contains(native, `"answers":["Cancel"]`) {
		t.Fatalf("unexpected native cancellation: %s", native)
	}
	resolveLocalComputerFixture(run.client, "pending-click")
	if err := awaitLocalComputerFixture(t, responseErr); err != nil {
		t.Fatal(err)
	}
	if result := call("not-yet-dispatched", "computer_click", args); !strings.Contains(result, "COMPUTER_ACCESS_DENIED") {
		t.Fatalf("retiring grant admitted a second native act: %s", result)
	}
	if closed, authorizations, _ := executor.snapshot(); closed || authorizations != 1 {
		t.Fatalf("driver cleanup completed early or accepted a late act: closed=%v authorizations=%d", closed, authorizations)
	}
	// A driver reports success after Stop but the already-dispatched effect
	// may have happened. The model must never receive a success to act on.
	released <- struct{}{}
	if got := awaitLocalComputerFixture(t, result); !strings.Contains(got, computerExecutorUncertain) {
		t.Fatalf("a late action was not treated as uncertain: %s", got)
	}
}

func TestLocalCodexComputerGrantEndsOnExpiryCompletionSignOutAndTransportExit(t *testing.T) {
	for _, reason := range []string{"expiry", "completion", "signout", "transport"} {
		t.Run(reason, func(t *testing.T) {
			d, run, _, executor, response := localComputerFixture(t)
			shortcut := &computerEmergencyShortcut{}
			d.computerShortcut = shortcut
			approval := allowLocalComputerFixture(t, run, response, "observe", "computer_observe", `{}`)
			session := run.computer.session.(*localCodexComputerDarwin)
			session.mu.Lock()
			grant := session.grant
			session.mu.Unlock()
			if grant == nil || shortcut.stop.desiredID != grant.selection.SelectionID {
				t.Fatal("the exact active grant did not arm Stop")
			}
			switch reason {
			case "expiry":
				grant.timer.Reset(0)
			case "completion":
				completeLocalComputerFixture(run.client, "completed")
			case "signout":
				if !run.computer.authorized() {
					t.Fatal("fixture never obtained the account lease")
				}
				d.session.requestSignOut()
				if run.ctx.Err() == nil || run.computer.authorized() {
					t.Fatal("sign-out left the old grant authorized")
				}
				session.close()
			case "transport":
				run.client.terminate()
			}
			awaitLocalComputerFixture(t, grant.done)
			executor.awaitClosed(t)
			if shortcut.stop.desiredID != "" {
				t.Fatal("retired grant left the Stop shortcut armed")
			}
			status := session.status(approval.ThreadID)
			if reason == "expiry" {
				if status.State != "error" || status.Error != "COMPUTER_GRANT_EXPIRED" || status.TurnID != approval.TurnID {
					t.Fatalf("missing expiry status: %+v", status)
				}
			} else if status.State != "idle" {
				t.Fatalf("terminated grant still visible: %+v", status)
			}
			if result := callLocalComputerFixture(t, run, run.computer.token, approval.ThreadID, approval.TurnID, "observe", "computer_observe", `{}`); strings.Contains(result, localComputerFixtureObs) || executor.observeCount() != 0 {
				t.Fatalf("retired grant reached native observation: %s", result)
			}
		})
	}
}

func TestLocalCodexComputerPermissionAndHelperFailureRetireExactGrant(t *testing.T) {
	for _, tc := range []struct{ code, helper, access string }{
		{localComputerPermissionRequired, computerExecutorAccessDenied, "missing"},
		{computerExecutorUnavailable, computerExecutorUnavailable, ""},
	} {
		t.Run(tc.code, func(t *testing.T) {
			_, run, _, executor, response := localComputerFixture(t)
			executor.observeFailure, executor.accessibility = tc.helper, tc.access
			approval := allowLocalComputerFixture(t, run, response, "observe", "computer_observe", `{}`)
			session := run.computer.session.(*localCodexComputerDarwin)
			session.mu.Lock()
			grant := session.grant
			session.mu.Unlock()
			if result := callLocalComputerFixture(t, run, run.computer.token, approval.ThreadID, approval.TurnID, "observe", "computer_observe", `{}`); !strings.Contains(result, tc.code) {
				t.Fatalf("helper failure did not return a stable code: %s", result)
			}
			awaitLocalComputerFixture(t, grant.done)
			completeLocalComputerFixture(run.client, "completed")
			if status := session.status(approval.ThreadID); status.State != "error" || status.TurnID != approval.TurnID || status.Error != tc.code {
				t.Fatalf("helper failure status was lost before it could be displayed: %+v", status)
			}
		})
	}
}

func TestLocalCodexComputerPickerPermissionCancelsNativeCall(t *testing.T) {
	_, run, platform, executor, response := localComputerFixture(t)
	platform.pick = func(context.Context, *Desktop) (computerSelectedTarget, error) {
		return computerSelectedTarget{}, errLocalComputerPermission
	}
	approval := requestLocalComputerFixture(t, run.client, "observe", "computer_observe", `{}`)
	if err := run.client.Approve(t.Context(), approval.ThreadID, approval.ID, true); err != nil {
		t.Fatal(err)
	}
	expectLocalComputerAnswer(t, response, "observe", "Cancel")
	session := run.computer.session.(*localCodexComputerDarwin)
	session.mu.Lock()
	grant := session.grant
	session.mu.Unlock()
	if grant != nil {
		awaitLocalComputerFixture(t, grant.done)
	}
	if status := session.status(approval.ThreadID); status.State != "error" || status.Error != localComputerPermissionRequired ||
		executor.selectCount() != 0 || executor.observeCount() != 0 {
		t.Fatalf("missing permission was not reported without native dispatch: %+v", status)
	}
}
