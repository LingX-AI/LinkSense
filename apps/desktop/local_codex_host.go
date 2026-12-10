package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/preferences"
)

const (
	localCodexPathPreference = "desktop.localCodexPath"
	localCodexDirectory      = "local-codex"
)

var desktopLocalCodexEvent = mygo.NewEvent[DesktopLocalCodexEvent]("desktop:local-codex")

func newLocalRootID() string {
	var value [16]byte
	if _, err := rand.Read(value[:]); err != nil {
		return ""
	}
	value[6] = (value[6] & 0x0f) | 0x40
	value[8] = (value[8] & 0x3f) | 0x80
	return hex.EncodeToString(value[:4]) + "-" + hex.EncodeToString(value[4:6]) + "-" +
		hex.EncodeToString(value[6:8]) + "-" + hex.EncodeToString(value[8:10]) + "-" +
		hex.EncodeToString(value[10:16])
}

type DesktopLocalCodexEvent struct {
	OwnerID   string          `json:"ownerId"`
	RuntimeID string          `json:"runtimeId"`
	Event     LocalCodexEvent `json:"event"`
}

type LocalCodexWorkspace struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type LocalCodexSubmission struct {
	State               string            `json:"state"`
	ThreadID            string            `json:"threadId"`
	ClientUserMessageID string            `json:"clientUserMessageId"`
	Thread              *LocalCodexThread `json:"thread,omitempty"`
	Turn                *LocalCodexTurn   `json:"turn,omitempty"`
}

type desktopLocalCodex struct {
	checkMu                sync.Mutex
	mu                     sync.Mutex
	run                    *desktopLocalCodexRun
	status                 LocalCodexStatus
	lease                  accountLease
	closed                 bool
	submitting             bool
	artifactSaving         bool
	artifactEditorState    localCodexArtifactEditorState
	artifactEditorOwner    accountLease
	artifactEditorRevision uint64
	updateLease            *localCodexUpdateLease
	activityScheduled      atomic.Bool
	powerGeneration        uint64
	dispatchActivity       func(func())
	keepRunning            func()
	acquireKeepRunning     func() func()
	computerPlatform       localCodexComputerPlatform
	searchDirs             []string // nil uses the host's search directories
}

type desktopLocalCodexRun struct {
	id       string
	lease    accountLease
	ctx      context.Context
	cancel   context.CancelFunc
	done     chan struct{}
	client   *localCodexClient
	computer *localCodexComputer
	home     string

	// The workspace grant is local to this runtime and sign-in. Continue
	// uses the directory already recorded in the account's native thread.
	workspaceID   string
	workspacePath string
}

func (d *Desktop) localCodexAuthorized(lease accountLease) bool {
	return d.localCodexLeaseAuthorized(lease, false)
}

func (d *Desktop) localCodexLeaseAuthorized(lease accountLease, allowOffline bool) bool {
	return d.localCodexSession(lease, allowOffline) != nil
}

func (d *Desktop) localCodexSession(lease accountLease, allowOffline bool) *sessionTransport {
	d.mu.RLock()
	session := d.session
	d.mu.RUnlock()
	if session == nil || !d.account.matchesLocal(lease, allowOffline) ||
		!session.active() || session.signOutPending.Load() || session.profileInvalid.Load() {
		return nil
	}
	return session
}

func (d *Desktop) localCodexCallerSession(ctx context.Context) (*sessionTransport, error) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	if (runtime.GOOS != "darwin" && runtime.GOOS != "windows") ||
		!d.desktopWorkbench || d.session == nil || !d.session.active() || d.dataRoot == "" {
		return nil, errLocalCodexUnavailable
	}
	if err := d.checkCallerLocked(ctx); err != nil {
		return nil, err
	}
	return d.session, nil
}

func (d *Desktop) checkLocalCodexCaller(ctx context.Context) error {
	_, err := d.localCodexCallerSession(ctx)
	return err
}

