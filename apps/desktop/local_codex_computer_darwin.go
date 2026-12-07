//go:build darwin

package main

import (
	"context"
	"encoding/base64"
	"errors"
	"sync"
	"time"
)

const (
	localComputerGrantLifetime   = 5 * time.Minute
	computerControlPickerTimeout = 2 * time.Minute
)

type localCodexComputerPlatform = computerPlatform

type localCodexComputerDarwin struct {
	computer *localCodexComputer
	platform computerPlatform
	gate     computerExecutorGate

	mu            sync.Mutex
	closed        bool
	grant         *localCodexWindowGrant
	terminalScope localCodexComputerScope
	terminal      LocalCodexComputerStatus
}

type localCodexWindowGrant struct {
	scope     localCodexComputerScope
	ctx       context.Context
	cancel    context.CancelFunc
	selection m1bComputerSelection
	executor  computerProductExecutor
	label     string
	timer     *time.Timer
	work      chan struct{}
	retiring  bool
	done      chan struct{}
}

func (d *Desktop) newLocalCodexComputer(run *desktopLocalCodexRun) *localCodexComputer {
	platform := d.localCodex.computerPlatform
	if platform == nil {
		platform = darwinComputerPlatform{desktop: d, requirePermission: true}
	}
	computer := &localCodexComputer{
		desktop: d, run: run, token: base64.RawURLEncoding.EncodeToString(randomLoginBytes()),
		available: platform.driverEligible,
	}
	computer.session = &localCodexComputerDarwin{computer: computer, platform: platform}
	return computer
}

func (s *localCodexComputerDarwin) status(thread string) LocalCodexComputerStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	status, _ := s.statusLocked(thread)
	return status
}

func (s *localCodexComputerDarwin) review(scope localCodexComputerScope) (LocalCodexComputerStatus, string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	status, selectionID := s.statusLocked(scope.thread)
	if status.TurnID != scope.turn {
		return LocalCodexComputerStatus{State: "idle"}, ""
	}
	return status, selectionID
}

func (s *localCodexComputerDarwin) risk(scope localCodexComputerScope, item localCodexComputerItem) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	grant := s.grant
	if grant == nil || grant.scope != scope || grant.retiring || grant.ctx.Err() != nil {
		return ""
	}
	reviewer, ok := grant.executor.(interface {
		computerActionRisk(m1bComputerAct) string
	})
	if !ok {
		return ""
	}
	return reviewer.computerActionRisk(item.act)
}

func (s *localCodexComputerDarwin) statusLocked(thread string) (LocalCodexComputerStatus, string) {
	grant := s.grant
	if grant != nil && grant.scope.thread == thread && !grant.retiring && grant.ctx.Err() == nil {
		if grant.executor == nil {
			return LocalCodexComputerStatus{State: "selecting", TurnID: grant.scope.turn}, ""
		}
		if time.Now().Before(grant.selection.ExpiresAt) {
			return LocalCodexComputerStatus{
				State: "active", TurnID: grant.scope.turn, Target: grant.label,
				ExpiresAt: grant.selection.ExpiresAt.UTC().Format(time.RFC3339Nano),
			}, grant.selection.SelectionID
		}
	}
	if s.terminalScope.thread == thread {
		return s.terminal, ""
	}
	return LocalCodexComputerStatus{State: "idle"}, ""
}

func (s *localCodexComputerDarwin) publishLocked(scope localCodexComputerScope) {
	status, selectionID := s.statusLocked(scope.thread)
	s.computer.desktop.setComputerEmergencyShortcuts("", selectionID)
	if s.computer.run.ctx.Err() == nil {
		s.computer.desktop.emitLocalCodexEvent(s.computer.run, LocalCodexEvent{
			Kind: "computerStatus", ThreadID: scope.thread, TurnID: scope.turn, Computer: &status,
		})
	}
}

