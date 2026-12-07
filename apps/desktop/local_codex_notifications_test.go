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
	otherNotificationRequestID = "40000000-0000-4000-8000-000000000002"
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
	supported, show, closeNotice := desktopNativeNotifications, showSystemNotification, closeLocalSystemNotification
	delay, visible := localApprovalNotificationDelay, localCodexApprovalVisible
	shown := make(chan mygo.NotificationOptions, 8)
	closed := make(chan string, 8)
	desktopNativeNotifications = func() bool { return true }
	showSystemNotification = func(_ context.Context, options mygo.NotificationOptions) error {
		shown <- options
		return nil
	}
	closeLocalSystemNotification = func(id string) { closed <- id }
	localApprovalNotificationDelay = 0
	localCodexApprovalVisible = func(*Desktop, context.Context, string, string, string) bool { return false }
	t.Cleanup(func() {
		desktopNativeNotifications, showSystemNotification, closeLocalSystemNotification = supported, show, closeNotice
		localApprovalNotificationDelay, localCodexApprovalVisible = delay, visible
	})
	return shown, closed
}

func assertLocalNotificationSuppressed(t *testing.T, d *Desktop, shown <-chan mygo.NotificationOptions) {
	t.Helper()
	deadline := time.After(time.Second)
	for {
		d.localCodexNotifications.Lock()
		empty := len(d.localCodexNotifications.entries) == 0
		d.localCodexNotifications.Unlock()
		select {
		case notice := <-shown:
			t.Fatalf("showed unexpected notification %q", notice.ID)
		default:
		}
		if empty {
			return
		}
		select {
		case <-deadline:
			t.Fatal("notification worker did not settle")
		case <-time.After(time.Millisecond):
		}
	}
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
	probe := make(chan [3]string, 1)
	localCodexApprovalVisible = func(_ *Desktop, _ context.Context, runtime, thread, approval string) bool {
		select {
		case probe <- [3]string{runtime, thread, approval}:
		default:
			t.Error("visibility was probed more than once")
		}
		return true
	}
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
	assertLocalNotificationSuppressed(t, d, shown)
	select {
	case got := <-probe:
		want := [3]string{run.id, approval.ThreadID, approval.ID}
		if got != want {
			t.Fatalf("probed approval identity = %v, want %v", got, want)
		}
	default:
		t.Fatal("approval visibility was never checked")
	}
}

func TestLocalCodexApprovalNotificationRechecksScopeAfterVisibilityProbe(t *testing.T) {
	for _, test := range []struct {
		name       string
		invalidate func(*Desktop, *desktopLocalCodexRun)
	}{
		{"account generation replaced", func(d *Desktop, _ *desktopLocalCodexRun) {
			d.account.clear()
			d.account.set(notificationUserID, time.Now().Add(time.Hour))
		}},
		{"runtime exited", func(_ *Desktop, run *desktopLocalCodexRun) {
			close(run.client.done)
		}},
		{"request answered", func(_ *Desktop, run *desktopLocalCodexRun) {
			run.client.mu.Lock()
			approval := run.client.approvals["wire"]
			approval.answered = true
			run.client.approvals["wire"] = approval
			run.client.mu.Unlock()
		}},
	} {
		t.Run(test.name, func(t *testing.T) {
			d, run := localNotificationFixture(t)
			shown, _ := captureLocalNotifications(t)
			entered, release := make(chan struct{}), make(chan struct{})
			localCodexApprovalVisible = func(_ *Desktop, ctx context.Context, _, _, _ string) bool {
				close(entered)
				select {
				case <-release:
				case <-ctx.Done():
				}
				return false
			}
			approval := LocalCodexApproval{
				ID: notificationRequestID, ThreadID: notificationConversationID, TurnID: notificationTurnID,
			}
			run.client.approvals["wire"] = localCodexPendingApproval{view: approval}
			d.handleLocalCodexNotificationEvent(run, LocalCodexEvent{
				Kind: "approvalRequested", ThreadID: approval.ThreadID, TurnID: approval.TurnID, Approval: &approval,
			})
			select {
			case <-entered:
			case <-time.After(time.Second):
				t.Fatal("notification did not reach visibility probe")
			}
			test.invalidate(d, run)
			close(release)
			assertLocalNotificationSuppressed(t, d, shown)
		})
	}
}

func TestLocalCodexApprovalsInOneTurnNotifyAndCloseIndividually(t *testing.T) {
	d, run := localNotificationFixture(t)
	shown, closed := captureLocalNotifications(t)
	first := LocalCodexApproval{
		ID: notificationRequestID, ThreadID: notificationConversationID, TurnID: notificationTurnID,
	}
	second := first
	second.ID = otherNotificationRequestID
	run.client.approvals["first"] = localCodexPendingApproval{view: first}
	run.client.approvals["second"] = localCodexPendingApproval{view: second}
	request := func(approval LocalCodexApproval) string {
		d.handleLocalCodexNotificationEvent(run, LocalCodexEvent{
			Kind: "approvalRequested", ThreadID: approval.ThreadID,
			TurnID: approval.TurnID, Approval: &approval,
		})
		select {
		case notice := <-shown:
			return notice.ID
		case <-time.After(time.Second):
			t.Fatalf("pending approval %s did not get a notice", approval.ID)
			return ""
		}
	}
	firstNotice, secondNotice := request(first), request(second)
	if firstNotice == secondNotice {
		t.Fatal("distinct approvals share a notification ID")
	}
	run.client.mu.Lock()
	delete(run.client.approvals, "first")
	run.client.mu.Unlock()
	d.handleLocalCodexNotificationEvent(run, LocalCodexEvent{
		Kind: "approvalResolved", ThreadID: first.ThreadID, TurnID: first.TurnID, ApprovalID: first.ID,
	})
	select {
	case id := <-closed:
		if id != firstNotice {
			t.Fatalf("closed %q, want the resolved notice %q", id, firstNotice)
		}
	case <-time.After(time.Second):
		t.Fatal("resolving one approval left its notification open")
	}
	d.handleLocalCodexNotificationEvent(run, LocalCodexEvent{
		Kind: "turnCompleted", ThreadID: second.ThreadID, TurnID: second.TurnID,
	})
	select {
	case id := <-closed:
		if id != secondNotice {
			t.Fatalf("closed %q, want the remaining notice %q", id, secondNotice)
		}
	case <-time.After(time.Second):
		t.Fatal("completing the turn left its approval notification open")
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
