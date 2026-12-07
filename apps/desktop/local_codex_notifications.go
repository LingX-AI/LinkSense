package main

import (
	"context"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	"github.com/LingX-AI/linksense/apps/desktop/locales"
	"github.com/egoist/mygo"
)

const (
	desktopLocalCodexRoute         = "/desktop/workbench/local/"
	localApprovalVisibilityTimeout = 250 * time.Millisecond
)

var (
	localApprovalNotificationDelay = 350 * time.Millisecond
	localCodexApprovalVisible      = (*Desktop).localCodexApprovalCardVisible
	closeLocalSystemNotification   = func(id string) {
		// The main thread can be waiting for the runtime during quit or server switch.
		mygo.App.WhenReady(func() { closeNotification(id) })
	}
)

type localCodexNotificationScope struct {
	runID, threadID, approvalTurnID string
}

type localCodexNotificationEntry struct {
	scope  localCodexNotificationScope
	cancel context.CancelFunc
}

type localCodexNotificationState struct {
	sync.Mutex
	entries map[string]*localCodexNotificationEntry
}

type localCodexNotificationTarget struct {
	ownerID string
	thread  string
}

func (d *Desktop) handleLocalCodexNotificationEvent(run *desktopLocalCodexRun, event LocalCodexEvent) {
	if run == nil {
		return
	}
	switch event.Kind {
	case "turnStarted":
		d.closeLocalCodexNotification(d.localCodexCompletionNotificationID(run.lease.id, event.ThreadID))
	case "approvalRequested":
		if event.Approval == nil || event.Approval.ThreadID != event.ThreadID || event.Approval.TurnID != event.TurnID {
			return
		}
		threadID, turnID, approvalID := event.ThreadID, event.TurnID, event.Approval.ID
		id := d.localCodexApprovalNotificationID(run.lease.id, threadID, approvalID)
		visible := localCodexApprovalVisible
		d.scheduleLocalCodexNotification(
			run,
			localCodexNotificationScope{runID: run.id, threadID: threadID, approvalTurnID: turnID},
			id,
			locales.ApprovalRequestNotice(),
			localApprovalNotificationDelay,
			func(ctx context.Context) bool {
				return localCodexApprovalPending(run.client, threadID, turnID, approvalID) &&
					!visible(d, ctx, run.id, threadID, approvalID) &&
					localCodexApprovalPending(run.client, threadID, turnID, approvalID)
			},
		)
	case "approvalResolved":
		d.closeLocalCodexNotification(d.localCodexApprovalNotificationID(run.lease.id, event.ThreadID, event.ApprovalID))
	case "turnCompleted":
		ended := localCodexNotificationScope{runID: run.id, threadID: event.ThreadID, approvalTurnID: event.TurnID}
		d.closeMatchingLocalCodexNotifications(func(scope localCodexNotificationScope) bool {
			return scope == ended
		})
		if event.Turn != nil && event.Turn.Status == "completed" {
			d.scheduleLocalCodexNotification(
				run,
				localCodexNotificationScope{runID: run.id, threadID: event.ThreadID},
				d.localCodexCompletionNotificationID(run.lease.id, event.ThreadID),
				locales.LocalTaskCompletedNotice(),
				0,
				nil,
			)
		}
	case "runtimeClosed":
		d.closeLocalCodexNotificationsForRun(run.id)
	}
}

func localCodexApprovalPending(client *localCodexClient, threadID, turnID, approvalID string) bool {
	if client == nil {
		return false
	}
	client.mu.Lock()
	defer client.mu.Unlock()
	for _, approval := range client.approvals {
		if approval.view.ID == approvalID && approval.view.ThreadID == threadID &&
			approval.view.TurnID == turnID && !approval.answered {
			return true
		}
	}
	return false
}