func (s *localCodexComputerDarwin) prepare(caller, turnCtx context.Context, scope localCodexComputerScope, item localCodexComputerItem) (string, error) {
	s.mu.Lock()
	if s.closed || caller.Err() != nil || turnCtx.Err() != nil || !s.computer.authorized() {
		s.mu.Unlock()
		return "", errComputerCanceled
	}
	if grant := s.grant; grant != nil {
		if grant.scope == scope && !grant.retiring && grant.ctx.Err() == nil && grant.executor != nil &&
			grant.selection.SelectionID == item.selectionID && time.Now().Before(grant.selection.ExpiresAt) {
			s.mu.Unlock()
			return item.selectionID, nil
		}
		s.mu.Unlock()
		return "", errComputerBusy
	}
	if item.tool != "computer_observe" || item.selectionID != "" || (s.terminalScope == scope && s.terminal.State == "stopped") {
		s.mu.Unlock()
		return "", errComputerCanceled
	}
	grantCtx, cancel := context.WithCancel(turnCtx)
	grant := &localCodexWindowGrant{scope: scope, ctx: grantCtx, cancel: cancel, work: make(chan struct{}), done: make(chan struct{}),
		selection: m1bComputerSelection{
			OwnerID: s.computer.run.lease.id, LinkID: s.computer.run.id, ConversationID: scope.thread,
			RuntimeGeneration: s.computer.run.id, TurnID: scope.turn,
			SessionID: newLocalRootID(), SelectionID: newLocalRootID(),
		},
	}
	s.grant = grant
	s.terminalScope, s.terminal = localCodexComputerScope{}, LocalCodexComputerStatus{}
	s.publishLocked(scope)
	s.mu.Unlock()

	pickCtx, stopPick := context.WithTimeout(grantCtx, computerControlPickerTimeout)
	stopCaller := context.AfterFunc(caller, stopPick)
	defer stopCaller()
	defer stopPick()
	target, err := s.platform.pickTarget(pickCtx, s.computer.desktop)
	var executor computerProductExecutor
	label := sanitizeComputerDisplayText(target.Label, 323)
	selection := grant.selection
	selection.ExpiresAt = time.Now().Add(localComputerGrantLifetime)
	if err == nil && pickCtx.Err() == nil && caller.Err() == nil {
		if target.validate() != nil || target.BundleID == desktopBundleIdentifier || label == "" || !validComputerSelection(selection) {
			err = errComputerUnavailable
		} else {
			executor, err = s.platform.newExecutor(pickCtx, s.computer.desktop, target, selection)
			if err == nil && (executor == nil || !sameComputerBinding(executor.selection(), selection)) {
				err = errComputerUnavailable
			}
		}
	}

	s.mu.Lock()
	if err == nil && !grant.retiring && pickCtx.Err() == nil && caller.Err() == nil && s.computer.authorized() && executor != nil {
		grant.selection, grant.executor, grant.label = selection, executor, label
		s.gate.install(executor)
		grant.timer = time.AfterFunc(time.Until(selection.ExpiresAt), func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			if s.grant == grant {
				s.retireLocked(grant, "COMPUTER_GRANT_EXPIRED", false)
			}
		})
		close(grant.work)
		grant.work = nil
		s.publishLocked(scope)
		s.mu.Unlock()
		return selection.SelectionID, nil
	}
	resultErr := errComputerUnavailable
	switch {
	case grant.retiring || pickCtx.Err() != nil || caller.Err() != nil || !s.computer.authorized() || errors.Is(err, errComputerPickerCanceled):
		resultErr = errComputerCanceled
	case errors.Is(err, errLocalComputerPermission):
		resultErr = errLocalComputerPermission
	}
	// The retiring goroutine owns the provisional executor as well. Nothing
	// can be selected again until the picker and that executor have exited.
	grant.executor = executor
	s.retireLocked(grant, resultErr.Error(), false)
	close(grant.work)
	grant.work = nil
	s.mu.Unlock()
	return "", resultErr
}

