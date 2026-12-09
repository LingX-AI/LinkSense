//go:build desktop_whitebox && (darwin || windows)

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/LingX-AI/linksense/apps/desktop/locales"
	"github.com/egoist/mygo"
)

func waitNativeConnection(t *testing.T, ready func() bool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		var matched bool
		mygo.RunOnMain(func() { matched = ready() })
		if matched {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("native server connection step did not complete")
}

func TestNativeServerConfirmationKeepsWorkbenchOpen(t *testing.T) {
	for _, scenario := range []struct {
		name      string
		switching bool
	}{
		{name: "first connection"},
		{name: "switch without signing out first", switching: true},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			if len(mygo.Windows()) != 0 {
				t.Fatal("window fixture must start with no windows")
			}
			root := t.TempDir()
			store := newServerProfileStore(root)
			desktop := &Desktop{desktopWorkbench: true, shellInstalled: true}
			if scenario.switching {
				old := testServerProfile("https://old.example.test")
				if err := store.Save(old); err != nil {
					t.Fatal(err)
				}
				desktop.configure(old, &memoryCredentialStore{}, root)
			}
			profile := testServerProfile("http://127.0.0.1:12345")
			var old, connection, workbench *mygo.Window
			var windowless int
			var warned, flowCleared, adopted bool
			var savedBeforeConfirmation *ServerProfile
			var earlySaveErr error
			off := mygo.App.OnWindowAllClosed(func() { windowless++ })
			defer off()
			mygo.RunOnMain(func() {
				if scenario.switching {
					desktop.openMainWindow()
					old = desktop.mainWindow()
				}
				desktop.openServerConnectionWindow(root, profile.Origin, "", "")
				flow := desktop.connectionFlow
				connection = flow.window
				flow.status.Set(serverConnectionStatus{profile: &profile})
				flow.confirm()
				warned = flow.status.Peek().httpConfirmed && !connection.IsDestroyed()
				savedBeforeConfirmation, earlySaveErr = store.Load()
				flow.confirm()
			})
			t.Cleanup(connection.Destroy)
			waitNativeConnection(t, connection.IsDestroyed)
			mygo.RunOnMain(func() {
				workbench = desktop.mainWindow()
				flowCleared = desktop.connectionFlow == nil
				adopted = desktop.serverProfile == profile
				off()
			})
			for _, win := range []*mygo.Window{old, workbench} {
				if win != nil {
					t.Cleanup(win.Destroy)
				}
			}

			if !warned {
				t.Fatal("plain HTTP did not require a separate confirmation")
			}
			if scenario.switching {
				if earlySaveErr != nil || savedBeforeConfirmation.Origin != "https://old.example.test" {
					t.Fatalf("HTTP warning changed the active profile before confirmation: %v", earlySaveErr)
				}
				if old == nil || !old.IsDestroyed() {
					t.Fatal("confirmation left the previous workbench open")
				}
			} else if !errors.Is(earlySaveErr, errProfileMissing) {
				t.Fatalf("HTTP warning persisted a profile before confirmation: %v", earlySaveErr)
			}
			if windowless != 0 {
				t.Fatalf("confirmation emitted all-windows-closed %d time(s), which quits the app", windowless)
			}
			if !flowCleared || !adopted || !connection.IsDestroyed() ||
				workbench == nil || workbench.IsDestroyed() || workbench.Page() == nil {
				t.Fatal("confirmation did not replace the connection window with the selected workbench")
			}
			if saved, err := store.Load(); err != nil || *saved != profile {
				t.Fatalf("confirmed profile did not persist: %v", err)
			}
		})
	}
}

