package main

import (
	"context"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/preferences"
)

const (
	localCodexPathPreference = "desktop.localCodexPath"
	localCodexDirectory      = "local-codex"
)

var desktopLocalCodexEvent = mygo.NewEvent[DesktopLocalCodexEvent]("desktop:local-codex")

type DesktopLocalCodexEvent struct {
	OwnerID   string          `json:"ownerId"`
	RuntimeID string          `json:"runtimeId"`
	Event     LocalCodexEvent `json:"event"`
}

type LocalCodexWorkspace struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type LocalCodexTask struct {
	Thread LocalCodexThread `json:"thread"`
	Turn   LocalCodexTurn   `json:"turn"`
}

type desktopLocalCodex struct {
	checkMu          sync.Mutex
	mu               sync.Mutex
	run              *desktopLocalCodexRun
	status           LocalCodexStatus
	lease            accountLease
	closed           bool
	submitting       bool
	updateHeld       bool
	computerPlatform localCodexComputerPlatform
	searchDirs       []string // nil uses the host's search directories
}

type desktopLocalCodexRun struct {
	id       string
	lease    accountLease
	ctx      context.Context
	cancel   context.CancelFunc
	done     chan struct{}
	client   *localCodexClient
	computer *localCodexComputer

	// The workspace grant is local to this runtime and sign-in. Continue
	// uses the directory already recorded in the account's native thread.
	workspaceID   string
	workspacePath string
}

func (d *Desktop) localCodexAuthorized(lease accountLease) bool {
	return d.localCodexLeaseAuthorized(lease, false)
}

func (d *Desktop) localCodexLeaseAuthorized(lease accountLease, allowOffline bool) bool {
	return d.session != nil && !d.session.signOutPending.Load() && d.account.matchesLocal(lease, allowOffline)
}

func (d *Desktop) checkLocalCodexCaller(ctx context.Context) error {
	if runtime.GOOS != "darwin" || !d.desktopWorkbench || d.session == nil || d.dataRoot == "" {
		return errLocalCodexUnavailable
	}
	return d.checkCaller(ctx)
}