func (d *Desktop) localCodexOwner(ctx context.Context, allowOffline bool) (accountLease, error) {
	session, err := d.localCodexCallerSession(ctx)
	if err != nil {
		return accountLease{}, err
	}
	lease, ok := d.account.localLease(allowOffline)
	if !ok || d.localCodexSession(lease, allowOffline) != session {
		return accountLease{}, errAccountRequired
	}
	return lease, nil
}

func (d *Desktop) cancelInvalidLocalCodex() {
	state := &d.localCodex
	state.mu.Lock()
	defer state.mu.Unlock()
	if run := state.run; run != nil && !d.localCodexLeaseAuthorized(run.lease, true) {
		run.cancel()
	}
}

func (d *Desktop) stopLocalCodex() {
	remoteDone := d.stopRemoteControl(nil)
	state := &d.localCodex
	state.mu.Lock()
	state.closed = true
	run := state.run
	if run != nil {
		run.cancel()
	}
	state.mu.Unlock()
	if run != nil {
		<-run.done
		d.closeLocalCodexNotificationsForRun(run.id)
	}
	d.releaseLocalCodexKeepRunning()
	waitForRemoteControlDisconnect(context.Background(), remoteDone)
}

func (d *Desktop) localCodexHasActiveWork() bool {
	state := &d.localCodex
	state.mu.Lock()
	if state.closed {
		state.mu.Unlock()
		return false
	}
	if state.submitting {
		state.mu.Unlock()
		return true
	}
	run := state.run
	if run == nil || run.client == nil {
		state.mu.Unlock()
		return false
	}
	client, computer := run.client, run.computer
	state.mu.Unlock()
	client.mu.Lock()
	busy := len(client.activeTurns) > 0
	if !busy {
		for _, approval := range client.approvals {
			if !approval.answered {
				busy = true
				break
			}
		}
	}
	if !busy {
		for _, item := range client.computerItems {
			if !item.finished {
				busy = true
				break
			}
		}
	}
	if !busy {
		for _, question := range client.questions {
			if !question.answered {
				busy = true
				break
			}
		}
	}
	client.mu.Unlock()
	if busy {
		return true
	}
	return computer != nil && computer.session.busy()
}

func (d *Desktop) LocalCodexStatus(ctx context.Context) (LocalCodexStatus, error) {
	lease, err := d.localCodexOwner(ctx, true)
	if err != nil {
		return LocalCodexStatus{}, err
	}
	state := &d.localCodex
	state.mu.Lock()
	defer state.mu.Unlock()
	if !d.localCodexLeaseAuthorized(lease, true) {
		return LocalCodexStatus{}, errAccountRequired
	}
	if state.lease.generation == lease.generation && state.lease.id == lease.id && state.status.State != "" {
		status := state.status
		if status.State == LocalCodexReady && (state.run == nil || !localCodexClientAlive(state.run.client)) {
			status.State, status.RuntimeID = LocalCodexUnavailable, ""
		}
		return status, nil
	}
	return LocalCodexStatus{State: LocalCodexUnavailable, MinimumVersion: localCodexMinimumVersion}, nil
}

func (d *Desktop) CheckLocalCodex(ctx context.Context) (LocalCodexStatus, error) {
	lease, err := d.localCodexOwner(ctx, true)
	if err != nil {
		return LocalCodexStatus{}, err
	}
	return d.checkLocalCodex(ctx, lease, "")
}

func (d *Desktop) ChooseLocalCodex(ctx context.Context) (LocalCodexStatus, error) {
	lease, err := d.localCodexOwner(ctx, false)
	if err != nil {
		return LocalCodexStatus{}, err
	}
	if _, err := d.getLocalCodexRun(lease); err == nil {
		return d.LocalCodexStatus(ctx)
	}
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent: d.mainWindow(), ShowHiddenFiles: true,
	})
	if err != nil {
		return LocalCodexStatus{}, errLocalCodexUnavailable
	}
	if !d.localCodexAuthorized(lease) {
		return LocalCodexStatus{}, errAccountRequired
	}
	if len(paths) == 0 {
		return d.LocalCodexStatus(ctx)
	}
	return d.checkLocalCodex(ctx, lease, paths[0])
}

