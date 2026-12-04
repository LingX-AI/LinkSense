package main

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
)

var errLocalCodexBusy = errors.New("DESKTOP_CODEX_BUSY")

type localCodexTurnExecution struct {
	requestID      uint64
	turnID         string
	computerCtx    context.Context
	cancelComputer context.CancelFunc
}

// Replies are correlated even after the IPC caller timed out. A sent start
// remains reserved until Codex rejects it, completes it, or exits.
func (c *localCodexClient) noteTurnReplyLocked(id uint64, message localCodexRPCFrame) {
	for thread, execution := range c.activeTurns {
		if execution.requestID != id || execution.turnID != "" {
			continue
		}
		if len(message.Error) > 0 {
			delete(c.activeTurns, thread)
		} else {
			var response struct{ Turn localCodexTurnWire }
			if json.Unmarshal(message.Result, &response) == nil && validLocalCodexOpaque(response.Turn.ID, 256) {
				c.bindTurnLocked(thread, response.Turn.ID)
			}
		}
		return
	}
}

func (c *localCodexClient) bindTurnLocked(thread, turn string) {
	execution, ok := c.activeTurns[thread]
	if !ok || execution.turnID != "" {
		return
	}
	execution.turnID = turn
	if c.computer != nil && validUUID(turn) {
		execution.computerCtx, execution.cancelComputer = context.WithCancel(c.computer.run.ctx)
	}
	c.activeTurns[thread] = execution
}

func (d *Desktop) beginLocalCodexSubmit(run *desktopLocalCodexRun) (func(), error) {
	state := &d.localCodex
	state.mu.Lock()
	defer state.mu.Unlock()
	if state.updateHeld || state.submitting {
		return nil, errLocalCodexBusy
	}
	if state.closed || state.run != run || run.ctx.Err() != nil || !localCodexClientAlive(run.client) {
		return nil, errLocalCodexUnavailable
	}
	state.submitting = true
	return func() {
		state.mu.Lock()
		state.submitting = false
		state.mu.Unlock()
	}, nil
}

func (d *Desktop) acquireLocalCodexUpdate(ctx context.Context) (updateLease, error) {
	state := &d.localCodex
	state.mu.Lock()
	defer state.mu.Unlock()
	if ctx.Err() != nil || state.closed {
		return nil, errUpdateAdmissionUnavailable
	}
	if state.updateHeld || state.submitting {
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
	state.updateHeld = true
	return &localCodexUpdateLease{state: state}, nil
}

type localCodexUpdateLease struct {
	state *desktopLocalCodex
	once  sync.Once
}

func (lease *localCodexUpdateLease) release() {
	lease.once.Do(func() {
		lease.state.mu.Lock()
		lease.state.updateHeld = false
		lease.state.mu.Unlock()
	})
}
