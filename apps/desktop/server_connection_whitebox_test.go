//go:build desktop_whitebox && (darwin || windows)

package main

import (
	"errors"
	"testing"

	"github.com/egoist/mygo"
)

func TestNativeServerConfirmationKeepsWorkbenchOpen(t *testing.T) {
	for _, scenario := range []struct {
		name      string
		switching bool
	}{
		{name: "first connection"},
		{name: "switch after sign-out", switching: true},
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
				if err := desktop.session.clearSession(); err != nil {
					t.Fatal(err)
				}
			}
			profile := testServerProfile("http://127.0.0.1:12345")
			var old, connection, workbench *mygo.Window
			var windowless int
			var warned, flowCleared, adopted bool
			var savedBeforeConfirmation *ServerProfile
			var earlySaveErr error
			mygo.RunOnMain(func() {
				if scenario.switching {
					desktop.openMainWindow()
					old = desktop.mainWindow()
				}
				desktop.openServerConnectionWindow(root, profile.Origin, "", "")
				flow := desktop.connectionFlow
				connection = flow.window
				flow.profile = &profile
				off := mygo.App.OnWindowAllClosed(func() { windowless++ })
				defer off()

				flow.confirm()
				warned = flow.httpConfirmed && !connection.IsDestroyed()
				savedBeforeConfirmation, earlySaveErr = store.Load()
				flow.confirm()
				workbench = desktop.mainWindow()
				flowCleared = desktop.connectionFlow == nil
				adopted = desktop.serverProfile == profile
			})
			for _, win := range []*mygo.Window{old, connection, workbench} {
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