func (d *Desktop) scheduleLocalCodexNotification(
	run *desktopLocalCodexRun,
	scope localCodexNotificationScope,
	id, body string,
	delay time.Duration,
	eligible func(context.Context) bool,
) {
	if id == "" || run.ctx.Err() != nil {
		return
	}
	ctx, cancel := context.WithCancel(run.ctx)
	entry := &localCodexNotificationEntry{scope: scope, cancel: cancel}
	state := &d.localCodexNotifications
	state.Lock()
	if previous := state.entries[id]; previous != nil {
		if previous.scope == scope {
			state.Unlock()
			cancel()
			return
		}
		previous.cancel()
	}
	if state.entries == nil {
		state.entries = make(map[string]*localCodexNotificationEntry)
	}
	state.entries[id] = entry
	state.Unlock()

	go func() {
		defer cancel()
		shown := false
		defer func() {
			if !shown {
				state.Lock()
				if state.entries[id] == entry {
					delete(state.entries, id)
				}
				state.Unlock()
			}
		}()
		if delay > 0 {
			timer := time.NewTimer(delay)
			defer timer.Stop()
			select {
			case <-ctx.Done():
				return
			case <-timer.C:
			}
		}
		if !d.localCodexNotificationCurrent(ctx, run) || (eligible != nil && !eligible(ctx)) ||
			!d.localCodexNotificationCurrent(ctx, run) {
			return
		}
		shown = d.showNotification(ctx, mygo.NotificationOptions{
			ID: id, Body: body, Silent: true,
		}) == nil
	}()
}

func (d *Desktop) localCodexNotificationCurrent(ctx context.Context, run *desktopLocalCodexRun) bool {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return ctx.Err() == nil && d.localCodexAuthorized(run.lease) && localCodexClientAlive(run.client)
}

func (d *Desktop) closeLocalCodexNotification(id string) {
	if id == "" {
		return
	}
	state := &d.localCodexNotifications
	state.Lock()
	if entry := state.entries[id]; entry != nil {
		entry.cancel()
		delete(state.entries, id)
	}
	state.Unlock()
	closeLocalSystemNotification(id)
}

func (d *Desktop) closeLocalCodexNotificationsForRun(runID string) {
	if runID == "" {
		return
	}
	d.closeMatchingLocalCodexNotifications(func(scope localCodexNotificationScope) bool {
		return scope.runID == runID
	})
}

func (d *Desktop) closeMatchingLocalCodexNotifications(match func(localCodexNotificationScope) bool) {
	state := &d.localCodexNotifications
	state.Lock()
	var ids []string
	for id, entry := range state.entries {
		if match(entry.scope) {
			ids = append(ids, id)
			entry.cancel()
			delete(state.entries, id)
		}
	}
	state.Unlock()
	for _, id := range ids {
		closeLocalSystemNotification(id)
	}
}

func (d *Desktop) localCodexNotificationPrefix(prefix string) string {
	d.mu.RLock()
	defer d.mu.RUnlock()
	if d.server == nil {
		return ""
	}
	return prefix + serverCredentialKey(d.serverProfile.InstanceID, d.server, "server") + ":"
}

func (d *Desktop) localCodexApprovalNotificationID(ownerID, threadID, approvalID string) string {
	prefix := d.localCodexNotificationPrefix(localApprovalNotificationIDPrefix)
	if prefix == "" || !validUUID(approvalID) {
		return ""
	}
	return prefix + strings.ToLower(ownerID) + ":" + strings.ToLower(threadID) + ":" + strings.ToLower(approvalID)
}

func (d *Desktop) localCodexCompletionNotificationID(ownerID, threadID string) string {
	prefix := d.localCodexNotificationPrefix(localCompletionNotificationIDPrefix)
	if prefix == "" {
		return ""
	}
	return prefix + strings.ToLower(ownerID) + ":" + strings.ToLower(threadID)
}

func parseLocalCodexNotificationID(id, prefix string) (localCodexNotificationTarget, bool) {
	rest, ok := strings.CutPrefix(id, prefix)
	if prefix == "" || !ok {
		return localCodexNotificationTarget{}, false
	}
	parts := strings.Split(rest, ":")
	want := 2
	if strings.HasPrefix(prefix, localApprovalNotificationIDPrefix) {
		want = 3
	}
	if len(parts) != want {
		return localCodexNotificationTarget{}, false
	}
	for _, part := range parts {
		if !validUUID(part) {
			return localCodexNotificationTarget{}, false
		}
	}
	return localCodexNotificationTarget{ownerID: parts[0], thread: parts[1]}, true
}

