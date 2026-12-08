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

	if err := page.LoadURL("/settings/desktop"); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, whiteboxDesktopSettings)
	whiteboxWait(t, page, `(() => {
		const navigation = document.querySelector('.settings-navigation-header');
		const row = navigation.querySelector('.settings-brand-bar');
		const page = document.querySelector('[data-slot="page-top-bar"]');
		return getComputedStyle(navigation).getPropertyValue('--app-region').trim() === 'drag' &&
			!row.querySelector('img') && row.getBoundingClientRect().height > 0 &&
			Math.abs(row.getBoundingClientRect().height - page.getBoundingClientRect().height) <= 1;
	})()`)
	win.SetSize(720, 540)
	whiteboxWait(t, page, `innerWidth === 720 && (() => {
		const root = getComputedStyle(document.documentElement);
		const inset = parseFloat(root.getPropertyValue('--mygo-titlebar-inset-left'));
		const header = document.querySelector('.settings-mobile-header');
		const link = header?.querySelector('a');
		const bounds = link?.getBoundingClientRect();
		return inset > 0 && bounds?.left >= inset + 9 && getComputedStyle(header).display !== 'none' &&
			link.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
	})()`)

	if err := page.LoadURL("/desktop/workbench/local"); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, whiteboxDesktopWorkbench)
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
