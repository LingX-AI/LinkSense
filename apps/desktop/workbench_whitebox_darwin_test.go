//go:build desktop_whitebox

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/LingX-AI/linksense/apps/desktop/locales"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/preferences"
)

func TestNativeDesktopWorkbenchShellUsesOnlyLocalRoutes(t *testing.T) {
	nativeWhiteboxSession(t, true)
	d := nativeWhitebox.desktop
	d.localCodex.mu.Lock()
	d.localCodex.searchDirs = []string{t.TempDir()}
	d.localCodex.mu.Unlock()
	t.Cleanup(func() {
		d.localCodex.mu.Lock()
		d.localCodex.searchDirs = nil
		d.localCodex.mu.Unlock()
	})
	d.openMainWindow()
	win := d.mainWindow()
	t.Cleanup(win.Destroy)
	page := win.Page()
	whiteboxWait(t, page, `location.pathname === "/desktop/workbench/local"`)
	app, tray := d.shellMenus(locales.In("en-US"))
	clickNativeMenuItem(t, app, "settings")
	whiteboxWait(t, page, whiteboxDesktopSettings)
	clickNativeMenuItem(t, app, "desktop-updates")
	whiteboxWait(t, page, whiteboxDesktopUpdateSettings)
	clickNativeMenuItem(t, tray, "new-task")
	whiteboxWait(t, page, `location.pathname === "/desktop/workbench/local" &&
		document.querySelector('[data-slot="desktop-workbench-settings-page"]') === null &&
		document.querySelector('[data-slot="desktop-workbench-cloud-link"]') === null`)
}

func TestNativeDesktopWorkbenchReportsRendererCommits(t *testing.T) {
	nativeWhiteboxSession(t, true)
	d := nativeWhitebox.desktop
	if !d.desktopWorkbench {
		d.desktopWorkbench = true
		t.Cleanup(func() { d.desktopWorkbench = false })
	}
	bin := t.TempDir()
	d.localCodex.mu.Lock()
	priorSearchDirs := d.localCodex.searchDirs
	d.localCodex.searchDirs = []string{bin}
	d.localCodex.mu.Unlock()
	t.Cleanup(func() {
		d.localCodex.mu.Lock()
		d.localCodex.searchDirs = priorSearchDirs
		d.localCodex.mu.Unlock()
	})

	waitForCommit := func(previous uint64) uint64 {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) {
			if count := d.performance.snapshot().RendererCommitCount; count > previous {
				return count
			}
			time.Sleep(25 * time.Millisecond)
		}
		t.Fatalf("built Workbench did not report a renderer commit after count %d", previous)
		return 0
	}
	beforeMount := d.performance.snapshot().RendererCommitCount
	d.openMainWindow()
	win := d.mainWindow()
	t.Cleanup(win.Destroy)
	page := win.Page()
	const toggle = `document.querySelector('[data-slot="desktop-workbench-toggle-sidebar"]')`
	whiteboxWait(t, page, toggle+`?.getAttribute("aria-expanded") === "true"`)
	afterMount := waitForCommit(beforeMount)
	if _, err := page.Eval(toggle + `.click()`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, toggle+`?.getAttribute("aria-expanded") === "false"`)
	waitForCommit(afterMount)
}

func clickNativeMenuItem(t *testing.T, menu *mygo.Menu, id string) {
	t.Helper()
	item := menu.ItemByID(id)
	if item == nil || item.Click == nil {
		t.Fatalf("missing menu action %q", id)
	}
	mygo.RunOnMain(func() { item.Click(item, nil) })
}

