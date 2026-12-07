package main

import (
	"sync/atomic"
	"testing"

	"github.com/egoist/mygo"
)

func TestOrdinaryQuitConfirmsActiveLocalWork(t *testing.T) {
	previous := showActiveWorkQuitConfirmation
	previousLocale := desktopCurrentLocale
	t.Cleanup(func() {
		showActiveWorkQuitConfirmation = previous
		desktopCurrentLocale = previousLocale
	})
	desktopCurrentLocale = func() string { return "en-US" }
	client := &localCodexClient{
		activeTurns:   map[string]localCodexTurnExecution{"thread": {turnID: "turn"}},
		approvals:     map[string]localCodexPendingApproval{},
		computerItems: map[localCodexItemKey]localCodexComputerItem{},
	}
	desktop := &Desktop{}
	desktop.localCodex.run = &desktopLocalCodexRun{client: client}
	var calls atomic.Int32
	showActiveWorkQuitConfirmation = func(mygo.MessageOptions) (mygo.MessageResult, error) {
		calls.Add(1)
		return mygo.MessageResult{Button: 0}, nil
	}
	event := &mygo.QuitEvent{}
	desktop.beforeQuit(event)
	if !event.DefaultPrevented() || calls.Load() != 1 {
		t.Fatal("canceling the active-work dialog did not cancel quit")
	}
	showActiveWorkQuitConfirmation = func(mygo.MessageOptions) (mygo.MessageResult, error) {
		calls.Add(1)
		return mygo.MessageResult{Button: 1}, nil
	}
	event = &mygo.QuitEvent{}
	desktop.beforeQuit(event)
	if event.DefaultPrevented() || calls.Load() != 2 {
		t.Fatal("confirming the active-work dialog did not allow quit")
	}
}

func TestSessionEndAndConfirmedUpdateRestartSkipActiveWorkDialog(t *testing.T) {
	previous := showActiveWorkQuitConfirmation
	previousLocale := desktopCurrentLocale
	t.Cleanup(func() {
		showActiveWorkQuitConfirmation = previous
		desktopCurrentLocale = previousLocale
	})
	desktopCurrentLocale = func() string { return "en-US" }
	client := &localCodexClient{
		activeTurns:   map[string]localCodexTurnExecution{"thread": {turnID: "turn"}},
		approvals:     map[string]localCodexPendingApproval{},
		computerItems: map[localCodexItemKey]localCodexComputerItem{},
	}
	desktop := &Desktop{}
	desktop.localCodex.run = &desktopLocalCodexRun{client: client}
	var calls atomic.Int32
	showActiveWorkQuitConfirmation = func(mygo.MessageOptions) (mygo.MessageResult, error) {
		calls.Add(1)
		return mygo.MessageResult{}, nil
	}
	desktop.beforeQuit(&mygo.QuitEvent{SessionEnding: true})
	updates := newDesktopUpdates(desktop)
	updates.restarting = true
	desktop.updates = updates
	event := &mygo.QuitEvent{}
	desktop.beforeQuit(event)
	if calls.Load() != 0 || event.DefaultPrevented() {
		t.Fatal("session end or update restart opened the active-work dialog")
	}
}