func (d *Desktop) checkLocalCodex(ctx context.Context, lease accountLease, selectedPath string) (LocalCodexStatus, error) {
	state := &d.localCodex
	state.checkMu.Lock()
	defer state.checkMu.Unlock()
	state.mu.Lock()
	if state.closed || ctx.Err() != nil {
		state.mu.Unlock()
		return LocalCodexStatus{}, errLocalCodexUnavailable
	}
	if !d.localCodexLeaseAuthorized(lease, true) {
		state.mu.Unlock()
		return LocalCodexStatus{}, errAccountRequired
	}
	previous := state.run
	if previous != nil && previous.ctx.Err() == nil && previous.lease.generation == lease.generation &&
		state.status.State == LocalCodexReady && localCodexClientAlive(previous.client) {
		status := state.status
		state.mu.Unlock()
		// Rechecking must not stop an active native turn.
		return status, nil
	}
	if state.updateLease != nil {
		state.mu.Unlock()
		return LocalCodexStatus{}, errLocalCodexBusy
	}
	state.mu.Unlock()
	if previous != nil {
		previous.cancel()
		select {
		case <-ctx.Done():
			return LocalCodexStatus{}, errLocalCodexUnavailable
		case <-previous.done:
		}
	}

	runCtx, cancel := context.WithCancel(lease.sessionCtx)
	run := &desktopLocalCodexRun{
		id: newLocalRootID(), lease: lease,
		ctx: runCtx, cancel: cancel, done: make(chan struct{}),
	}
	if run.id == "" {
		cancel()
		return LocalCodexStatus{}, errLocalCodexUnavailable
	}
	state.mu.Lock()
	session := d.localCodexSession(lease, true)
	if state.closed || session == nil {
		state.mu.Unlock()
		cancel()
		return LocalCodexStatus{}, errAccountRequired
	}
	if state.updateLease != nil {
		state.mu.Unlock()
		cancel()
		return LocalCodexStatus{}, errLocalCodexBusy
	}
	state.run, state.lease = run, lease
	searchDirs := state.searchDirs
	state.mu.Unlock()
	d.mu.RLock()
	dataRoot := d.dataRoot
	d.mu.RUnlock()

	startup, stopStartup := context.WithCancel(runCtx)
	stopCaller := context.AfterFunc(ctx, stopStartup)
	defer stopCaller()
	defer stopStartup()
	var savedPath string
	if selectedPath == "" {
		preferences.Get(localCodexPathPreference, &savedPath)
	}
	executable, status := discoverLocalCodexForCheck(startup, selectedPath, savedPath, searchDirs)
	var relay *localCodexRelay
	var client *localCodexClient
	if status.State == LocalCodexReady {
		root := filepath.Join(dataRoot, localCodexDirectory)
		startErr := secureRuntimeDirectory(root)
		var relayURL, relayToken string
		if startErr == nil && !lease.offline {
			run.computer = d.newLocalCodexComputer(run)
			relay, startErr = d.startLocalCodexRelay(runCtx, lease, run.computer)
			if startErr == nil {
				relayURL, relayToken = relay.url, relay.token
			}
		}
		if startErr == nil {
			home := filepath.Join(
				root,
				serverCredentialKey(session.instanceID, session.server, lease.id),
			)
			run.home = home
			client, startErr = startLocalCodex(startup, executable, home, dataRoot, relayURL, relayToken,
				func(event LocalCodexEvent) { d.emitLocalCodexEvent(run, event) }, run.computer)
		}
		if errors.Is(startErr, errLocalCodexSandboxUnavailable) {
			status.State = LocalCodexSandboxUnavailable
			d.recordDiagnosticError(errLocalCodexSandboxUnavailable.Error())
		} else if startErr != nil {
			status.State = LocalCodexUnavailable
			d.recordDiagnosticError("DESKTOP_CODEX_UNAVAILABLE")
		}
	}
	state.mu.Lock()
	valid := !state.closed && runCtx.Err() == nil && startup.Err() == nil && d.localCodexLeaseAuthorized(lease, true)
	if valid && status.State == LocalCodexReady && client != nil && localCodexClientAlive(client) {
		client.mu.Lock()
		client.activityChanged = d.scheduleLocalCodexActivitySync
		client.mu.Unlock()
		run.client = client
		status.RuntimeID = run.id
		state.status = status
		state.mu.Unlock()
		d.performance.noteAppServer(client.initializeDuration, client.handshakeDuration)
		d.performance.noteRuntimeReady()
		go d.watchLocalCodex(run, relay)
		if selectedPath != "" {
			// The selected CLI works for this launch even if saving fails.
			_ = preferences.Set(localCodexPathPreference, selectedPath)
		}
		return status, nil
	}
	state.status = status
	if state.status.State == LocalCodexReady {
		state.status.State, status.State = LocalCodexUnavailable, LocalCodexUnavailable
	}
	state.mu.Unlock()
	cancel()
	if relay != nil {
		relay.close()
	}
	if client != nil {
		client.Close()
	}
	if run.computer != nil {
		run.computer.session.close()
	}
	state.mu.Lock()
	state.run = nil
	close(run.done)
	state.mu.Unlock()
	if !valid {
		if !d.localCodexLeaseAuthorized(lease, true) {
			return LocalCodexStatus{}, errAccountRequired
		}
		return LocalCodexStatus{}, errLocalCodexUnavailable
	}
	return status, nil
}

