package main

import (
	"testing"

	"github.com/LingX-AI/linksense/apps/desktop/locales"
)

func TestWindowsShellUsesLocalRoutesAndPlatformLabels(t *testing.T) {
	tx := locales.In("en-US")
	desktop := &Desktop{desktopWorkbench: true}
	app, tray := desktop.shellMenusForPlatform(tx, "windows")
	if desktopNewTaskPath(true) != "/desktop/workbench/local" ||
		desktopNewTaskPath(false) != "/conversations/new" {
		t.Fatal("new task route does not follow the active product surface")
	}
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
