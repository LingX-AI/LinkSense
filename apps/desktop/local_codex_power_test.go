package main

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestLocalCodexKeepRunningHasOneBalancedReference(t *testing.T) {
	var acquired, released atomic.Int32
	d := &Desktop{}
	scheduled := make(chan func(), 24)
	d.localCodex.dispatchActivity = func(fn func()) { scheduled <- fn }
	d.localCodex.acquireKeepRunning = func() func() {
		acquired.Add(1)
		return func() { released.Add(1) }
	}

	client := &localCodexClient{
		activeTurns:   map[string]localCodexTurnExecution{"thread": {turnID: "turn"}},
		approvals:     make(map[string]localCodexPendingApproval),
		computerItems: make(map[localCodexItemKey]localCodexComputerItem),
	}
	d.localCodex.run = &desktopLocalCodexRun{client: client}

	scheduleBurst := func() {
		t.Helper()
		var started sync.WaitGroup
		for range 24 {
			started.Go(d.scheduleLocalCodexActivitySync)
		}
		started.Wait()
		if count := len(scheduled); count != 1 {
			t.Fatalf("activity burst queued %d UI callbacks, want 1", count)
		}
		(<-scheduled)()
	}
	scheduleBurst()
	if acquired.Load() != 1 || released.Load() != 0 {
		t.Fatalf("active references acquired=%d released=%d", acquired.Load(), released.Load())
	}

	client.mu.Lock()
	delete(client.activeTurns, "thread")
	client.approvals["approval"] = localCodexPendingApproval{
		view: LocalCodexApproval{ID: "approval"},
	}
	client.mu.Unlock()
	d.syncLocalCodexKeepRunning()
	if acquired.Load() != 1 || released.Load() != 0 {
		t.Fatalf("pending approval changed the shared reference: acquired=%d released=%d",
			acquired.Load(), released.Load())
	}

	client.mu.Lock()
	delete(client.approvals, "approval")
	client.questions = map[string]localCodexPendingQuestion{
		"question": {view: LocalCodexQuestionRequest{ID: "question"}},
	}
	client.mu.Unlock()
	d.syncLocalCodexKeepRunning()
	if acquired.Load() != 1 || released.Load() != 0 {
		t.Fatalf("pending question changed the shared reference: acquired=%d released=%d",
			acquired.Load(), released.Load())
	}

	client.mu.Lock()
	delete(client.questions, "question")
	client.mu.Unlock()
	scheduleBurst()
	if acquired.Load() != 1 || released.Load() != 1 {
		t.Fatalf("idle references acquired=%d released=%d", acquired.Load(), released.Load())
	}
	d.releaseLocalCodexKeepRunning()
	if released.Load() != 1 {
		t.Fatalf("duplicate release count = %d", released.Load())
	}
}

func TestLocalCodexKeepRunningReconcilesTransitionDuringAcquisition(t *testing.T) {
	d := &Desktop{}
	scheduled := make(chan func(), 2)
	d.localCodex.dispatchActivity = func(fn func()) { scheduled <- fn }
	client := &localCodexClient{activeTurns: map[string]localCodexTurnExecution{"thread": {turnID: "turn"}}}
	d.localCodex.run = &desktopLocalCodexRun{client: client}
	released := 0
	d.localCodex.acquireKeepRunning = func() func() {
		client.mu.Lock()
		delete(client.activeTurns, "thread")
		client.mu.Unlock()
		d.scheduleLocalCodexActivitySync()
		return func() { released++ }
	}
	d.scheduleLocalCodexActivitySync()
	(<-scheduled)()
	if len(scheduled) != 1 || released != 0 {
		t.Fatalf("activity changed during native acquisition but queued=%d released=%d", len(scheduled), released)
	}
	(<-scheduled)()
	if released != 1 || d.localCodex.keepRunning != nil {
		t.Fatalf("the idle transition released %d references", released)
	}
}