func localCodexClientAlive(client *localCodexClient) bool {
	if client == nil {
		return false
	}
	select {
	case <-client.Done():
		return false
	default:
		return true
	}
}

func (d *Desktop) watchLocalCodex(run *desktopLocalCodexRun, relay *localCodexRelay) {
	for {
		current, ok := d.account.localLease(true)
		if !ok || current.generation != run.lease.generation || !d.localCodexLeaseAuthorized(current, true) {
			break
		}
		timer := time.NewTimer(time.Until(current.expiresAt))
		select {
		case <-run.ctx.Done():
		case <-run.client.Done():
		case <-timer.C:
			// Native refresh can extend this generation in place.
			continue
		}
		timer.Stop()
		break
	}
	run.cancel()
	d.stopRemoteControl(run)
	if relay != nil {
		relay.close()
	}
	run.client.Close()
	if run.computer != nil {
		run.computer.session.close()
	}
	state := &d.localCodex
	state.mu.Lock()
	state.run = nil
	state.submitting = false
	state.artifactSaving = false
	state.status.State = LocalCodexUnavailable
	state.status.RuntimeID = ""
	if run.client.protocolInvalid.Load() {
		d.recordDiagnosticError("DESKTOP_PROTOCOL_ERROR")
	} else {
		d.recordDiagnosticError("DESKTOP_CODEX_UNAVAILABLE")
	}
	d.emitLocalCodexEvent(run, LocalCodexEvent{Kind: "runtimeClosed"})
	close(run.done)
	state.mu.Unlock()
}

func (d *Desktop) emitLocalCodexEvent(run *desktopLocalCodexRun, event LocalCodexEvent) {
	if event.Kind != "runtimeClosed" && (run.lease.offline || run.ctx.Err() != nil) {
		return
	}
	d.performance.noteEvent(event, time.Now())
	d.recordRemoteControlTurn(run, event)
	d.handleLocalCodexNotificationEvent(run, event)
	switch event.Kind {
	case "turnStarted", "turnCompleted", "approvalRequested", "approvalResolved",
		"questionRequested", "questionResolved", "computerStatus", "runtimeClosed":
		d.scheduleLocalCodexActivitySync()
	}
	win := d.mainWindow()
	session := d.localCodexSession(run.lease, true)
	if win == nil || win.IsDestroyed() || session == nil {
		return
	}
	_ = d.account.withLocalLease(run.lease, true, func() error {
		if !session.active() || session.signOutPending.Load() {
			return errAccountRequired
		}
		return desktopLocalCodexEvent.Emit(win, DesktopLocalCodexEvent{
			OwnerID: run.lease.id, RuntimeID: run.id, Event: event,
		})
	})
}