func TestNativeDesktopLocalWorkbenchCodexStates(t *testing.T) {
	nativeWhiteboxSession(t, true)
	d := nativeWhitebox.desktop
	bin := t.TempDir()
	d.localCodex.mu.Lock()
	d.localCodex.searchDirs = []string{bin}
	d.localCodex.mu.Unlock()
	t.Cleanup(func() {
		d.localCodex.mu.Lock()
		d.localCodex.searchDirs = nil
		d.localCodex.mu.Unlock()
		_ = preferences.Delete(localCodexPathPreference)
	})
	codex := filepath.Join(bin, "codex")
	if err := preferences.Set(localCodexPathPreference, filepath.Join(bin, "removed-codex")); err != nil {
		t.Fatal(err)
	}

	d.openMainWindow()
	win := d.mainWindow()
	t.Cleanup(win.Destroy)
	page := win.Page()
	setup := `document.querySelector('[data-slot="desktop-workbench-codex-setup"]')`
	whiteboxWait(t, page, `location.pathname === "/desktop/workbench/local" && `+setup+`?.dataset.state === "missing"`)
	whiteboxWait(t, page, `document.querySelector('[data-slot="desktop-workbench-cloud-link"]') === null &&
		document.querySelector('[data-slot="desktop-workbench-notifications"]') === null`)
	captureWorkbenchPage(t, win, "local-codex-setup")
	assertLocalWorkbenchTitlebar(t, win)

	if err := os.WriteFile(codex, []byte("#!/bin/sh\nprintf 'codex-cli 0.171.0\\n'\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	clickLocalWorkbenchButton(t, page, setup, "Check again")
	whiteboxWait(t, page, setup+`?.dataset.state === "outdated" && `+setup+`.innerText.includes("0.171.0")`)
	captureWorkbenchPage(t, win, "local-codex-outdated")

	if err := os.WriteFile(codex, []byte("#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then printf 'codex-cli 0.174.0\\n'; exit 0; fi\nexit 1\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	clickLocalWorkbenchButton(t, page, setup, "Check again")
	whiteboxWait(t, page, setup+`?.dataset.state === "unavailable"`)
	captureWorkbenchPage(t, win, "local-codex-unavailable")
	assertLocalWorkbenchTitlebar(t, win)
}

func clickLocalWorkbenchButton(t *testing.T, page *mygo.Page, container, label string) {
	t.Helper()
	expression := `Array.from(` + container + `.querySelectorAll("button")).find(button => button.textContent.includes(` + fmt.Sprintf("%q", label) + `))`
	whiteboxWait(t, page, expression+` !== undefined`)
	if _, err := page.Eval(expression + `.click()`); err != nil {
		t.Fatal(err)
	}
}

func assertLocalWorkbenchTitlebar(t *testing.T, win *mygo.Window) {
	t.Helper()
	page := win.Page()
	const layout = `(() => {
		const root = getComputedStyle(document.documentElement)
		const inset = parseFloat(root.getPropertyValue("--mygo-titlebar-inset-left"))
		const bottom = parseFloat(root.getPropertyValue("--mygo-titlebar-controls-bottom"))
		const header = document.querySelector('[data-slot="desktop-workbench-titlebar"]')
		const buttons = ["search", "toggle-sidebar"].map((name) =>
			header?.querySelector('[data-slot="desktop-workbench-' + name + '"]'))
		const footer = document.querySelector('[data-slot="desktop-workbench-sidebar-footer"]')?.getBoundingClientRect()
		return inset > 0 && bottom > 0 &&
			document.querySelector('[data-slot^="desktop-workbench-brand"]') === null &&
			getComputedStyle(header).getPropertyValue("--app-region").trim() === "drag" &&
			buttons.every((button) => {
				if (!button || getComputedStyle(button).getPropertyValue("--app-region").trim() !== "no-drag") return false
				const bounds = button.getBoundingClientRect()
				const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
				return bounds.left >= inset && button.contains(hit)
			}) &&
			footer && Math.abs(footer.bottom - innerHeight) <= 1 &&
			root.getPropertyValue("--app-ui-font-size").trim() === "14px" &&
			document.documentElement.scrollWidth <= window.innerWidth
	})()`
	if win.Page().ZoomFactor() != 1 || win.Bounds() != win.ContentBounds() {
		t.Fatal("the native workbench must fill its immersive window at 100% zoom")
	}
	whiteboxWait(t, page, layout)
	frame := win.Bounds()
	win.SetBounds(mygo.Rectangle{X: frame.X, Y: frame.Y, Width: desktopMinimumWindowWidth, Height: 600})
	whiteboxWait(t, page, fmt.Sprintf(`window.innerWidth <= 730 && %s`, layout))
	win.SetBounds(frame)
}