func TestNativeServerRecoveryFromUnreachableOrigin(t *testing.T) {
	// Save a loopback address and close its listener before opening WKWebView.
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	old := testServerProfile("http://" + listener.Addr().String())
	if err := listener.Close(); err != nil {
		t.Fatal(err)
	}
	next := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == desktopInstancePath {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(desktopInstanceDescriptor{
				InstanceID:            strings.Repeat("b", 64),
				DisplayName:           "Recovered LinkSense",
				DesktopLoginPath:      defaultDesktopLoginPath,
				MinimumDesktopVersion: minimumDesktopVersion,
			})
			return
		}
		whiteboxAPI(w, r)
	}))
	t.Cleanup(next.Close)
	invalid := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(invalid.Close)

	desktop := nativeWhitebox.desktop
	oldDesktopProfile, oldRoot, oldStore := desktop.serverProfile, desktop.dataRoot, desktop.session.store
	shellInstalled := desktop.shellInstalled
	root := t.TempDir()
	profiles := newServerProfileStore(root)
	if err := profiles.Save(old); err != nil {
		t.Fatal(err)
	}
	desktop.configure(old, &memoryCredentialStore{}, root)
	desktop.shellInstalled = true
	t.Cleanup(func() {
		mygo.RunOnMain(func() {
			if flow := desktop.connectionFlow; flow != nil {
				flow.window.Destroy()
			}
			if win := desktop.mainWindow(); win != nil {
				win.Destroy()
			}
			desktop.configure(oldDesktopProfile, oldStore, oldRoot)
			desktop.shellInstalled = shellInstalled
		})
	})

	mygo.RunOnMain(desktop.openMainWindow)
	win := desktop.mainWindow()
	page := win.Page()
	const address = `document.querySelector('[data-slot="desktop-server-address"]')`
	const change = `document.querySelector('[data-slot="desktop-change-server"]')`
	whiteboxWait(t, page, fmt.Sprintf(`%s?.textContent === %q`, address, old.Origin))
	assertRecoveryGeometry := func(width, height int) {
		t.Helper()
		win.SetContentSize(width, height)
		whiteboxWait(t, page, fmt.Sprintf(`(() => {
			const screen = document.querySelector('[data-slot="public-failure-screen"]');
			const buttons = screen?.querySelectorAll("button");
			return innerWidth === %d && innerHeight === %d && buttons?.length === 2 &&
				screen.scrollWidth <= innerWidth && screen.scrollHeight <= innerHeight &&
				Array.from(buttons).every(button => {
					const r = button.getBoundingClientRect();
					return r.height >= 40 && r.x >= 0 && r.y >= 0 &&
						r.right <= innerWidth && r.bottom <= innerHeight &&
						button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
				});
		})()`, width, height))
		captureWorkbenchPage(t, win, fmt.Sprintf("server-recovery-%dx%d", width, height))
	}
	assertRecoveryGeometry(1200, 800)
	longOrigin := "https://" + strings.Repeat(strings.Repeat("a", 59)+".", 4) + "example"
	if _, err := page.Eval(fmt.Sprintf(`%s.textContent = %q`, address, longOrigin)); err != nil {
		t.Fatal(err)
	}
	assertRecoveryGeometry(720, 540)
	if _, err := page.Eval(fmt.Sprintf(`%s.textContent = %q; %s.focus(); %s.click()`, address, old.Origin, change, change)); err != nil {
		t.Fatal(err)
	}
	waitNativeConnection(t, func() bool {
		flow := desktop.connectionFlow
		return flow != nil && flow.switching && flow.window.IsFocused() && flow.origin.Peek() == old.Origin
	})
	mygo.RunOnMain(func() { desktop.connectionFlow.window.Close() })
	waitNativeConnection(t, func() bool { return desktop.connectionFlow == nil && win.IsFocused() })
	whiteboxWait(t, page, fmt.Sprintf(`document.activeElement === %s`, change))

	// Exercise the native menu command before sign-in and verify both outcomes.
	mygo.RunOnMain(func() {
		app, _ := desktop.shellMenus(locales.In(desktopCurrentLocale()))
		if item := app.ItemByID("change-server"); item != nil {
			item.Click(item, win)
		}
	})
	waitNativeConnection(t, func() bool { return desktop.connectionFlow != nil })
	mygo.RunOnMain(func() {
		flow := desktop.connectionFlow
		flow.origin.Set(invalid.URL)
		flow.verify()
	})
	waitNativeConnection(t, func() bool {
		flow := desktop.connectionFlow
		if flow == nil {
			return false
		}
		state := flow.status.Peek()
		return !state.verifying && state.errorCode == "DESKTOP_SERVER_VERIFICATION_FAILED"
	})
	if saved, err := profiles.Load(); err != nil || *saved != old {
		t.Fatalf("failed verification did not preserve the old address: %+v, %v", saved, err)
	}
	captureWorkbenchPage(t, mygo.FocusedWindow(), "server-recovery-invalid-address")
	mygo.RunOnMain(func() {
		flow := desktop.connectionFlow
		flow.origin.Set(next.URL)
		flow.verify()
	})
	waitNativeConnection(t, func() bool {
		flow := desktop.connectionFlow
		if flow == nil {
			return false
		}
		state := flow.status.Peek()
		return !state.verifying && state.profile != nil && state.profile.Origin == next.URL
	})
	captureWorkbenchPage(t, mygo.FocusedWindow(), "server-recovery-confirmation")
	mygo.RunOnMain(func() {
		flow := desktop.connectionFlow
		flow.confirm()
		flow.confirm()
	})
	waitNativeConnection(t, func() bool {
		return desktop.connectionFlow == nil && desktop.mainWindow() != win
	})
	if !win.IsDestroyed() {
		t.Fatal("recovery left the previous WebView alive")
	}
	whiteboxWait(t, desktop.mainWindow().Page(), whiteboxDesktopLogin)
	selection, err := resolveStartupServer(t.Context(), root, false, nil, nil, minimumDesktopVersion)
	if err != nil || selection.Fixed || selection.Profile == nil || selection.Profile.Origin != next.URL {
		t.Fatalf("a restart would not reopen the verified server: %+v, %v", selection, err)
	}
}