func (d *Desktop) getLocalCodexRun(lease accountLease) (*desktopLocalCodexRun, error) {
	state := &d.localCodex
	state.mu.Lock()
	defer state.mu.Unlock()
	if !d.localCodexLeaseAuthorized(lease, true) {
		return nil, errAccountRequired
	}
	run := state.run
	if state.closed || run == nil || run.ctx.Err() != nil || run.lease.generation != lease.generation ||
		!localCodexClientAlive(run.client) {
		return nil, errLocalCodexUnavailable
	}
	return run, nil
}

func withLocalCodex[T any](
	d *Desktop, ctx context.Context, allowOffline bool, call func(context.Context, *desktopLocalCodexRun) (T, error),
) (T, error) {
	return withLocalCodexRun(d, ctx, allowOffline, call, nil)
}

func withLocalCodexSubmission(
	d *Desktop, ctx context.Context, call func(context.Context, *desktopLocalCodexRun) (LocalCodexSubmission, error),
) (LocalCodexSubmission, error) {
	return withLocalCodexRun(d, ctx, false, call, func(receipt LocalCodexSubmission) LocalCodexSubmission {
		// Only the receipt survives a runtime exit. Thread and turn data must be read again.
		return LocalCodexSubmission{
			State: "uncertain", ThreadID: receipt.ThreadID, ClientUserMessageID: receipt.ClientUserMessageID,
		}
	})
}

func withLocalCodexRun[T any](
	d *Desktop, ctx context.Context, allowOffline bool,
	call func(context.Context, *desktopLocalCodexRun) (T, error),
	onRuntimeClosed func(T) T,
) (T, error) {
	var zero T
	lease, err := d.localCodexOwner(ctx, allowOffline)
	if err != nil {
		return zero, err
	}
	run, err := d.getLocalCodexRun(lease)
	if err != nil {
		return zero, err
	}
	callCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer context.AfterFunc(run.ctx, cancel)()
	if run.ctx.Err() != nil || !localCodexClientAlive(run.client) {
		return zero, errLocalCodexUnavailable
	}
	result, err := call(callCtx, run)
	if callerErr := d.checkCaller(ctx); callerErr != nil {
		return zero, callerErr
	}
	if !d.localCodexLeaseAuthorized(lease, allowOffline) {
		return zero, errAccountRequired
	}
	if run.ctx.Err() != nil || !localCodexClientAlive(run.client) {
		if err == nil && onRuntimeClosed != nil {
			return onRuntimeClosed(result), nil
		}
		return zero, errLocalCodexUnavailable
	}
	return result, err
}

func (d *Desktop) PickLocalWorkspace(ctx context.Context) (*LocalCodexWorkspace, error) {
	return withLocalCodex(d, ctx, false, func(ctx context.Context, run *desktopLocalCodexRun) (*LocalCodexWorkspace, error) {
		pick := d.localCodexWorkspaceDialog
		if pick == nil {
			pick = mygo.Dialog.Open
		}
		paths, err := pick(mygo.OpenDialogOptions{
			Parent: d.mainWindow(), Directory: true, CreateDirectories: true,
		})
		if err != nil {
			return nil, errLocalCodexUnavailable
		}
		if len(paths) == 0 {
			return nil, nil
		}
		root, err := d.localCodexWorkspacePath(paths[0])
		if err != nil {
			return nil, err
		}
		workspace := &LocalCodexWorkspace{ID: base64.RawURLEncoding.EncodeToString(randomLoginBytes()), Name: filepath.Base(root)}
		d.localCodex.mu.Lock()
		defer d.localCodex.mu.Unlock()
		if ctx.Err() != nil || !d.localCodexAuthorized(run.lease) {
			return nil, errAccountRequired
		}
		run.workspaceID, run.workspacePath = workspace.ID, root
		return workspace, nil
	})
}

func (d *Desktop) ImportLocalCodexImage(
	ctx context.Context,
	name, mimeType string,
	data []byte,
) (LocalCodexImage, error) {
	return withLocalCodex(d, ctx, false, func(_ context.Context, run *desktopLocalCodexRun) (LocalCodexImage, error) {
		return storeLocalCodexImage(run.home, name, mimeType, data)
	})
}

