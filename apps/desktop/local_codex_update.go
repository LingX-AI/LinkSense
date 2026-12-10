package main

import (
	"context"
	"encoding/json"
	"errors"
)

var errLocalCodexBusy = errors.New("DESKTOP_CODEX_BUSY")

type localCodexTurnExecution struct {
	requestID       uint64
	turnID          string
	computerCtx     context.Context
	cancelComputer  context.CancelFunc
	remoteCommandID string
}

type localCodexSubmissionExecution struct {
	clientUserMessageID string
	threadID            string
	turnID              string
	requestID           uint64
	accepted            bool
	observed            bool
	remote              bool
}

// Replies are correlated even after the IPC caller timed out. A sent start
// remains reserved until Codex rejects it, completes it, or exits.
func (c *localCodexClient) noteTurnReplyLocked(id uint64, message localCodexRPCFrame) (becameIdle bool) {
	for thread, execution := range c.activeTurns {
		if execution.requestID != id || execution.turnID != "" {
			continue
		}
		if len(message.Error) > 0 {
			delete(c.activeTurns, thread)
			return len(c.activeTurns) == 0
		} else {
			var response struct{ Turn localCodexTurnWire }
			if json.Unmarshal(message.Result, &response) == nil && validLocalCodexOpaque(response.Turn.ID, 256) {
				c.bindTurnLocked(thread, response.Turn.ID)
			}
		}
		return false
	}
	return false
}

func (c *localCodexClient) noteSubmissionReplyLocked(id uint64, message localCodexRPCFrame) {
	for clientID, submission := range c.submissions {
		if submission.requestID != id {
			continue
		}
		if len(message.Error) > 0 {
			delete(c.submissions, clientID)
			return
		}
		var response struct {
			Turn   localCodexTurnWire
			TurnID string
		}
		if json.Unmarshal(message.Result, &response) == nil {
			if validLocalCodexOpaque(response.Turn.ID, 256) {
				submission.turnID = response.Turn.ID
			} else if validLocalCodexOpaque(response.TurnID, 256) {
				submission.turnID = response.TurnID
			}
		}
		submission.accepted = true
		c.submissions[clientID] = submission
		return
	}
}

func (c *localCodexClient) finishSubmission(clientUserMessageID string) {
	c.mu.Lock()
	delete(c.submissions, clientUserMessageID)
	c.mu.Unlock()
}

func (c *localCodexClient) bindTurnLocked(thread, turn string) {
	execution, ok := c.activeTurns[thread]
	if !ok || execution.turnID != "" {
		return
	}
	execution.turnID = turn
	if execution.remoteCommandID == "" && c.computer != nil && validUUID(turn) {
		execution.computerCtx, execution.cancelComputer = context.WithCancel(c.computer.run.ctx)
	}
	c.activeTurns[thread] = execution
}

func (d *Desktop) beginLocalCodexSubmit(run *desktopLocalCodexRun) (func(), error) {
	return d.beginLocalCodexMutation(run, false)
}

func (d *Desktop) beginLocalCodexMutation(run *desktopLocalCodexRun, artifactSave bool) (func(), error) {
	state := &d.localCodex
	state.mu.Lock()
	if state.updateLease != nil || state.submitting || state.artifactSaving {
		state.mu.Unlock()
		return nil, errLocalCodexBusy
	}
	if state.closed || state.run != run || run.ctx.Err() != nil || !localCodexClientAlive(run.client) ||
		(artifactSave && (d.quitting.Load() || !d.localCodexAuthorized(run.lease))) {
		state.mu.Unlock()
		return nil, errLocalCodexUnavailable
	}
	state.submitting = true
	state.artifactSaving = artifactSave
	state.mu.Unlock()
	d.scheduleLocalCodexActivitySync()
	return func() {
		state.mu.Lock()
		if artifactSave {
			state.artifactSaving = false
		}
		if state.run == run {
			state.submitting = false
		}
		state.mu.Unlock()
		d.scheduleLocalCodexActivitySync()
	}, nil
}

func (d *Desktop) acquireLocalCodexUpdate(ctx context.Context) (updateLease, error) {
	state := &d.localCodex
	state.mu.Lock()
	defer state.mu.Unlock()
	if ctx.Err() != nil || state.closed {
		return nil, errUpdateAdmissionUnavailable
	}
	if state.updateLease != nil || state.submitting || state.artifactSaving || state.artifactEditorState != artifactEditorClean {
		return nil, errUpdateAdmissionBusy
	}
	if run := state.run; run != nil {
		// Startup and exit are busy until the owning host finishes.
		if run.ctx.Err() != nil || !localCodexClientAlive(run.client) {
			return nil, errUpdateAdmissionBusy
		}
		run.client.mu.Lock()
		busy := len(run.client.activeTurns) != 0
		run.client.mu.Unlock()
		if busy || (run.computer != nil && run.computer.session.busy()) {
			return nil, errUpdateAdmissionBusy
		}
	}
	lease := &localCodexUpdateLease{state: state}
	state.updateLease = lease
	return lease, nil
}

type localCodexUpdateLease struct {
	state *desktopLocalCodex
}

func (lease *localCodexUpdateLease) release() {
	lease.state.mu.Lock()
	defer lease.state.mu.Unlock()
	if lease.state.updateLease == lease {
		lease.state.updateLease = nil
	}
}
