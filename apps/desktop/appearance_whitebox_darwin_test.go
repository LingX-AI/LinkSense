//go:build desktop_whitebox

package main

import (
	"testing"

	"github.com/egoist/mygo"
)

type appearanceUiSurface struct {
	CSSFontSize    string `json:"cssFontSize"`
	InlineFontSize string `json:"inlineFontSize"`
	DataFontSize   string `json:"dataFontSize"`
	StoredFontSize string `json:"storedFontSize"`
	FontControl    bool   `json:"fontControl"`
	FontPreview    bool   `json:"fontPreview"`
	FontCopy       bool   `json:"fontCopy"`
	SampleCopy     bool   `json:"sampleCopy"`
}

const appearanceUiProbe = `(() => ({
	cssFontSize: getComputedStyle(document.documentElement).getPropertyValue("--app-ui-font-size").trim(),
	inlineFontSize: document.documentElement.style.getPropertyValue("--app-ui-font-size").trim(),
	dataFontSize: document.documentElement.dataset.uiFontSize || "",
	storedFontSize: localStorage.getItem("linksense.uiFontSize") || "",
	fontControl: document.querySelector("#appearance-font-size") !== null,
	fontPreview: document.querySelector(".appearance-font-size-control") !== null,
	fontCopy: document.body.innerText.includes("UI font size"),
	sampleCopy: document.body.innerText.includes("Your AI partner for knowledge, analysis, and everyday work.")
}))()`

func appearanceSurface(t *testing.T, page *mygo.Page) appearanceUiSurface {
	t.Helper()
	surface, err := mygo.EvalAs[appearanceUiSurface](page, appearanceUiProbe)
	if err != nil {
		t.Fatal(err)
	}
	return surface
}

func assertFixedAppearanceFontSize(t *testing.T, label string, surface appearanceUiSurface) {
	t.Helper()
	if surface.CSSFontSize != "14px" || surface.InlineFontSize != "14px" || surface.DataFontSize != "14" {
		t.Fatalf("%s did not keep the fixed 14px UI font: %+v", label, surface)
	}
	if surface.StoredFontSize != "18" {
		t.Fatalf("%s rewrote the stored font size: %+v", label, surface)
	}
}

// TestNativeAppearanceKeepsMacUiFontSizeFixed seeds the old persisted size,
// reloads the real WKWebView, and checks the document-start initialization plus
// the theme-only Settings page. It does not resize the native window.
func TestNativeAppearanceKeepsMacUiFontSizeFixed(t *testing.T) {
	nativeWhiteboxSession(t, true)
	desktop := nativeWhitebox.desktop
	desktop.openMainWindow()
	win := desktop.mainWindow()
	if win == nil {
		t.Fatal("the main window did not open")
	}
	t.Cleanup(win.Destroy)
	page := win.Page()
	if got := page.ZoomFactor(); got != 1 {
		t.Fatalf("the native main window did not start at 100%%: %v", got)
	}
	whiteboxWait(t, page, `location.pathname === "/desktop/workbench/local" &&
		document.querySelector('[data-slot="desktop-workbench"]') !== null`)
	if _, err := page.Eval(`localStorage.setItem("linksense.uiFontSize", "18"); localStorage.setItem("linksense.language", "en-US")`); err != nil {
		t.Fatal(err)
	}
	whiteboxReload(t, page)
	whiteboxWait(t, page, `location.pathname === "/desktop/workbench/local" &&
		document.querySelector('[data-slot="desktop-workbench"]') !== null`)
	assertFixedAppearanceFontSize(t, "the reloaded Mac app", appearanceSurface(t, page))

	if err := page.LoadURL("/settings/desktop"); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, whiteboxDesktopSettings)
	const appearance = `document.querySelector('[data-settings-section="appearance"]')`
	if _, err := page.Eval(appearance + `.click()`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, appearance+`?.getAttribute('aria-current') === 'true'`)
	surface := appearanceSurface(t, page)
	assertFixedAppearanceFontSize(t, "Desktop settings", surface)
	if surface.FontControl || surface.FontPreview || surface.FontCopy || surface.SampleCopy {
		t.Fatalf("Desktop settings retained the font-size control or copy: %+v", surface)
	}

	if _, err := page.Eval(`document.documentElement.dataset.theme = "dark"; document.documentElement.classList.add("dark")`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, `document.documentElement.classList.contains("dark")`)
	assertFixedAppearanceFontSize(t, "Desktop settings in dark", appearanceSurface(t, page))

	if _, err := page.Eval(`document.documentElement.dataset.theme = "light"; document.documentElement.classList.remove("dark")`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, `!document.documentElement.classList.contains("dark")`)
	assertFixedAppearanceFontSize(t, "Desktop settings in light", appearanceSurface(t, page))
}