func (d *Desktop) RemoveLocalCodexImage(ctx context.Context, id string) error {
	_, err := withLocalCodex(d, ctx, false, func(_ context.Context, run *desktopLocalCodexRun) (struct{}, error) {
		return struct{}{}, removeLocalCodexImage(run.home, id)
	})
	return err
}

func (d *Desktop) localCodexWorkspacePath(path string) (string, error) {
	invalid := errors.New("DESKTOP_CODEX_WORKSPACE_INVALID")
	if !filepath.IsAbs(path) || path == string(filepath.Separator) || strings.ContainsAny(path, "\x00\r\n") {
		return "", invalid
	}
	canonical, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", invalid
	}
	info, err := os.Stat(canonical)
	if err != nil || !info.IsDir() {
		return "", invalid
	}
	d.mu.RLock()
	appData := d.dataRoot
	d.mu.RUnlock()
	dataRoot, err := filepath.EvalSymlinks(appData)
	if err != nil || localPathWithin(dataRoot, canonical) || localPathWithin(canonical, dataRoot) {
		return "", invalid
	}
	return canonical, nil
}

func (d *Desktop) ListLocalCodexThreads(ctx context.Context, cursor, searchTerm string) (LocalCodexThreadPage, error) {
	return withLocalCodex(d, ctx, true, func(ctx context.Context, run *desktopLocalCodexRun) (LocalCodexThreadPage, error) {
		return run.client.List(ctx, cursor, searchTerm)
	})
}

func (d *Desktop) ReadLocalCodexThread(ctx context.Context, threadID string) (LocalCodexThread, error) {
	return withLocalCodex(d, ctx, true, func(ctx context.Context, run *desktopLocalCodexRun) (LocalCodexThread, error) {
		thread, err := run.client.Read(ctx, threadID)
		if err != nil {
			return LocalCodexThread{}, err
		}
		thread.GitBranch, thread.GitDirty, thread.GitRepository = localCodexGitContext(ctx, thread.Cwd)
		return thread, nil
	})
}

func (d *Desktop) ReadLocalCodexHistory(ctx context.Context, threadID, cursor string) (LocalCodexTurnPage, error) {
	return withLocalCodex(d, ctx, true, func(ctx context.Context, run *desktopLocalCodexRun) (LocalCodexTurnPage, error) {
		return run.client.History(ctx, threadID, cursor)
	})
}

func (d *Desktop) StartLocalCodexTask(
	ctx context.Context,
	workspaceID, model, effort, prompt, clientUserMessageID string,
	imageIDs []string,
	approvalPolicy string,
) (LocalCodexSubmission, error) {
	if !validLocalCodexApprovalPolicy(approvalPolicy) {
		return LocalCodexSubmission{}, errLocalCodexRequest
	}
	return withLocalCodexSubmission(d, ctx, func(ctx context.Context, run *desktopLocalCodexRun) (LocalCodexSubmission, error) {
		end, err := d.beginLocalCodexSubmit(run)
		if err != nil {
			return LocalCodexSubmission{}, err
		}
		defer end()
		d.localCodex.mu.Lock()
		id, path := run.workspaceID, run.workspacePath
		d.localCodex.mu.Unlock()
		root, err := d.localCodexWorkspacePath(path)
		if workspaceID == "" || workspaceID != id || err != nil || root != path {
			return LocalCodexSubmission{}, errors.New("DESKTOP_CODEX_WORKSPACE_INVALID")
		}
		images, err := resolveLocalCodexImagePaths(run.home, imageIDs)
		if err != nil {
			return LocalCodexSubmission{}, err
		}
		thread, err := run.client.Create(ctx, root, model)
		if err != nil {
			return LocalCodexSubmission{}, err
		}
		d.performance.noteSubmitStarted(thread.ID, time.Now())
		turn, uncertain, err := run.client.StartTurnWithClientID(
			ctx, thread.ID, model, effort, prompt, clientUserMessageID, approvalPolicy, images...,
		)
		if err != nil {
			d.performance.noteSubmitFailed(thread.ID)
			return LocalCodexSubmission{}, err
		}
		submission := LocalCodexSubmission{
			State: "accepted", ThreadID: thread.ID, ClientUserMessageID: clientUserMessageID, Thread: &thread,
		}
		if uncertain {
			submission.State = "uncertain"
		} else {
			submission.Turn = &turn
		}
		return submission, nil
	})
}

