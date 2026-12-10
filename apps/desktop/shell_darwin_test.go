package main

import (
	"errors"
	"os"
	"testing"
	"time"

	"github.com/LingX-AI/linksense/apps/desktop/locales"
	"github.com/egoist/mygo"
)

func TestShellWorkbenchComputerStopRetiresOnlyTheWindowGrant(t *testing.T) {
	d, run, _, executor, response := localComputerFixture(t)
	tx := locales.In("en-US")
	app, tray := d.shellMenus(tx)
	if app.ItemByID("pause-computer") != nil {
		t.Fatal("the workbench exposes the obsolete Pause action")
	}
	if tray.ItemByID("pause-computer") != nil || tray.ItemByID("stop-computer") != nil {
		t.Fatal("the workbench tray exposes computer controls")
	}
	stop := app.ItemByID("stop-computer")
	if stop == nil || stop.Click == nil || !stop.IsEnabled() || !stop.IsVisible() ||
		stop.Label != tx.StopComputerControl() || stop.Accelerator != computerEmergencyStopAccelerator {
		t.Fatalf("the workbench Stop action is unavailable or misconfigured: %+v", stop)
	}

	approval := allowLocalComputerFixture(t, run, response, "observe", "computer_observe", `{}`)
	requestLocalComputerFixture(t, run.client, "next-observe", "computer_observe", `{}`)
	session := run.computer.session.(*localCodexComputerDarwin)
	session.mu.Lock()
	grant := session.grant
	session.mu.Unlock()
	if grant == nil {
		t.Fatal("the fixture could not acquire a window grant")
	}

	stop.Click(stop, nil)
	expectLocalComputerAnswer(t, response, "next-observe", "Cancel")
	awaitLocalComputerFixture(t, grant.done)
	if got := session.status(approval.ThreadID); got.State != "stopped" || got.TurnID != approval.TurnID {
		t.Fatalf("Stop did not retire the selected window: %+v", got)
	}
	if closed, _, _ := executor.snapshot(); !closed {
		t.Fatal("Stop left the window executor open")
	}
	if err := run.client.output.SetReadDeadline(time.Now().Add(100 * time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	if response.Scan() || !errors.Is(response.Err(), os.ErrDeadlineExceeded) {
		t.Fatalf("Stop sent an extra Codex frame or closed the transport: %q, %v", response.Text(), response.Err())
	}
	if lease, err := d.acquireLocalCodexUpdate(t.Context()); !errors.Is(err, errUpdateAdmissionBusy) {
		if lease != nil {
			lease.release()
		}
		t.Fatalf("Stop did not leave the Codex turn running: %v", err)
	}
}

func TestShellTrayMenuIsCompactAndStandard(t *testing.T) {
	desktop := &Desktop{}
	desktop.configure(testServerProfile("https://fixture.example.test"), &memoryCredentialStore{}, t.TempDir())
	for _, locale := range []string{"zh-CN", "en-US", "es-ES", "fr-FR", "ja-JP", "pt-BR"} {
		t.Run(locale, func(t *testing.T) {
			tx := locales.In(locale)
			_, tray := desktop.shellMenus(tx)
			items := tray.Items()
			want := []struct {
				id    string
				label string
			}{
				{"show-window", tx.ShowWindow()},
				{"new-task", tx.NewTask()},
				{"settings", tx.Preferences()},
				{"change-server", tx.ServerChangeTitle() + "…"},
				{"close-to-tray", tx.CloseToTray()},
				{"", ""},
				{"", tx.Quit()},
			}
			if len(items) != len(want) {
				t.Fatalf("tray has %d entries, want %d", len(items), len(want))
			}
			for index, expected := range want {
				if items[index].ID != expected.id || items[index].Label != expected.label {
					t.Fatalf("tray entry %d = id %q label %q, want id %q label %q",
						index, items[index].ID, items[index].Label, expected.id, expected.label)
				}
			}
			if tray.ItemByID("pause-computer") != nil || tray.ItemByID("stop-computer") != nil {
				t.Fatal("tray must not contain computer-control actions")
			}
		})
	}
}

// TestShellMenusKeepViewActionsWithoutPageZoom inspects the prepared MyGo menu
// tree. A bare RoleViewMenu expands to page zoom roles and their Cmd+Plus,
// Cmd+- and Cmd+0 accelerators, which the fixed-scale Mac window must not install.
// The native history actions live only in that View menu and use the WebView's
// own back/forward list.
func TestShellMenusKeepViewActionsWithoutPageZoom(t *testing.T) {
	pageZoomRoles := map[mygo.MenuRole]bool{
		mygo.RoleResetZoom: true,
		mygo.RoleZoomIn:    true,
		mygo.RoleZoomOut:   true,
	}
	pageZoomAccelerators := map[string]bool{
		"CmdOrCtrl+0":    true,
		"CmdOrCtrl+Plus": true,
		"CmdOrCtrl+=":    true,
		"CmdOrCtrl+-":    true,
	}
	wanted := []struct {
		role        mygo.MenuRole
		accelerator string
	}{
		{mygo.RoleToggleDevTools, "Alt+Cmd+I"},
		{mygo.RoleToggleFullScreen, "Ctrl+Cmd+F"},
		{mygo.RoleMinimize, "CmdOrCtrl+M"},
		{mygo.RoleZoom, ""},
	}
	for _, locale := range []string{"zh-CN", "en-US", "es-ES", "fr-FR", "ja-JP", "pt-BR"} {
		t.Run(locale, func(t *testing.T) {
			tx := locales.In(locale)
			app, tray := (&Desktop{}).shellMenus(tx)
			seen := map[mygo.MenuRole]bool{}
			var view *mygo.MenuItem
			var inspect func([]*mygo.MenuItem)
			inspect = func(items []*mygo.MenuItem) {
				for _, item := range items {
					if pageZoomRoles[item.Role] {
						t.Errorf("page zoom menu entry installed: role=%q accelerator=%q label=%q", item.Role, item.Accelerator, item.Label)
					}
					if item.Role == mygo.RoleReload || item.Role == mygo.RoleForceReload {
						t.Errorf("unguarded reload role installed: %q", item.Role)
					}
					if pageZoomAccelerators[item.Accelerator] {
						t.Errorf("page zoom shortcut installed: role=%q accelerator=%q label=%q", item.Role, item.Accelerator, item.Label)
					}
					if item.Role == mygo.RoleViewMenu {
						view = item
					}
					for _, want := range wanted {
						if item.Role != want.role {
							continue
						}
						seen[item.Role] = true
						if item.Accelerator != want.accelerator {
							t.Errorf("menu role %q has accelerator %q, want %q", item.Role, item.Accelerator, want.accelerator)
						}
					}
					inspect(item.Submenu)
				}
			}
			inspect(app.Items())
			inspect(tray.Items())

			if view == nil || view.Label == "" || view.Label == string(mygo.RoleViewMenu) {
				t.Fatalf("the native View menu lost its localized label: %+v", view)
			}
			for _, want := range wanted {
				if !seen[want.role] {
					t.Errorf("menu role %q is missing", want.role)
				}
			}
			for _, want := range []struct{ id, label, accelerator string }{
				{"reload", tx.ReloadPage(), "CmdOrCtrl+R"},
				{"force-reload", tx.ForceReloadPage(), "Shift+CmdOrCtrl+R"},
			} {
				item := app.ItemByID(want.id)
				if item == nil || item.Click == nil || item.Label != want.label || item.Accelerator != want.accelerator {
					t.Errorf("guarded reload menu %q does not preserve the localized label and shortcut", want.id)
				}
			}

			back, forward := app.ItemByID("history-back"), app.ItemByID("history-forward")
			if back == nil || back.Click == nil || forward == nil || forward.Click == nil {
				t.Fatal("the View menu is missing the native history actions")
			}
			if back.Label == "" || forward.Label == "" ||
				back.Label != tx.GoBack() || forward.Label != tx.GoForward() {
				t.Errorf("history labels = %q, %q, want %q, %q", back.Label, forward.Label, tx.GoBack(), tx.GoForward())
			}
			if back.Label == forward.Label {
				t.Errorf("back and forward share the label %q", back.Label)
			}
			if back.Accelerator != "Cmd+[" || forward.Accelerator != "Cmd+]" {
				t.Errorf("history shortcuts = %q, %q, want Cmd+[ and Cmd+]", back.Accelerator, forward.Accelerator)
			}
			if len(view.Submenu) < 3 || view.Submenu[0] != back || view.Submenu[1] != forward {
				t.Error("history actions must lead the View menu")
			}
			if tray.ItemByID("history-back") != nil || tray.ItemByID("history-forward") != nil {
				t.Error("history actions must not appear in the tray menu")
			}
		})
	}

	// A missing main window must not be created just to serve history.
	d := &Desktop{}
	app, _ := d.shellMenus(locales.In("en-US"))
	for _, id := range []string{"history-back", "history-forward"} {
		item := app.ItemByID(id)
		if item == nil || item.Click == nil {
			t.Fatalf("missing history action %q", id)
		}
		item.Click(item, nil)
	}
	if d.mainWindow() != nil {
		t.Fatal("a history action created a main window")
	}
}

func TestShellMenusPlaceCrashReportsAfterExportInAllLanguages(t *testing.T) {
	for locale, label := range map[string]string{
		"zh-CN": "查看崩溃报告…",
		"en-US": "View Crash Reports…",
		"es-ES": "Ver informes de errores…",
		"pt-BR": "Ver relatórios de falha…",
		"fr-FR": "Afficher les rapports de blocage…",
		"ja-JP": "クラッシュレポートを表示…",
	} {
		t.Run(locale, func(t *testing.T) {
			app, tray := (&Desktop{}).shellMenus(locales.In(locale))
			item := app.ItemByID("view-crash-reports")
			if item == nil || item.Click == nil {
				t.Fatal("the native menu has no crash reports action")
			}
			if item.Label != label || item.Accelerator != "" {
				t.Fatalf("crash reports label=%q shortcut=%q, want %q without a shortcut", item.Label, item.Accelerator, label)
			}
			if tray.ItemByID("view-crash-reports") != nil {
				t.Fatal("crash reports action must not appear in the tray menu")
			}
			for _, menu := range app.Items() {
				if menu.Role != mygo.RoleAppMenu {
					continue
				}
				for i, child := range menu.Submenu {
					if child.ID == "view-crash-reports" && i > 0 && menu.Submenu[i-1].ID == "export-diagnostics" {
						return
					}
				}
			}
			t.Fatal("crash reports action must directly follow diagnostics export in the LinkSense menu")
		})
	}
}

func TestShellMenusCrashReportsOpenConsoleOnlyOnClick(t *testing.T) {
	originalOpen, originalMessage := openCrashReportsPath, showCrashReportsMessage
	t.Cleanup(func() { openCrashReportsPath, showCrashReportsMessage = originalOpen, originalMessage })
	var opened []string
	var openErr error
	openCrashReportsPath = func(path string) error {
		opened = append(opened, path)
		return openErr
	}
	shown := make(chan mygo.MessageOptions, 2)
	showCrashReportsMessage = func(options mygo.MessageOptions) (mygo.MessageResult, error) {
		shown <- options
		return mygo.MessageResult{}, nil
	}

	d := &Desktop{window: &mygo.Window{}}
	app, _ := d.shellMenus(locales.In("zh-CN"))
	if len(opened) != 0 {
		t.Fatal("constructing the menu launched an application")
	}
	item := app.ItemByID("view-crash-reports")
	if item == nil || item.Click == nil {
		t.Fatal("the native menu has no crash reports action")
	}

	const console = "/System/Applications/Utilities/Console.app"
	item.Click(item, nil)
	if len(opened) != 1 || opened[0] != console {
		t.Fatalf("menu click opened %q, want only the system Console", opened)
	}
	select {
	case got := <-shown:
		t.Fatalf("successful launch showed an error dialog: %+v", got)
	default:
	}

	openErr = errors.New("native error with a private path")
	item.Click(item, nil)
	if len(opened) != 2 || opened[1] != console {
		t.Fatalf("failed click opened %q, want one more attempt to open Console", opened)
	}
	select {
	case got := <-shown:
		if got.Parent != d.window || got.Type != mygo.MessageError || got.Title != "" ||
			got.Message != "无法打开控制台" || got.Detail != "请从「应用程序」>「实用工具」打开「控制台」，再在边栏选择「崩溃报告」。" {
			t.Fatalf("launch failure must display only the localized manual fallback: %+v", got)
		}
	case <-time.After(time.Second):
		t.Fatal("failed launch did not show a fallback dialog")
	}

	d.quitting.Store(true)
	item.Click(item, nil)
	if len(opened) != 2 {
		t.Fatalf("quitting app launched another application: %q", opened)
	}
}
