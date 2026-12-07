package main

import (
	"context"
	"time"

	"github.com/egoist/mygo"
)

const localCodexKeepRunningReason = "Running a local LinkSense task"

var desktopLocalCodexStatusChanged = mygo.NewEvent[DesktopLocalCodexStatus]("desktop:local-codex-status")

type DesktopLocalCodexStatus struct {
	OwnerID string           `json:"ownerId"`
	Status  LocalCodexStatus `json:"status"`
}

func (d *Desktop) installLocalCodexPowerLifecycle() {
	mygo.Power.OnSuspend(d.stopLocalCodexComputerForPowerEvent)
	mygo.Power.OnLockScreen(d.stopLocalCodexComputerForPowerEvent)
	mygo.Power.OnResume(d.refreshLocalCodexAfterPowerEvent)
	mygo.Power.OnUnlockScreen(d.refreshLocalCodexAfterPowerEvent)
}

func (d *Desktop) scheduleLocalCodexActivitySync() {
	state := &d.localCodex
	dispatch := state.dispatchActivity
	if dispatch == nil {
		if !mygo.App.IsReady() {
			return
		}
		dispatch = mygo.App.WhenReady
	}
	if state.activityScheduled.CompareAndSwap(false, true) {
		dispatch(func() {
			// A concurrent transition can enqueue the next reconciliation while
			// this one is reading the activity state.
			state.activityScheduled.Store(false)
			d.syncLocalCodexKeepRunning()
		})
	}
}

// MyGo serializes native power changes on the UI thread. Never hold a lock
// needed by the runtime or teardown across the native operation.
func (d *Desktop) syncLocalCodexKeepRunning() {
	state := &d.localCodex
	state.mu.Lock()
	generation := state.powerGeneration
	state.mu.Unlock()
	active := d.localCodexHasActiveWork()
	state.mu.Lock()
	if state.closed || generation != state.powerGeneration {
		state.mu.Unlock()
		return
	}
	switch {
	case active && state.keepRunning == nil:
		acquire := state.acquireKeepRunning
		state.mu.Unlock()
		if acquire == nil {
			acquire = func() func() {
				return mygo.Power.KeepRunning(localCodexKeepRunningReason)
			}
		}
		release := acquire()
		state.mu.Lock()
		if !state.closed && generation == state.powerGeneration && state.keepRunning == nil {
			state.keepRunning = release
			release = nil
		}
		state.mu.Unlock()
		if release != nil {
			release()
		}
	case !active && state.keepRunning != nil:
		release := state.keepRunning
		state.keepRunning = nil
		state.mu.Unlock()
		release()
	default:
		state.mu.Unlock()
	}
}

func (d *Desktop) releaseLocalCodexKeepRunning() {
	state := &d.localCodex
	state.mu.Lock()
	state.powerGeneration++
	release := state.keepRunning
	state.keepRunning = nil
	state.mu.Unlock()
	if release != nil {
		release()
	}
}

func (d *Desktop) stopLocalCodexComputerForPowerEvent() {
	state := &d.localCodex
	state.mu.Lock()
	run := state.run
	if run == nil || run.client == nil {
		state.mu.Unlock()
		return
	}
	client := run.client
	state.mu.Unlock()
	client.mu.Lock()
	scopes := make([]localCodexComputerScope, 0, len(client.activeTurns))
	for threadID, execution := range client.activeTurns {
		if execution.turnID != "" && execution.cancelComputer != nil {
			scopes = append(scopes, localCodexComputerScope{thread: threadID, turn: execution.turnID})
		}
	}
	client.mu.Unlock()
	for _, scope := range scopes {
		client.revokeComputerForPowerEvent(scope)
	}
	d.scheduleLocalCodexActivitySync()
}

func (d *Desktop) refreshLocalCodexAfterPowerEvent() {
	lease, ok := d.account.localLease(true)
	if !ok || !d.localCodexLeaseAuthorized(lease, true) {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(lease.sessionCtx, 15*time.Second)
		status, err := d.checkLocalCodex(ctx, lease, "")
		cancel()
		if err != nil {
			d.localCodex.mu.Lock()
			status = d.localCodex.status
			d.localCodex.mu.Unlock()
			if status.State == "" {
				status = LocalCodexStatus{
					State: LocalCodexUnavailable, MinimumVersion: localCodexMinimumVersion,
				}
			}
		}
		// These reads never prompt. They refresh macOS TCC state after an
		// unlock; unsupported platforms return their stable unavailable state.
		checkComputerPermission(ComputerPermissionAccessibility)
		checkComputerPermission(ComputerPermissionScreenRecording)
		d.emitLocalCodexStatus(lease, status)
		d.emitLocalCodexComputerStatuses(lease)
		d.scheduleLocalCodexActivitySync()
	}()
}

func (d *Desktop) emitLocalCodexStatus(lease accountLease, status LocalCodexStatus) {
	win := d.mainWindow()
	if win == nil || win.IsDestroyed() {
		return
	}
	_ = d.account.withLocalLease(lease, true, func() error {
		return desktopLocalCodexStatusChanged.Emit(win, DesktopLocalCodexStatus{
			OwnerID: lease.id,
			Status:  status,
		})
	})
}

func (d *Desktop) emitLocalCodexComputerStatuses(lease accountLease) {
	state := &d.localCodex
	state.mu.Lock()
	run := state.run
	if run == nil || run.client == nil || run.lease.generation != lease.generation || run.computer == nil {
		state.mu.Unlock()
		return
	}
	client, computer := run.client, run.computer
	state.mu.Unlock()
	client.mu.Lock()
	scopes := make([]localCodexComputerScope, 0, len(client.activeTurns))
	for threadID, execution := range client.activeTurns {
		if execution.turnID != "" {
			scopes = append(scopes, localCodexComputerScope{thread: threadID, turn: execution.turnID})
		}
	}
	client.mu.Unlock()
	for _, scope := range scopes {
		status := computer.session.status(scope.thread)
		d.emitLocalCodexEvent(run, LocalCodexEvent{
			Kind: "computerStatus", ThreadID: scope.thread, TurnID: scope.turn, Computer: &status,
		})
	}
}