func TestServerSwitchDoesNotReacquireOldLocalCodexActivity(t *testing.T) {
	d := &Desktop{}
	scheduled := make(chan func(), 2)
	d.localCodex.dispatchActivity = func(fn func()) { scheduled <- fn }
	acquired := 0
	d.localCodex.acquireKeepRunning = func() func() {
		acquired++
		return func() {}
	}
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	done := make(chan struct{})
	close(done)
	d.localCodex.run = &desktopLocalCodexRun{
		ctx: ctx, cancel: cancel, done: done, client: &localCodexClient{
			activeTurns: map[string]localCodexTurnExecution{"thread": {turnID: "turn"}},
		},
	}
	d.scheduleLocalCodexActivitySync()
	d.deactivateServerForChange()
	d.configure(testServerProfile("https://new.example.test"), &memoryCredentialStore{}, t.TempDir())
	(<-scheduled)()
	if acquired != 0 || d.localCodex.keepRunning != nil {
		t.Fatal("the old server's queued activity acquired a native reference after switching")
	}
	d.scheduleLocalCodexActivitySync()
	if len(scheduled) != 1 {
		t.Fatal("the old server's callback blocked future reconciliations")
	}
	(<-scheduled)()
}

func TestLocalCodexKeepRunningAcquireDoesNotHoldRuntimeStateLock(t *testing.T) {
	acquiring := make(chan struct{})
	continueAcquire := make(chan struct{})
	d := &Desktop{}
	d.localCodex.acquireKeepRunning = func() func() {
		close(acquiring)
		<-continueAcquire
		return func() {}
	}

	client := &localCodexClient{
		activeTurns:   map[string]localCodexTurnExecution{"thread": {turnID: "turn"}},
		approvals:     make(map[string]localCodexPendingApproval),
		computerItems: make(map[localCodexItemKey]localCodexComputerItem),
	}
	d.localCodex.run = &desktopLocalCodexRun{client: client}

	synced := make(chan struct{})
	go func() {
		d.syncLocalCodexKeepRunning()
		close(synced)
	}()
	select {
	case <-acquiring:
	case <-time.After(time.Second):
		t.Fatal("KeepRunning acquire did not start")
	}

	readState := make(chan struct{})
	go func() {
		d.localCodex.mu.Lock()
		d.localCodex.mu.Unlock()
		close(readState)
	}()
	select {
	case <-readState:
	case <-time.After(time.Second):
		t.Fatal("KeepRunning acquire held the runtime state lock")
	}

	close(continueAcquire)
	select {
	case <-synced:
	case <-time.After(time.Second):
		t.Fatal("KeepRunning sync did not finish")
	}
	d.releaseLocalCodexKeepRunning()
}

func TestLocalCodexTeardownDoesNotWaitForNativePowerAcquisition(t *testing.T) {
	acquiring := make(chan struct{})
	continueAcquire := make(chan struct{})
	synced := make(chan struct{})
	stopped := make(chan struct{})
	var released atomic.Int32
	d := &Desktop{}
	d.localCodex.acquireKeepRunning = func() func() {
		close(acquiring)
		<-continueAcquire
		return func() { released.Add(1) }
	}
	ctx, cancel := context.WithCancel(t.Context())
	d.localCodex.run = &desktopLocalCodexRun{
		ctx: ctx, cancel: cancel, done: make(chan struct{}),
		client: &localCodexClient{
			activeTurns: map[string]localCodexTurnExecution{"thread": {turnID: "turn"}},
		},
	}
	// This fixture has no process to tear down.
	close(d.localCodex.run.done)
	go func() {
		defer close(synced)
		d.syncLocalCodexKeepRunning()
	}()
	defer func() { <-synced }()
	var unblock sync.Once
	defer unblock.Do(func() { close(continueAcquire) })
	select {
	case <-acquiring:
	case <-time.After(time.Second):
		t.Fatal("KeepRunning acquire did not start")
	}
	go func() {
		defer close(stopped)
		d.stopLocalCodex()
	}()
	select {
	case <-stopped:
	case <-time.After(time.Second):
		unblock.Do(func() { close(continueAcquire) })
		<-stopped
		t.Fatal("teardown waited for native KeepRunning acquisition")
	}
	unblock.Do(func() { close(continueAcquire) })
	<-synced
	if released.Load() != 1 {
		t.Fatalf("stale KeepRunning acquisition released %d times, want 1", released.Load())
	}
}

