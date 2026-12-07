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
	go d.syncLocalCodexKeepRunning()
}

func (d *Desktop) syncLocalCodexKeepRunning() {
	state := &d.localCodex
	state.activityMu.Lock()
	defer state.activityMu.Unlock()
	active := d.localCodexHasActiveWork()
	state.mu.Lock()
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
		state.keepRunning = release
		state.mu.Unlock()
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
	state.activityMu.Lock()
	state.mu.Lock()
	release := state.keepRunning
	state.keepRunning = nil
	state.mu.Unlock()
	if release != nil {
		release()
	}
	state.activityMu.Unlock()
}

func (d *Desktop) stopLocalCodexComputerForPowerEvent() {
	go func() {
		state := &d.localCodex
		state.mu.Lock()
		run := state.run
		state.mu.Unlock()
		if run == nil || run.client == nil {
			return
		}
		run.client.mu.Lock()
		scopes := make([]localCodexComputerScope, 0, len(run.client.activeTurns))
		for threadID, execution := range run.client.activeTurns {
			if execution.turnID != "" && execution.cancelComputer != nil {
				scopes = append(scopes, localCodexComputerScope{thread: threadID, turn: execution.turnID})
			}
		}
		run.client.mu.Unlock()
		for _, scope := range scopes {
			run.client.revokeComputer(scope)
		}
		d.syncLocalCodexKeepRunning()
	}()
}

func (d *Desktop) refreshLocalCodexAfterPowerEvent() {
	go func() {
		lease, ok := d.account.localLease(true)
		if !ok || !d.localCodexLeaseAuthorized(lease, true) {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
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
		d.syncLocalCodexKeepRunning()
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
	state.mu.Unlock()
	if run == nil || run.client == nil || run.lease.generation != lease.generation || run.computer == nil {
		return
	}
	run.client.mu.Lock()
	scopes := make([]localCodexComputerScope, 0, len(run.client.activeTurns))
	for threadID, execution := range run.client.activeTurns {
		if execution.turnID != "" {
			scopes = append(scopes, localCodexComputerScope{thread: threadID, turn: execution.turnID})
		}
	}
	run.client.mu.Unlock()
	for _, scope := range scopes {
		status := run.computer.session.status(scope.thread)
		d.emitLocalCodexEvent(run, LocalCodexEvent{
			Kind: "computerStatus", ThreadID: scope.thread, TurnID: scope.turn, Computer: &status,
		})
	}
}
