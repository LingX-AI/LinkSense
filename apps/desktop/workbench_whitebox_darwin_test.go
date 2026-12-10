//go:build desktop_whitebox

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"sync/atomic"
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

func TestNativeDesktopWorkbenchHistoryProtectsAnEditedFile(t *testing.T) {
	nativeWhiteboxSession(t, true)
	d := nativeWhitebox.desktop
	d.openMainWindow()
	win := d.mainWindow()
	t.Cleanup(win.Destroy)
	page := win.Page()
	whiteboxWait(t, page, whiteboxDesktopWorkbench)
	app, _ := d.shellMenus(locales.In("en-US"))
	const newTaskPath = "/desktop/workbench/local"
	const threadPath = desktopLocalCodexRoute + notificationConversationID
	threadRoute := fmt.Sprintf("location.pathname === %q", threadPath)
	newTaskRoute := fmt.Sprintf("location.pathname === %q", newTaskPath)

	setEditor := func(editor localCodexArtifactEditorState, saving bool) {
		mygo.RunOnMain(func() {
			d.localCodex.mu.Lock()
			defer d.localCodex.mu.Unlock()
			d.localCodex.setArtifactEditorStateLocked(editor, accountLease{})
			d.localCodex.artifactSaving = saving
		})
	}
	t.Cleanup(func() { setEditor(artifactEditorClean, false) })
	eval := func(script string) {
		t.Helper()
		if _, err := page.Eval(script); err != nil {
			t.Fatal(err)
		}
	}
	eval(`window.__historyDocument = "original"`)
	if err := desktopNavigate.Emit(win, threadPath); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, threadRoute+` && window.__historyDocument === "original"`)

	previous := showArtifactHistoryNotice
	t.Cleanup(func() { showArtifactHistoryNotice = previous })
	var prompts atomic.Int32
	showArtifactHistoryNotice = func(opts mygo.MessageOptions) (mygo.MessageResult, error) {
		tx := locales.In(desktopCurrentLocale())
		if opts.Parent != win || opts.Detail != tx.ArtifactHistoryBlocked() ||
			len(opts.Buttons) > 1 || len(opts.DestructiveButtons) != 0 {
			t.Errorf("history did not show an instruction to finish the edit: %+v", opts)
		}
		prompts.Add(1)
		return mygo.MessageResult{}, nil
	}

	setEditor(artifactEditorDirty, false)
	// Supply the Navigation API on older WebKit, but let WebKit and the
	// Workbench router perform the real same-document traversal.
	eval(fmt.Sprintf(`window.__historyTraversals = 0;
		void Object.defineProperty(window, "navigation", { configurable: true, value: {
			get currentEntry() { return { index: location.pathname === %q ? 1 : 0 }; },
			entries: () => [{key: "new-task", sameDocument: true}, {key: "thread", sameDocument: true}],
			traverseTo(key) {
				window.__historyTraversals++;
				if (key === "new-task") history.back();
				else if (key === "thread") history.forward();
				else throw new Error("unexpected entry");
				return { committed: Promise.resolve(), finished: Promise.resolve() };
			}
		}});`, threadPath))
	clickNativeMenuItem(t, app, "history-back")
	whiteboxWait(t, page, newTaskRoute+` && window.__historyDocument === "original" && window.__historyTraversals === 1`)
	clickNativeMenuItem(t, app, "history-forward")
	whiteboxWait(t, page, threadRoute+` && window.__historyDocument === "original" && window.__historyTraversals === 2`)
	if editor, _ := d.artifactEditorState(); editor != artifactEditorDirty || prompts.Load() != 0 {
		t.Fatalf("same-document traversal disturbed the native draft marker: editor=%s prompts=%d", editor, prompts.Load())
	}
	setEditor(artifactEditorClean, true)
	clickNativeMenuItem(t, app, "history-back")
	whiteboxWait(t, page, threadRoute+` && window.__historyDocument === "original" && window.__historyTraversals === 2`)
	if prompts.Load() != 0 {
		t.Fatalf("a native save let history show an unsaved edit notice: %d", prompts.Load())
	}
	setEditor(artifactEditorClean, false)
	if err := page.LoadURL(newTaskPath); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, whiteboxDesktopWorkbench+` && window.__historyDocument === undefined`)
	setEditor(artifactEditorDirty, false)
	eval(`window.__historyDocument = "replacement";
		void Object.defineProperty(window, "navigation", { configurable: true, value: undefined });`)
	clickNativeMenuItem(t, app, "history-back")
	if prompts.Load() != 1 {
		t.Fatalf("back with an unknown destination did not protect the draft: notices=%d", prompts.Load())
	}
	whiteboxWait(t, page, newTaskRoute+` && window.__historyDocument === "replacement"`)
	if editor, _ := d.artifactEditorState(); editor != artifactEditorDirty {
		t.Fatalf("blocking history traversal cleared the draft marker: %s", editor)
	}

	setEditor(artifactEditorClean, false)
	clickNativeMenuItem(t, app, "history-back")
	whiteboxWait(t, page, threadRoute)
	setEditor(artifactEditorDirty, false)
	eval(`void Object.defineProperty(window, "navigation", { configurable: true, value: {
		currentEntry: { index: 0 },
		entries: () => [{}, { sameDocument: false }],
		traverseTo() { window.__unexpectedTraverse = true; }
	}});`)
	clickNativeMenuItem(t, app, "history-forward")
	whiteboxWait(t, page, threadRoute+` && window.__unexpectedTraverse === undefined`)
	if prompts.Load() != 2 {
		t.Fatalf("forward across documents did not protect the draft: notices=%d", prompts.Load())
	}
	setEditor(artifactEditorClean, false)
	clickNativeMenuItem(t, app, "history-forward")
	whiteboxWait(t, page, whiteboxDesktopWorkbench)
	if prompts.Load() != 2 {
		t.Fatalf("clean traversal showed an unsaved edit notice: %d", prompts.Load())
	}

	// Dropped navigation requests do not produce a traversal or load event.
	eval(`window.__historyGo = history.go.bind(history); history.go = () => {};`)
	clickNativeMenuItem(t, app, "history-back")
	whiteboxWait(t, page, newTaskRoute+` &&
		mygo.call("Desktop.SetLocalCodexArtifactEditorState", "editing").then(() => true, () => false)`)
	eval(`history.go = window.__historyGo; return mygo.call("Desktop.SetLocalCodexArtifactEditorState", "clean");`)
	clickNativeMenuItem(t, app, "history-back")
	whiteboxWait(t, page, threadRoute)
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