func (d *Desktop) ContinueLocalCodexTask(
	ctx context.Context,
	threadID, model, effort, prompt, clientUserMessageID string,
	imageIDs []string,
	approvalPolicy string,
) (LocalCodexSubmission, error) {
	if !validLocalCodexApprovalPolicy(approvalPolicy) {
		return LocalCodexSubmission{}, errLocalCodexRequest
	}
	return withLocalCodexSubmission(d, ctx, func(ctx context.Context, run *desktopLocalCodexRun) (LocalCodexSubmission, error) {
		end, err := d.beginLocalCodexSubmit(run)
		if err != nil {
			return LocalCodexSubmission{}, err
		}
		defer end()
		thread, err := run.client.Read(ctx, threadID)
		if err != nil {
			return LocalCodexSubmission{}, err
		}
		if thread.Status == "active" {
			return LocalCodexSubmission{}, errLocalCodexBusy
		}
		root, err := d.localCodexWorkspacePath(thread.Cwd)
		if err != nil || root != thread.Cwd {
			return LocalCodexSubmission{}, errors.New("DESKTOP_CODEX_WORKSPACE_INVALID")
		}
		if _, err := run.client.Resume(ctx, threadID, root, model); err != nil {
			return LocalCodexSubmission{}, err
		}
		images, err := resolveLocalCodexImagePaths(run.home, imageIDs)
		if err != nil {
			return LocalCodexSubmission{}, err
		}
		d.performance.noteSubmitStarted(threadID, time.Now())
		turn, uncertain, err := run.client.StartTurnWithClientID(
			ctx, threadID, model, effort, prompt, clientUserMessageID, approvalPolicy, images...,
		)
		if err != nil {
			d.performance.noteSubmitFailed(threadID)
			return LocalCodexSubmission{}, err
		}
		submission := LocalCodexSubmission{
			State: "accepted", ThreadID: threadID, ClientUserMessageID: clientUserMessageID,
		}
		if uncertain {
			submission.State = "uncertain"
		} else {
			submission.Turn = &turn
		}
		return submission, nil
	})
}

func (d *Desktop) InterruptLocalCodexTurn(ctx context.Context, threadID, turnID string) error {
	_, err := withLocalCodex(d, ctx, false, func(ctx context.Context, run *desktopLocalCodexRun) (struct{}, error) {
		return struct{}{}, run.client.Interrupt(ctx, threadID, turnID)
	})
	return err
}

func (d *Desktop) SteerLocalCodexTurn(
	ctx context.Context,
	threadID, turnID, prompt, clientUserMessageID string,
	imageIDs []string,
) (LocalCodexSubmission, error) {
	return withLocalCodexSubmission(d, ctx, func(ctx context.Context, run *desktopLocalCodexRun) (LocalCodexSubmission, error) {
		end, err := d.beginLocalCodexSubmit(run)
		if err != nil {
			return LocalCodexSubmission{}, err
		}
		defer end()
		images, err := resolveLocalCodexImagePaths(run.home, imageIDs)
		if err != nil {
			return LocalCodexSubmission{}, err
		}
		d.performance.noteSubmitStarted(threadID, time.Now())
		uncertain, err := run.client.SteerWithClientID(
			ctx, threadID, turnID, prompt, clientUserMessageID, images...,
		)
		if err != nil {
			d.performance.noteSubmitFailed(threadID)
			return LocalCodexSubmission{}, err
		}
		state := "accepted"
		if uncertain {
			state = "uncertain"
		}
		return LocalCodexSubmission{
			State: state, ThreadID: threadID, ClientUserMessageID: clientUserMessageID,
		}, nil
	})
}