func (d *Desktop) localCodexOwner(ctx context.Context, allowOffline bool) (accountLease, error) {
	if err := d.checkLocalCodexCaller(ctx); err != nil {
		return accountLease{}, err
	}
	lease, ok := d.account.localLease(allowOffline)
	if !ok || !d.localCodexLeaseAuthorized(lease, allowOffline) {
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
	}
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
	if state.updateHeld {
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
	if state.closed || !d.localCodexLeaseAuthorized(lease, true) {
		state.mu.Unlock()
		cancel()
		return LocalCodexStatus{}, errAccountRequired
	}
	if state.updateHeld {
		state.mu.Unlock()
		cancel()
		return LocalCodexStatus{}, errLocalCodexBusy
	}
	state.run, state.lease = run, lease
	searchDirs := state.searchDirs
	state.mu.Unlock()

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
		root := filepath.Join(d.dataRoot, localCodexDirectory)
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
			home := filepath.Join(root, serverCredentialKey(d.server, lease.id))
			client, startErr = startLocalCodex(startup, executable, home, d.dataRoot, relayURL, relayToken,
				func(event LocalCodexEvent) { d.emitLocalCodexEvent(run, event) }, run.computer)
		}
		if startErr != nil {
			status.State = LocalCodexUnavailable
		}
	}
	state.mu.Lock()
	valid := !state.closed && runCtx.Err() == nil && startup.Err() == nil && d.localCodexLeaseAuthorized(lease, true)
	if valid && status.State == LocalCodexReady && client != nil && localCodexClientAlive(client) {
		run.client = client
		status.RuntimeID = run.id
		state.status = status
		state.mu.Unlock()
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
		if !ok || current.generation != run.lease.generation || d.session.signOutPending.Load() {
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
	state.status.State = LocalCodexUnavailable
	state.status.RuntimeID = ""
	d.emitLocalCodexEvent(run, LocalCodexEvent{Kind: "runtimeClosed"})
	close(run.done)
	state.mu.Unlock()
}

func (d *Desktop) emitLocalCodexEvent(run *desktopLocalCodexRun, event LocalCodexEvent) {
	if event.Kind != "runtimeClosed" && (run.lease.offline || run.ctx.Err() != nil) {
		return
	}
	win := d.mainWindow()
	if win == nil || win.IsDestroyed() {
		return
	}
	_ = d.account.withLocalLease(run.lease, true, func() error {
		if d.session.signOutPending.Load() {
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
	if run.ctx.Err() != nil {
		return zero, errLocalCodexUnavailable
	}
	result, err := call(callCtx, run)
	if callerErr := d.checkCaller(ctx); callerErr != nil {
		return zero, callerErr
	}
	if !d.localCodexLeaseAuthorized(lease, allowOffline) {
		return zero, errAccountRequired
	}
	if run.ctx.Err() != nil {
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
	dataRoot, err := filepath.EvalSymlinks(d.dataRoot)
	if err != nil || localPathWithin(dataRoot, canonical) || localPathWithin(canonical, dataRoot) {
		return "", invalid
	}
	return canonical, nil
}

func (d *Desktop) ListLocalCodexThreads(ctx context.Context, cursor string) (LocalCodexThreadPage, error) {
	return withLocalCodex(d, ctx, true, func(ctx context.Context, run *desktopLocalCodexRun) (LocalCodexThreadPage, error) {
		return run.client.List(ctx, cursor)
	})
}

func (d *Desktop) ReadLocalCodexThread(ctx context.Context, threadID string) (LocalCodexThread, error) {
	return withLocalCodex(d, ctx, true, func(ctx context.Context, run *desktopLocalCodexRun) (LocalCodexThread, error) {
		return run.client.Read(ctx, threadID)
	})
}

func (d *Desktop) ReadLocalCodexHistory(ctx context.Context, threadID, cursor string) (LocalCodexTurnPage, error) {
	return withLocalCodex(d, ctx, true, func(ctx context.Context, run *desktopLocalCodexRun) (LocalCodexTurnPage, error) {
		return run.client.History(ctx, threadID, cursor)
	})
}

func (d *Desktop) StartLocalCodexTask(ctx context.Context, workspaceID, model, effort, prompt string) (LocalCodexTask, error) {
	return withLocalCodex(d, ctx, false, func(ctx context.Context, run *desktopLocalCodexRun) (LocalCodexTask, error) {
		end, err := d.beginLocalCodexSubmit(run)
		if err != nil {
			return LocalCodexTask{}, err
		}
		defer end()
		d.localCodex.mu.Lock()
		id, path := run.workspaceID, run.workspacePath
		d.localCodex.mu.Unlock()
		root, err := d.localCodexWorkspacePath(path)
		if workspaceID == "" || workspaceID != id || err != nil || root != path {
			return LocalCodexTask{}, errors.New("DESKTOP_CODEX_WORKSPACE_INVALID")
		}
		thread, err := run.client.Create(ctx, root, model)
		if err != nil {
			return LocalCodexTask{}, err
		}
		turn, err := run.client.StartTurn(ctx, thread.ID, model, effort, prompt)
		return LocalCodexTask{Thread: thread, Turn: turn}, err
	})
}

func (d *Desktop) ContinueLocalCodexTask(ctx context.Context, threadID, model, effort, prompt string) (LocalCodexTurn, error) {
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
		return run.client.StartTurn(ctx, threadID, model, effort, prompt)
	})
}

func (d *Desktop) InterruptLocalCodexTurn(ctx context.Context, threadID, turnID string) error {
	_, err := withLocalCodex(d, ctx, false, func(ctx context.Context, run *desktopLocalCodexRun) (struct{}, error) {
		return struct{}{}, run.client.Interrupt(ctx, threadID, turnID)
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
