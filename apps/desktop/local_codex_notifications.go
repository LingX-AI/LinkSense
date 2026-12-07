package main

import (
	"context"
	"log"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/LingX-AI/linksense/apps/desktop/locales"
	"github.com/egoist/mygo"
)

const desktopLocalCodexRoute = "/desktop/workbench/local/"

var (
	localApprovalNotificationDelay = 350 * time.Millisecond
	localCodexApprovalVisible      = func(d *Desktop, threadID string) bool {
		return d.localCodexThreadVisible(threadID)
	}
)

type localCodexNotificationPending struct {
	runID  string
	cancel context.CancelFunc
}

type localCodexNotificationState struct {
	sync.Mutex
	pending map[string]*localCodexNotificationPending
	shown   map[string]string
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
		if event.Approval == nil {
			return
		}
		id := d.localCodexApprovalNotificationID(run.lease.id, event.ThreadID)
		approvalID := event.Approval.ID
		d.scheduleLocalCodexNotification(
			run,
			id,
			locales.ApprovalRequestNotice(),
			localApprovalNotificationDelay,
			func() bool {
				return d.localCodexAuthorized(run.lease) &&
					localCodexApprovalPending(run.client, event.ThreadID, approvalID) &&
					!localCodexApprovalVisible(d, event.ThreadID)
			},
		)
	case "approvalResolved":
		if run.client == nil || len(run.client.PendingApprovals(event.ThreadID)) == 0 {
			d.closeLocalCodexNotification(d.localCodexApprovalNotificationID(run.lease.id, event.ThreadID))
		}
	case "turnCompleted":
		d.closeLocalCodexNotification(d.localCodexApprovalNotificationID(run.lease.id, event.ThreadID))
		if event.Turn != nil && event.Turn.Status == "completed" {
			d.scheduleLocalCodexNotification(
				run,
				d.localCodexCompletionNotificationID(run.lease.id, event.ThreadID),
				locales.LocalTaskCompletedNotice(),
				0,
				func() bool { return d.localCodexAuthorized(run.lease) },
			)
		}
	case "runtimeClosed":
		d.closeLocalCodexNotificationsForRun(run.id)
	}
}

func localCodexApprovalPending(client *localCodexClient, threadID, approvalID string) bool {
	if client == nil {
		return false
	}
	for _, approval := range client.PendingApprovals(threadID) {
		if approval.ID == approvalID {
			return true
		}
	}
	return false
}

func (d *Desktop) scheduleLocalCodexNotification(
	run *desktopLocalCodexRun,
	id, body string,
	delay time.Duration,
	eligible func() bool,
) {
	if run == nil || id == "" || !desktopNativeNotifications() {
		return
	}
	ctx, cancel := context.WithCancel(run.ctx)
	entry := &localCodexNotificationPending{runID: run.id, cancel: cancel}
	state := &d.localCodex.notifications
	state.Lock()
	if existing := state.pending[id]; existing != nil && existing.runID == run.id {
		state.Unlock()
		cancel()
		return
	}
	if state.shown[id] == run.id {
		state.Unlock()
		cancel()
		return
	}
	previous := state.pending[id]
	if state.pending == nil {
		state.pending = make(map[string]*localCodexNotificationPending)
	}
	if state.shown == nil {
		state.shown = make(map[string]string)
	}
	state.pending[id] = entry
	delete(state.shown, id)
	state.Unlock()
	if previous != nil {
		previous.cancel()
		closeNotification(id)
	}

	go func() {
		defer cancel()
		if delay > 0 {
			timer := time.NewTimer(delay)
			defer timer.Stop()
			select {
			case <-ctx.Done():
				d.finishLocalCodexNotification(id, entry, false)
				return
			case <-timer.C:
			}
		}
		if ctx.Err() != nil || !eligible() {
			d.finishLocalCodexNotification(id, entry, false)
			return
		}
		shown := d.showNotification(ctx, mygo.NotificationOptions{
			ID: id, Body: body, Silent: true,
		}) == nil
		d.finishLocalCodexNotification(id, entry, shown)
	}()
}

func (d *Desktop) finishLocalCodexNotification(
	id string,
	entry *localCodexNotificationPending,
	shown bool,
) {
	state := &d.localCodex.notifications
	state.Lock()
	if state.pending[id] == entry {
		delete(state.pending, id)
		if shown {
			state.shown[id] = entry.runID
		}
	}
	state.Unlock()
}

func (d *Desktop) closeLocalCodexNotification(id string) {
	if id == "" {
		return
	}
	state := &d.localCodex.notifications
	state.Lock()
	pending := state.pending[id]
	delete(state.pending, id)
	delete(state.shown, id)
	state.Unlock()
	if pending != nil {
		pending.cancel()
	}
	closeNotification(id)
}

func (d *Desktop) closeLocalCodexNotificationsForRun(runID string) {
	if runID == "" {
		return
	}
	state := &d.localCodex.notifications
	state.Lock()
	ids := make(map[string]struct{})
	var pending []*localCodexNotificationPending
	for id, entry := range state.pending {
		if entry.runID == runID {
			ids[id] = struct{}{}
			pending = append(pending, entry)
			delete(state.pending, id)
		}
	}
	for id, owner := range state.shown {
		if owner == runID {
			ids[id] = struct{}{}
			delete(state.shown, id)
		}
	}
	state.Unlock()
	for _, entry := range pending {
		entry.cancel()
	}
	for id := range ids {
		closeNotification(id)
	}
}

func (d *Desktop) localCodexNotificationPrefix(prefix string) string {
	if d.server == nil {
		return ""
	}
	return prefix + serverCredentialKey(d.serverProfile.InstanceID, d.server, "server") + ":"
}

func (d *Desktop) localCodexApprovalNotificationID(ownerID, threadID string) string {
	prefix := d.localCodexNotificationPrefix(localApprovalNotificationIDPrefix)
	if prefix == "" {
		return ""
	}
	return prefix + strings.ToLower(ownerID) + ":" + strings.ToLower(threadID)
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
	if !ok {
		return localCodexNotificationTarget{}, false
	}
	parts := strings.Split(rest, ":")
	if len(parts) != 2 || !validUUID(parts[0]) || !validUUID(parts[1]) {
		return localCodexNotificationTarget{}, false
	}
	return localCodexNotificationTarget{ownerID: parts[0], thread: parts[1]}, true
}

func (d *Desktop) localCodexThreadVisible(threadID string) bool {
	win := d.mainWindow()
	if win == nil || win.IsDestroyed() || !win.IsVisible() || !win.IsFocused() {
		return false
	}
	current, err := url.Parse(win.Page().URL())
	return err == nil && current.Path == desktopLocalCodexRoute+strings.ToLower(threadID)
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