func (d *Desktop) localCodexApprovalCardVisible(ctx context.Context, runtimeID, threadID, approvalID string) bool {
	if !mygo.App.IsReady() || !validUUID(runtimeID) || !validUUID(threadID) || !validUUID(approvalID) {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, localApprovalVisibilityTimeout)
	defer cancel()
	visible := make(chan bool, 1)
	mygo.App.WhenReady(func() {
		win := d.mainWindow()
		focused := func() bool {
			return ctx.Err() == nil && win != nil && !win.IsDestroyed() &&
				win.IsVisible() && !win.IsMinimized() && win.IsFocused() && mygo.App.IsActive()
		}
		if !focused() || win.Page() == nil || !frontendNavigation(win.Page().URL()) {
			visible <- false
			return
		}
		result, err := win.Page().EvalContext(ctx, fmt.Sprintf(`(() => {
			if (location.pathname !== %q || document.visibilityState !== "visible") return false;
			const card = document.querySelector(
				'[data-slot="desktop-local-approvals"][data-runtime-id=%q] [data-slot="desktop-local-approval"][data-approval-id=%q]');
			const deny = card?.querySelector('button[data-action="deny"]');
			const allow = card?.querySelector('button[data-action="allow-once"], button[data-action="select-window"]');
			if (!deny || !allow || deny.matches(':disabled, [aria-disabled="true"]') ||
				deny.closest('[inert], [aria-hidden="true"]')) return false;
			for (let node = deny; node; node = node.parentElement) {
				const style = getComputedStyle(node);
				if (style.visibility !== "visible" || Number(style.opacity) === 0 || style.contentVisibility === "hidden") return false;
			}
			const hittable = (element, points, target = element) => {
				const {left, right, top, bottom, width, height} = element.getBoundingClientRect();
				if (width <= 2 || height <= 2 || left < 0 || top < 0 ||
					right > document.documentElement.clientWidth || bottom > document.documentElement.clientHeight) return false;
				return points.every(([x, y]) => target.contains(document.elementFromPoint(
					left + 1 + x * (width - 2), top + 1 + y * (height - 2))));
			};
			// Check edges as well as the center: a scrollport or overlay can hide the decision.
			const center = [[0.5, 0.5]];
			const edges = [[0.5, 0], [0, 0.5], [1, 0.5], [0.5, 1]];
			return hittable(card, [...center, ...edges]) && hittable(deny, center) &&
				hittable(allow, center, allow.disabled ? card : allow);
		})()`, desktopLocalCodexRoute+strings.ToLower(threadID), runtimeID, approvalID))
		visible <- err == nil && result == true && d.mainWindow() == win && focused()
	})
	select {
	case value := <-visible:
		return value && ctx.Err() == nil
	case <-ctx.Done():
		return false
	}
}

func (d *Desktop) handleLocalCodexNotificationClick(id string) {
	mygo.App.WhenReady(func() {
		if d.server == nil {
			return
		}
		var target localCodexNotificationTarget
		var ok bool
		for _, prefix := range []string{
			d.localCodexNotificationPrefix(localApprovalNotificationIDPrefix),
			d.localCodexNotificationPrefix(localCompletionNotificationIDPrefix),
		} {
			if target, ok = parseLocalCodexNotificationID(id, prefix); ok {
				break
			}
		}
		if !ok {
			return
		}
		lease, current := d.account.localLease(true)
		if !current || !strings.EqualFold(lease.id, target.ownerID) {
			d.closeLocalCodexNotification(id)
			return
		}
		win := d.presentMainWindow()
		if win == nil {
			return
		}
		if err := desktopNavigate.Emit(win, desktopLocalCodexRoute+target.thread); err != nil {
			log.Print("DESKTOP_NOTIFICATION_NAVIGATION_UNAVAILABLE")
			return
		}
		d.closeLocalCodexNotification(id)
	})
}
