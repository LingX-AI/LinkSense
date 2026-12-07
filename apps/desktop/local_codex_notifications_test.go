package main

import (
	"context"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

const (
	localNotificationRuntimeID = "60000000-0000-4000-8000-000000000001"
	notificationUserID         = "10000000-0000-4000-8000-000000000001"
	notificationConversationID = "20000000-0000-4000-8000-000000000001"
	notificationTurnID         = "30000000-0000-4000-8000-000000000001"
	notificationRequestID      = "40000000-0000-4000-8000-000000000001"
)

func localNotificationFixture(t *testing.T) (*Desktop, *desktopLocalCodexRun) {
	t.Helper()
	server := &url.URL{Scheme: "https", Host: "one.example.test"}
	d := &Desktop{
		server: server, serverProfile: testServerProfile(server.String()),
		session: &sessionTransport{},
	}
	d.account.set(notificationUserID, time.Now().Add(time.Hour))
	lease, ok := d.account.localLease(false)
	if !ok {
		t.Fatal("missing local account lease")
	}
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	client := &localCodexClient{
		done:          make(chan struct{}),
		approvals:     make(map[string]localCodexPendingApproval),
		activeTurns:   make(map[string]localCodexTurnExecution),
		computerItems: make(map[localCodexItemKey]localCodexComputerItem),
	}
	run := &desktopLocalCodexRun{
		id: localNotificationRuntimeID, lease: lease, ctx: ctx, cancel: cancel,
		client: client,
	}
	d.localCodex.run = run
	return d, run
}

func captureLocalNotifications(t *testing.T) (<-chan mygo.NotificationOptions, <-chan string) {
	t.Helper()
	supported, show, closeNotice := desktopNativeNotifications, showSystemNotification, closeSystemNotification
	delay, visible := localApprovalNotificationDelay, localCodexApprovalVisible
	shown := make(chan mygo.NotificationOptions, 8)
	closed := make(chan string, 8)
	desktopNativeNotifications = func() bool { return true }
	showSystemNotification = func(_ context.Context, options mygo.NotificationOptions) error {
		shown <- options
		return nil
	}
	closeSystemNotification = func(id string) { closed <- id }
	localApprovalNotificationDelay = 0
	localCodexApprovalVisible = func(*Desktop, string) bool { return false }
	t.Cleanup(func() {
		desktopNativeNotifications, showSystemNotification, closeSystemNotification = supported, show, closeNotice
		localApprovalNotificationDelay, localCodexApprovalVisible = delay, visible
	})
	return shown, closed
}

func TestLocalCodexApprovalNotificationContainsOnlyLocalizedStatus(t *testing.T) {
	d, run := localNotificationFixture(t)
	shown, closed := captureLocalNotifications(t)
	approval := LocalCodexApproval{
		ID: notificationRequestID, Kind: "command",
		ThreadID: notificationConversationID, TurnID: notificationTurnID, ItemID: "item",
		Command: "cat /private/secret", Cwd: "/private",
	}
	run.client.approvals["wire"] = localCodexPendingApproval{view: approval}
	d.handleLocalCodexNotificationEvent(run, LocalCodexEvent{
		Kind: "approvalRequested", ThreadID: approval.ThreadID,
		TurnID: approval.TurnID, Approval: &approval,
	})
	var notice mygo.NotificationOptions
	select {
	case notice = <-shown:
	case <-time.After(time.Second):
		t.Fatal("approval notification was not shown")
	}
	if notice.Body == "" || strings.Contains(notice.Body, approval.Command) ||
		strings.Contains(notice.Body, approval.Cwd) || !notice.Silent {
		t.Fatalf("approval notification leaked task content: %+v", notice)
	}
	target, ok := parseLocalCodexNotificationID(
		notice.ID,
		d.localCodexNotificationPrefix(localApprovalNotificationIDPrefix),
	)
	if !ok || target.ownerID != notificationUserID || target.thread != notificationConversationID {
		t.Fatalf("approval notification id = %q, target=%+v", notice.ID, target)
	}

	delete(run.client.approvals, "wire")
	d.handleLocalCodexNotificationEvent(run, LocalCodexEvent{
		Kind: "approvalResolved", ThreadID: approval.ThreadID,
		TurnID: approval.TurnID, ApprovalID: approval.ID,
	})
	select {
	case id := <-closed:
		if id != notice.ID {
			t.Fatalf("closed notification %q, want %q", id, notice.ID)
		}
	case <-time.After(time.Second):
		t.Fatal("resolved approval left its notification open")
	}
}

func TestLocalCodexApprovalNotificationStaysQuietWhenItsCardIsVisible(t *testing.T) {
	d, run := localNotificationFixture(t)
	shown, _ := captureLocalNotifications(t)
	localCodexApprovalVisible = func(*Desktop, string) bool { return true }
	approval := LocalCodexApproval{
		ID: notificationRequestID, Kind: "command",
		ThreadID: notificationConversationID, TurnID: notificationTurnID, ItemID: "item",
		Command: "true",
	}
	run.client.approvals["wire"] = localCodexPendingApproval{view: approval}
	d.handleLocalCodexNotificationEvent(run, LocalCodexEvent{
		Kind: "approvalRequested", ThreadID: approval.ThreadID,
		TurnID: approval.TurnID, Approval: &approval,
	})
	select {
	case notice := <-shown:
		t.Fatalf("visible approval card still showed %+v", notice)
	case <-time.After(100 * time.Millisecond):
	}
}

func TestLocalCodexCompletionNotificationClosesWithItsRuntime(t *testing.T) {
	d, run := localNotificationFixture(t)
	shown, closed := captureLocalNotifications(t)
	turn := LocalCodexTurn{ID: notificationTurnID, Status: "completed"}
	d.handleLocalCodexNotificationEvent(run, LocalCodexEvent{
		Kind: "turnCompleted", ThreadID: notificationConversationID,
		TurnID: notificationTurnID, Turn: &turn,
	})
	var notice mygo.NotificationOptions
	select {
	case notice = <-shown:
	case <-time.After(time.Second):
		t.Fatal("completion notification was not shown")
	}
	if notice.Body == "" || !notice.Silent {
		t.Fatalf("completion notification = %+v", notice)
	}
	d.handleLocalCodexNotificationEvent(run, LocalCodexEvent{Kind: "runtimeClosed"})
	deadline := time.After(time.Second)
	for {
		select {
		case id := <-closed:
			if id == notice.ID {
				return
			}
		case <-deadline:
			t.Fatal("runtime close left its completion notification open")
		}
	}
}