func (s *localCodexComputerDarwin) execute(ctx context.Context, scope localCodexComputerScope, callID string, item localCodexComputerItem) m1bComputerResult {
	s.mu.Lock()
	grant := s.grant
	if grant == nil || grant.retiring || grant.scope != scope || grant.executor == nil ||
		grant.selection.SelectionID != item.selectionID || grant.ctx.Err() != nil || ctx.Err() != nil ||
		!time.Now().Before(grant.selection.ExpiresAt) || !s.computer.authorized() {
		s.mu.Unlock()
		return m1bComputerFailure("COMPUTER_ACCESS_DENIED")
	}
	if grant.work != nil {
		s.mu.Unlock()
		return m1bComputerFailure("DEVICE_BUSY")
	}
	limit := m1bComputerMaxWork
	if item.tool != "computer_observe" {
		limit = time.Duration(item.act.TimeoutMS) * time.Millisecond
	}
	deadline := time.Now().Add(limit)
	if grant.selection.ExpiresAt.Before(deadline) {
		deadline = grant.selection.ExpiresAt
	}
	workCtx, cancel := context.WithDeadline(grant.ctx, deadline)
	stopCaller := context.AfterFunc(ctx, cancel)
	grant.work = make(chan struct{})
	s.mu.Unlock()
	defer cancel()
	defer stopCaller()

	var result m1bComputerResult
	if item.tool == "computer_observe" {
		result = s.gate.observe(workCtx, grant.selection)
	} else {
		result = s.gate.act(workCtx, grant.selection, callID, item.act)
	}
	code := result.failure
	if result.kind == "act" {
		code = result.act.Error
	}
	// An access failure has more than one cause. Show the permission guide
	// only after the same signed executor reports Accessibility is missing.
	if code == computerExecutorAccessDenied && workCtx.Err() == nil {
		status := s.gate.status(workCtx, grant.selection)
		if status.kind == "status" && status.status.Permissions.Accessibility == "missing" {
			code, result = localComputerPermissionRequired, m1bComputerFailure(localComputerPermissionRequired)
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	close(grant.work)
	grant.work = nil
	if grant.retiring || grant.ctx.Err() != nil || !time.Now().Before(grant.selection.ExpiresAt) || !s.computer.authorized() {
		if result.kind == "act" && (result.act.OK || result.act.Error == computerExecutorUncertain) {
			return m1bComputerFailure(computerExecutorUncertain)
		}
		return m1bComputerFailure("COMPUTER_CANCELED")
	}
	switch code {
	case localComputerPermissionRequired, computerExecutorUnavailable, computerExecutorTargetChanged,
		computerExecutorUncertain, computerExecutorActionFailed:
		s.retireLocked(grant, code, false)
	}
	return result
}

func (s *localCodexComputerDarwin) stop(scope localCodexComputerScope, user bool) <-chan struct{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.grant == nil || s.grant.scope != scope {
		return nil
	}
	return s.retireLocked(s.grant, "", user)
}

func (s *localCodexComputerDarwin) retireLocked(grant *localCodexWindowGrant, code string, user bool) <-chan struct{} {
	if grant.retiring {
		return grant.done
	}
	grant.retiring = true
	grant.cancel()
	if grant.timer != nil {
		grant.timer.Stop()
	}
	if grant.executor != nil {
		s.gate.closeInputIf(grant.executor)
	}
	work := grant.work
	// Update the shortcut before driver cleanup. It cannot close a later grant.
	s.publishLocked(grant.scope)
	go func() {
		if work != nil {
			<-work
		}
		if grant.executor != nil {
			grant.executor.invalidate(grant.selection)
			_ = grant.executor.close()
			s.gate.detachIf(grant.executor)
		}
		if code != "" && grant.executor != nil {
			if client := s.computer.client.Load(); localCodexClientAlive(client) {
				client.cancelComputerApprovals(grant.scope, grant.selection.SelectionID)
			}
		}
		s.mu.Lock()
		s.grant = nil
		s.terminalScope, s.terminal = grant.scope, LocalCodexComputerStatus{State: "idle"}
		if user {
			s.terminal = LocalCodexComputerStatus{State: "stopped", TurnID: grant.scope.turn}
		} else if code != "" {
			s.terminal = LocalCodexComputerStatus{State: "error", TurnID: grant.scope.turn, Error: code}
		}
		s.publishLocked(grant.scope)
		close(grant.done)
		s.mu.Unlock()
	}()
	return grant.done
}

func (s *localCodexComputerDarwin) busy() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.grant != nil
}

func (s *localCodexComputerDarwin) closeAdmission() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed = true
	if s.grant != nil {
		s.retireLocked(s.grant, "", false)
	}
}

func (s *localCodexComputerDarwin) close() {
	s.closeAdmission()
	s.mu.Lock()
	grant := s.grant
	s.mu.Unlock()
	if grant != nil {
		<-grant.done
	}
}

func (d *Desktop) emergencyStopLocalCodexComputer(selectionID string) {
	state := &d.localCodex
	state.mu.Lock()
	run := state.run
	if run == nil || !localCodexClientAlive(run.client) || run.computer == nil {
		state.mu.Unlock()
		return
	}
	client, computer := run.client, run.computer
	state.mu.Unlock()
	session := computer.session.(*localCodexComputerDarwin)
	session.mu.Lock()
	grant := session.grant
	if grant == nil || grant.retiring || (selectionID != "" && grant.selection.SelectionID != selectionID) {
		session.mu.Unlock()
		return
	}
	session.retireLocked(grant, "", true)
	session.mu.Unlock()
	client.revokeComputer(grant.scope)
}
