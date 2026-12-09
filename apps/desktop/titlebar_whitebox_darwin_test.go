//go:build desktop_whitebox

package main

import (
	"fmt"
	"math"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

const workbenchTitlebar = `document.querySelector('[data-slot="desktop-workbench-titlebar"]')`
const workbenchSidebarToggle = `document.querySelector('[data-slot="desktop-workbench-toggle-sidebar"]')`

func TestNativeImmersiveTitleBarKeepsLocalControlsAndTopAreaUsable(t *testing.T) {
	nativeWhiteboxSession(t, true)
	d := nativeWhitebox.desktop
	d.openMainWindowInSession(mygo.NewEphemeralSession())
	win := d.mainWindow()
	t.Cleanup(win.Destroy)
	page := win.Page()
	whiteboxWait(t, page, whiteboxDesktopWorkbench)
	win.SetSize(1200, 800)
	whiteboxWait(t, page, `window.innerWidth === 1200 && window.innerHeight === 800`)
	assertLocalWorkbenchTitlebar(t, win)
	whiteboxWait(t, page, `window.innerWidth === 1200 && window.innerHeight === 800`)

	if _, err := page.Eval(workbenchSidebarToggle + `.click()`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, workbenchSidebarToggle+`?.getAttribute('aria-expanded') === 'false'`)
	assertTitlebarControls(t, page, true)
	win.SetSize(720, 540)
	whiteboxWait(t, page, `window.innerWidth === 720 && window.innerHeight === 540`)
	assertTitlebarControls(t, page, true)
	win.SetSize(1200, 800)
	whiteboxWait(t, page, `window.innerWidth === 1200 && window.innerHeight === 800`)

	// The platform marker is what enables the Mac drag regions and padding.
	for _, platform := range []string{"windows", ""} {
		setDesktopMarker(t, page, platform)
		whiteboxWait(t, page, `getComputedStyle(`+workbenchTitlebar+`).getPropertyValue('--app-region').trim() === ''`)
	}
	setDesktopMarker(t, page, "darwin")
	assertTitlebarControls(t, page, true)

	// Settle the actual AppKit transition before checking WKWebView coordinates.
	mygo.App.Focus()
	win.Focus()
	if diagnostic, _ := exec.CommandContext(t.Context(), "ioreg", "-n", "Root", "-d1").Output(); strings.Contains(string(diagnostic), `"IOConsoleLocked" = Yes`) || strings.Contains(string(diagnostic), `"CGSSessionScreenIsLocked"=Yes`) {
		t.Fatal("real macOS title-bar fullscreen verification requires an unlocked console session")
	}
	transitionNativeTitlebarFullscreen(t, win, true)
	assertTitlebarControls(t, page, false)
	transitionNativeTitlebarFullscreen(t, win, false)
	assertTitlebarControls(t, page, true)

	whiteboxSignOut(t, t.Context(), page)
	const authLayout = `document.querySelector('[data-slot="account-access-layout"]')`
	const authRow = `document.querySelector('.account-access-top-row')`
	assertPublicTitlebarDrag(t, page, authLayout)
	whiteboxWait(t, page, `(() => {
		const row = `+authRow+`;
		const button = row?.querySelector('button');
		const bounds = button?.getBoundingClientRect();
		const inset = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--mygo-titlebar-inset-left'));
		return bounds?.left >= inset && getComputedStyle(row).getPropertyValue('--app-region').trim() === 'drag' &&
			button.tabIndex === 0 && !button.disabled &&
			button.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
	})()`)
	if _, err := page.Eval(authRow + `.querySelector('button').click()`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, `document.querySelector('[role="listbox"]') !== null`)

	nativeWhitebox.bootstrapFail.Store(true)
	t.Cleanup(func() { nativeWhitebox.bootstrapFail.Store(false) })
	whiteboxReload(t, page)
	assertPublicTitlebarDrag(t, page, `document.querySelector('[data-slot="public-failure-screen"]')`)
}

func TestNativeDesktopSettingsSearchAndLayout(t *testing.T) {
	nativeWhiteboxSession(t, true)
	d := nativeWhitebox.desktop
	d.openMainWindowInSession(mygo.NewEphemeralSession())
	win := d.mainWindow()
	t.Cleanup(win.Destroy)
	page := win.Page()
	whiteboxWait(t, page, whiteboxDesktopWorkbench)

	const settingsTrigger = `document.querySelector('[data-slot="desktop-workbench-settings"]')`
	const settingsDialog = `document.querySelector('[data-slot="desktop-workbench-settings-page"]')?.closest('[role="dialog"]')`
	const searchField = settingsDialog + `?.querySelector('input[type="search"]')`
	const searchResult = settingsDialog + `?.querySelector('[role="option"]')`
	const shortcutSelector = settingsDialog + `?.querySelector('[data-setting="desktopWorkbench.settings.sendShortcut"] button')`
	const closeSettings = settingsDialog + `?.querySelector('[data-slot="dialog-close"]')`
	if _, err := page.Eval(`window.__settingsWorkbench = document.querySelector('[data-slot="desktop-workbench"]'); ` + settingsTrigger + `.click()`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, whiteboxDesktopSettings+` && document.activeElement === `+searchField)
	const isHittable = `(control) => {
		if (!control) return false;
		const rect = control.getBoundingClientRect();
		return rect.width > 0 && rect.height > 0 &&
			control.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
	}`
	for _, size := range [][2]int{{1200, 800}, {900, 600}, {720, 540}} {
		win.SetSize(size[0], size[1])
		whiteboxWait(t, page, fmt.Sprintf(`innerWidth === %d && innerHeight === %d && (() => {
			const dialog = %s;
			const content = dialog?.querySelector('[data-slot="desktop-settings-content"]');
			if (!content) return false;
			const bounds = dialog.getBoundingClientRect();
			const pane = content.getBoundingClientRect();
			const titlebarHeight = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--mygo-titlebar-height'));
			const controls = Array.from(dialog.querySelectorAll('input[type="search"], [data-settings-section], [data-slot="dialog-close"]'));
			const hittable = %s;
			const unreachable = controls.filter(control => control.tabIndex < 0 || !hittable(control))
				.map(control => control.dataset.settingsSection || control.dataset.slot);
			const valid = titlebarHeight > 0 && bounds.top >= titlebarHeight && bounds.left >= 0 &&
				bounds.right <= innerWidth && bounds.bottom <= innerHeight &&
				pane.width > 0 && pane.height > 0 && pane.left >= bounds.left && pane.right <= bounds.right &&
				pane.top > bounds.top && pane.bottom <= bounds.bottom &&
				getComputedStyle(content).overflowY === 'auto' && content.scrollWidth <= content.clientWidth + 1 &&
				controls.length === 9 && unreachable.length === 0 && document.documentElement.scrollWidth <= innerWidth;
			return valid || {bounds: bounds.toJSON(), pane: pane.toJSON(), titlebarHeight, unreachable, controls: controls.length, contentWidth: content.scrollWidth, contentViewport: content.clientWidth};
		})()`, size[0], size[1], settingsDialog, isHittable))
		if _, err := page.Eval(`(() => {
			const input = ` + searchField + `;
			input.focus();
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "Send shortcut");
			input.dispatchEvent(new Event("input", { bubbles: true }));
		})()`); err != nil {
			t.Fatal(err)
		}
		whiteboxWait(t, page, `(`+isHittable+`)(`+searchResult+`)`)
		if _, err := page.Eval(searchResult + `.click()`); err != nil {
			t.Fatal(err)
		}
		whiteboxWait(t, page, `document.activeElement === `+shortcutSelector+` && (`+isHittable+`)(`+shortcutSelector+`)`)
	}
	if _, err := page.Eval(closeSettings + `.click()`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, whiteboxDesktopWorkbench+` && !`+settingsDialog+` &&
		window.__settingsWorkbench === document.querySelector('[data-slot="desktop-workbench"]') &&
		document.activeElement === `+settingsTrigger)
}

func setDesktopMarker(t *testing.T, page *mygo.Page, platform string) {
	t.Helper()
	expression := `delete document.documentElement.dataset.desktopPlatform`
	if platform != "" {
		expression = fmt.Sprintf(`document.documentElement.dataset.desktopPlatform = %q`, platform)
	}
	if _, err := page.Eval(expression); err != nil {
		t.Fatal(err)
	}
}

func assertPublicTitlebarDrag(t *testing.T, page *mygo.Page, expression string) {
	t.Helper()
	const region = `element => getComputedStyle(element).getPropertyValue('--app-region').trim()`
	for _, platform := range []string{"darwin", "windows", "", "darwin"} {
		setDesktopMarker(t, page, platform)
		surface, child := "", ""
		if platform == "darwin" {
			surface, child = "drag", "no-drag"
		}
		whiteboxWait(t, page, fmt.Sprintf(`(() => {
			const surface = %s;
			const region = %s;
			return !!surface && region(surface) === %q && region(surface.firstElementChild) === %q;
		})()`, expression, region, surface, child))
	}
}

func assertTitlebarControls(t *testing.T, page *mygo.Page, nativeControls bool) {
	t.Helper()
	whiteboxWait(t, page, fmt.Sprintf(`(() => {
		const css = getComputedStyle(document.documentElement);
		const px = name => parseFloat(css.getPropertyValue(name)) || 0;
		const inset = px('--mygo-titlebar-inset-left');
		const bottom = px('--mygo-titlebar-controls-bottom');
		const height = px('--mygo-titlebar-height');
		const hasControls = %t;
		const nativeLane = hasControls
			? inset >= 66 && bottom >= 1 && Math.abs(height - bottom - 14) <= 1
			: !inset && !bottom && !height;
		const header = %s;
		const bounds = header?.getBoundingClientRect();
		const toggle = %s;
		const collapsed = toggle?.getAttribute('aria-expanded') === 'false';
		const remoteControl = header?.querySelector('button[aria-label="Desktop control"]');
		const region = element => getComputedStyle(element).getPropertyValue('--app-region').trim();
		const controls = Array.from(header?.querySelectorAll('a, button') ?? [], control => {
			const rect = control.getBoundingClientRect();
			return {
				rect: rect.toJSON(), tabIndex: control.tabIndex, disabled: control.disabled === true, region: region(control),
				hit: control.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)),
			};
		});
		const valid = nativeLane && !!bounds && region(header) === 'drag' &&
			Math.abs(bounds.height - Math.max(40, height)) <= 1 &&
			controls.length === (collapsed ? 5 : 2) && !!remoteControl === collapsed &&
			controls.every(control => control.rect.left - 4 >= inset &&
				control.rect.top >= bounds.top && control.rect.bottom <= bounds.bottom &&
				control.tabIndex === 0 && !control.disabled && control.region === 'no-drag' && control.hit);
		return valid || {inset, bottom, height, bounds: bounds?.toJSON(), region: header && region(header), controls};
	})()`, nativeControls, workbenchTitlebar, workbenchSidebarToggle))
}

func transitionNativeTitlebarFullscreen(t *testing.T, win *mygo.Window, enter bool) {
	t.Helper()
	done := make(chan struct{}, 1)
	finished := func() { done <- struct{}{} }
	var off func()
	if enter {
		off = win.OnEnterFullScreen(finished)
	} else {
		off = win.OnLeaveFullScreen(finished)
	}
	defer off()
	win.SetFullScreen(enter)
	select {
	case <-done:
	case <-time.After(20 * time.Second):
		t.Fatalf("macOS did not complete fullscreen transition: wanted=%t active=%t focused=%t", enter, mygo.App.IsActive(), win.IsFocused())
	}
	if processed := win.IsFullScreen(); processed != enter {
		t.Fatalf("macOS reported fullscreen=%t after transition to %t", processed, enter)
	}
	if math.Abs(win.Page().ZoomFactor()-1) > 0.001 {
		t.Fatal("the native fullscreen transition changed the page zoom")
	}
}