func (d *Desktop) ReviewLocalCodexChanges(
	ctx context.Context,
	threadID, model string,
) (LocalCodexTurn, error) {
	return withLocalCodex(d, ctx, false, func(ctx context.Context, run *desktopLocalCodexRun) (LocalCodexTurn, error) {
		end, err := d.beginLocalCodexSubmit(run)
		if err != nil {
			return LocalCodexTurn{}, err
		}
		defer end()
		thread, err := run.client.Read(ctx, threadID)
		if err != nil {
			return LocalCodexTurn{}, err
		}
		if thread.Status == "active" {
			return LocalCodexTurn{}, errLocalCodexBusy
		}
		root, err := d.localCodexWorkspacePath(thread.Cwd)
		if err != nil || root != thread.Cwd {
			return LocalCodexTurn{}, errors.New("DESKTOP_CODEX_WORKSPACE_INVALID")
		}
		if _, err := run.client.Resume(ctx, threadID, root, model); err != nil {
			return LocalCodexTurn{}, err
		}
		d.performance.noteSubmitStarted(threadID, time.Now())
		turn, err := run.client.Review(ctx, threadID)
		if err != nil {
			d.performance.noteSubmitFailed(threadID)
		}
		return turn, err
	})
}

func (d *Desktop) ReconcileLocalCodexSubmission(
	ctx context.Context,
	threadID, clientUserMessageID string,
) (LocalCodexSubmissionResolution, error) {
	return withLocalCodex(d, ctx, false, func(ctx context.Context, run *desktopLocalCodexRun) (LocalCodexSubmissionResolution, error) {
		return run.client.ReconcileSubmission(ctx, threadID, clientUserMessageID)
	})
}

func (d *Desktop) RenameLocalCodexThread(ctx context.Context, threadID, name string) error {
	_, err := withLocalCodex(d, ctx, false, func(ctx context.Context, run *desktopLocalCodexRun) (struct{}, error) {
		return struct{}{}, run.client.Rename(ctx, threadID, name)
	})
	return err
}

func (d *Desktop) DeleteLocalCodexThread(ctx context.Context, threadID string) error {
	_, err := withLocalCodex(d, ctx, false, func(ctx context.Context, run *desktopLocalCodexRun) (struct{}, error) {
		return struct{}{}, run.client.Delete(ctx, threadID)
	})
	return err
}

func (d *Desktop) ListLocalCodexApprovals(ctx context.Context, threadID string) ([]LocalCodexApproval, error) {
	return withLocalCodex(d, ctx, false, func(_ context.Context, run *desktopLocalCodexRun) ([]LocalCodexApproval, error) {
		if !validUUID(threadID) {
			return nil, errLocalCodexRequest
		}
		return run.client.PendingApprovals(threadID), nil
	})
}

func (d *Desktop) RespondLocalCodexApproval(ctx context.Context, threadID, approvalID string, accept bool) error {
	_, err := withLocalCodex(d, ctx, false, func(ctx context.Context, run *desktopLocalCodexRun) (struct{}, error) {
		return struct{}{}, run.client.Approve(ctx, threadID, approvalID, accept)
	})
	return err
}

func (d *Desktop) ListLocalCodexQuestions(ctx context.Context, threadID string) ([]LocalCodexQuestionRequest, error) {
	return withLocalCodex(d, ctx, false, func(_ context.Context, run *desktopLocalCodexRun) ([]LocalCodexQuestionRequest, error) {
		if !validUUID(threadID) {
			return nil, errLocalCodexRequest
		}
		return run.client.PendingQuestions(threadID), nil
	})
}

func (d *Desktop) RespondLocalCodexQuestions(
	ctx context.Context,
	threadID, turnID, requestID string,
	answers []LocalCodexQuestionAnswer,
) error {
	_, err := withLocalCodex(d, ctx, false, func(ctx context.Context, run *desktopLocalCodexRun) (struct{}, error) {
		return struct{}{}, run.client.AnswerQuestions(ctx, threadID, turnID, requestID, answers)
	})
	return err
}
