package main

import (
	"testing"

	"github.com/LingX-AI/linksense/apps/desktop/locales"
	"github.com/egoist/mygo"
)

func TestWindowsShellUsesLocalRoutesAndPlatformLabels(t *testing.T) {
	tx := locales.In("en-US")
	desktop := &Desktop{desktopWorkbench: true}
	app, tray := desktop.shellMenusForPlatform(tx, "windows")
	if item := app.ItemByID("new-task"); item == nil || item.Accelerator != "Ctrl+N" {
		t.Fatalf("Windows new task menu = %+v", item)
	}
	if item := app.ItemByID("settings"); item == nil || item.Label != tx.Settings() ||
		item.Accelerator != "Ctrl+," {
		t.Fatalf("Windows settings menu = %+v", item)
	}
	if item := tray.ItemByID("close-to-tray"); item == nil || item.Label != tx.CloseToTrayWindows() {
		t.Fatalf("Windows tray preference = %+v", item)
	}
	if app.ItemByID("view-crash-reports") != nil || app.ItemByID("pause-computer") != nil ||
		app.ItemByID("stop-computer") != nil {
		t.Fatal("Windows menu exposes macOS-only actions")
	}
}

func TestServerChangeMenuAvailableBeforeSignInOnlyForGenericBuilds(t *testing.T) {
	d := &Desktop{}
	d.configure(testServerProfile("http://127.0.0.1:1"), &memoryCredentialStore{}, t.TempDir())

	for _, platform := range []string{"darwin", "windows"} {
		t.Run(platform, func(t *testing.T) {
			tx := locales.In("en-US")
			app, tray := d.shellMenusForPlatform(tx, platform)
			for _, menu := range []*mygo.Menu{app, tray} {
				item := menu.ItemByID("change-server")
				if item == nil || !item.IsVisible() || !item.IsEnabled() || item.Click == nil ||
					item.Label != "Change Server Address…" {
					t.Fatalf("server recovery menu unavailable before sign-in: %+v", item)
				}
			}
			if platform == "windows" {
				if file := app.Items()[1]; len(file.Submenu) < 2 ||
					file.Submenu[1] != app.ItemByID("change-server") {
					t.Fatal("server recovery is missing from the Windows File menu")
				}
			}

			d.fixedServer = true
			defer func() { d.fixedServer = false }()
			app, tray = d.shellMenusForPlatform(tx, platform)
			if app.ItemByID("change-server") != nil || tray.ItemByID("change-server") != nil {
				t.Fatal("the fixed-origin build allowed a server switch")
			}
		})
	}
}