type powerComputerSession struct {
	stopped     chan localCodexComputerScope
	admission   atomic.Bool
	cleanupDone chan struct{}
}

func (s *powerComputerSession) prepare(
	context.Context,
	context.Context,
	localCodexComputerScope,
	localCodexComputerItem,
) (string, error) {
	return "", nil
}

func (s *powerComputerSession) review(localCodexComputerScope) (LocalCodexComputerStatus, string) {
	return LocalCodexComputerStatus{State: "idle"}, ""
}

func (s *powerComputerSession) execute(
	context.Context,
	localCodexComputerScope,
	string,
	localCodexComputerItem,
) m1bComputerResult {
	return m1bComputerResult{}
}

func (s *powerComputerSession) status(string) LocalCodexComputerStatus {
	return LocalCodexComputerStatus{State: "idle"}
}

func (s *powerComputerSession) stop(scope localCodexComputerScope, _ bool) <-chan struct{} {
	s.admission.Store(false)
	s.stopped <- scope
	return s.cleanupDone
}

func (*powerComputerSession) busy() bool      { return false }
func (*powerComputerSession) closeAdmission() {}
func (*powerComputerSession) close()          {}

func TestPowerLossRevokesComputerUseWithoutInterruptingTheTurn(t *testing.T) {
	keepRunningAcquired := make(chan struct{})
	scheduled := make(chan func(), 1)
	const threadID = "11111111-1111-7111-8111-111111111111"
	const turnID = "22222222-2222-7222-8222-222222222222"
	turnCtx, cancelComputer := context.WithCancel(t.Context())
	session := &powerComputerSession{
		stopped: make(chan localCodexComputerScope, 1), cleanupDone: make(chan struct{}),
	}
	session.admission.Store(true)
	client := &localCodexClient{
		activeTurns: map[string]localCodexTurnExecution{
			threadID: {
				turnID: turnID, computerCtx: turnCtx, cancelComputer: cancelComputer,
			},
		},
		approvals:     make(map[string]localCodexPendingApproval),
		computerItems: make(map[localCodexItemKey]localCodexComputerItem),
	}
	run := &desktopLocalCodexRun{ctx: t.Context(), client: client}
	computer := &localCodexComputer{run: run, session: session}
	run.computer = computer
	client.computer = computer
	d := &Desktop{}
	d.localCodex.dispatchActivity = func(fn func()) { scheduled <- fn }
	d.localCodex.acquireKeepRunning = func() func() {
		close(keepRunningAcquired)
		return func() {}
	}
	d.localCodex.run = run

	returned := make(chan struct{})
	go func() {
		d.stopLocalCodexComputerForPowerEvent()
		close(returned)
	}()
	select {
	case <-returned:
	case <-time.After(time.Second):
		t.Fatal("power callback waited for asynchronous Computer Use cleanup")
	}
	if session.admission.Load() {
		t.Fatal("power callback returned before closing Computer Use admission")
	}
	select {
	case scope := <-session.stopped:
		if scope.thread != threadID || scope.turn != turnID {
			t.Fatalf("stopped scope = %+v", scope)
		}
	case <-time.After(time.Second):
		t.Fatal("power loss did not revoke Computer Use")
	}
	select {
	case <-turnCtx.Done():
	default:
		t.Fatal("power loss kept the Computer Use admission open")
	}
	client.mu.Lock()
	_, active := client.activeTurns[threadID]
	client.mu.Unlock()
	if !active {
		t.Fatal("power loss interrupted the ordinary Codex turn")
	}
	select {
	case reconcile := <-scheduled:
		reconcile()
	case <-time.After(time.Second):
		t.Fatal("power loss did not schedule activity synchronization")
	}
	select {
	case <-keepRunningAcquired:
	case <-time.After(time.Second):
		t.Fatal("power loss did not finish synchronizing active work")
	}
	d.releaseLocalCodexKeepRunning()
}
