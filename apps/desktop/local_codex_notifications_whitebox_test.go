//go:build desktop_whitebox && (darwin || windows)

package main

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

func TestNativeWorkbenchApprovalNotificationUsesActualCardVisibility(t *testing.T) {
	d, run := localNotificationFixture(t)
	shown, closed := captureLocalNotifications(t)
	localCodexApprovalVisible = (*Desktop).localCodexApprovalCardVisible
	win := mygo.NewWindow(mygo.WindowOptions{Width: 720, Height: 540})
	t.Cleanup(win.Destroy)
	d.window = win
	page := win.Page()
	route := desktopLocalCodexRoute + notificationConversationID
	page.LoadHTML(fmt.Sprintf(`<!doctype html><style>
		#rail { position: absolute; top: 40px; left: 40px; width: 320px; height: 120px; overflow: auto; }
		[data-approval-id] { position: relative; height: 96px; margin-bottom: 6px; background: white; }
		button { position: absolute; bottom: 8px; }
		[data-action="deny"] { right: 85px; }
		[data-action="allow-once"] { right: 5px; }
		#cover { position: absolute; z-index: 1; top: 100px; left: 280px; width: 80px; height: 36px;
			background: white; }
	</style>
	<section id="rail" data-slot="desktop-local-approvals" data-runtime-id="%s">
		<section id="first" data-slot="desktop-local-approval" data-approval-id="%s">
			<button data-action="deny">Deny</button><button data-action="allow-once">Allow once</button>
		</section>
		<section id="second" data-slot="desktop-local-approval" data-approval-id="%s">
			<button data-action="deny">Deny</button><button data-action="allow-once">Allow once</button>
		</section>
	</section>
	<div id="cover" hidden></div>`, run.id, notificationRequestID, otherNotificationRequestID), "mygo://localhost"+route)
	win.Show()
	win.Focus()
	whiteboxWait(t, page, fmt.Sprintf(`location.pathname === %q && document.visibilityState === "visible" &&
		document.querySelector('#first [data-action="deny"]') !== null`, route))
	if !win.IsFocused() || !mygo.App.IsActive() {
		t.Fatal("approval visibility fixture did not receive native focus")
	}

	eval := func(js string) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), time.Second)
		defer cancel()
		if _, err := page.EvalContext(ctx, js); err != nil {
			t.Fatal(err)
		}
	}
	check := func(t *testing.T, id string, visible bool) {
		t.Helper()
		approval := LocalCodexApproval{ID: id, ThreadID: notificationConversationID, TurnID: notificationTurnID}
		run.client.mu.Lock()
		run.client.approvals[id] = localCodexPendingApproval{view: approval}
		run.client.mu.Unlock()
		d.handleLocalCodexNotificationEvent(run, LocalCodexEvent{
			Kind: "approvalRequested", ThreadID: approval.ThreadID, TurnID: approval.TurnID, Approval: &approval,
		})
		if visible {
			assertLocalNotificationSuppressed(t, d, shown)
			return
		}
		want := d.localCodexApprovalNotificationID(run.lease.id, approval.ThreadID, approval.ID)
		select {
		case notice := <-shown:
			if notice.ID != want {
				t.Fatalf("showed notice %q, want %q", notice.ID, want)
			}
		case <-time.After(time.Second):
			t.Fatal("suppressed an approval that the user could not see and act on")
		}
		d.closeLocalCodexNotification(want)
		<-closed
	}

	t.Run("visible actionable card suppresses notice", func(t *testing.T) {
		check(t, notificationRequestID, true)
	})
	t.Run("different visible card does not hide clipped request", func(t *testing.T) {
		check(t, otherNotificationRequestID, false)
	})
	t.Run("overlay over allow button still notifies", func(t *testing.T) {
		eval(`document.getElementById('cover').hidden = false`)
		check(t, notificationRequestID, false)
		eval(`document.getElementById('cover').hidden = true`)
	})
	t.Run("stale runtime marker still notifies", func(t *testing.T) {
		eval(fmt.Sprintf(`document.getElementById('rail').dataset.runtimeId = %q`, "60000000-0000-4000-8000-000000000002"))
		check(t, notificationRequestID, false)
		eval(fmt.Sprintf(`document.getElementById('rail').dataset.runtimeId = %q`, run.id))
	})
	t.Run("inert card still notifies", func(t *testing.T) {
		eval(`document.getElementById('first').setAttribute('inert', '')`)
		check(t, notificationRequestID, false)
		eval(`document.getElementById('first').removeAttribute('inert')`)
	})
	t.Run("missing card on matching route still notifies", func(t *testing.T) {
		eval(`document.getElementById('first').hidden = true`)
		check(t, notificationRequestID, false)
		eval(`document.getElementById('first').hidden = false`)
	})
	t.Run("hidden window still notifies", func(t *testing.T) {
		win.Hide()
		check(t, notificationRequestID, false)
	})
}
