//go:build desktop_whitebox

package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/egoist/mygo"
)

func TestNativeCloudWorkbench(t *testing.T) {
	const (
		id         = "20000000-0000-4000-8000-000000000001"
		turnID     = "20000000-0000-4000-8000-000000000002"
		userID     = "20000000-0000-4000-8000-000000000003"
		replyID    = "20000000-0000-4000-8000-000000000004"
		cloudTitle = "Synthetic cloud task"
		priorReply = "The server kept this earlier reply."
		followUp   = "Continue the cloud task from Desktop."
		nextReply  = "The server stored the new reply."
		timestamp  = "2026-07-11T08:00:00Z"
		path       = "/conversations/" + id
		apiPath    = "/api/v1" + path
		picker     = `[data-slot="desktop-execution-picker"]`
		editor     = `#desktop-workbench-main form.composer-shell textarea`
		send       = `#desktop-workbench-main form.composer-shell button[type="submit"]`
		webHost    = "/cloud-workbench-browser-fixture"
	)
	nativeWhiteboxSession(t, true)
	d := nativeWhitebox.desktop
	bin := t.TempDir()
	d.localCodex.mu.Lock()
	previousDirs := d.localCodex.searchDirs
	d.localCodex.searchDirs = []string{bin}
	d.localCodex.mu.Unlock()
	t.Cleanup(func() {
		d.localCodex.mu.Lock()
		d.localCodex.searchDirs = previousDirs
		d.localCodex.mu.Unlock()
	})

	dist := os.Getenv("LINKSENSE_DESKTOP_WEB_DIST")
	files := http.FileServer(http.Dir(dist))
	var lists, desktopReads, webReads, submissions, streams atomic.Int32
	task := func() map[string]any {
		return map[string]any{
			"id": id, "title": cloudTitle, "project_id": nil,
			"updated_at": timestamp, "execution_status": "completed",
		}
	}
	fixture := nativeWhiteboxAPI(func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path == "/api/v1/system/bootstrap" && r.Header.Get(desktopProtocolHeader) == desktopProtocolVersion {
			return encodeCloudWhiteboxResponse(w, map[string]any{
				"initialized": true, "system_name": "LinkSense", "default_language": "en-US",
				"desktop_cloud_tasks": true,
			})
		}
		// MyGo's bridge is available only to the outer document. The same-origin
		// iframe loads the built Web UI with a separate browser cookie jar.
		switch r.URL.Path {
		case webHost:
			http.SetCookie(w, &http.Cookie{
				Name: refreshCookieName, Value: strings.Repeat("a", 64),
				Path: "/api/v1/auth", HttpOnly: true,
			})
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = fmt.Fprintf(w, `<!doctype html><iframe id="web-client" title="Web client" src=%q width="1180" height="770"></iframe>`, path)
			return true
		case path:
			w.Header().Del("Content-Type")
			http.ServeFile(w, r, filepath.Join(dist, "index.html"))
			return true
		}
		if strings.HasPrefix(r.URL.Path, "/assets/") || r.URL.Path == "/build-info.json" {
			w.Header().Del("Content-Type")
			files.ServeHTTP(w, r)
			return true
		}
		var data any
		switch r.URL.Path {
		case "/api/v1/me/model-preference", apiPath + "/model-preference":
			data = map[string]any{
				"configured": true, "default_model": "fixture-model",
				"selected_model": "fixture-model", "selected_reasoning_effort": "low",
				"models": []map[string]any{{
					"id": "fixture-model", "display_name": "Fixture model", "enabled": true,
					"default_reasoning_effort": "low", "supported_reasoning_efforts": []string{"low"},
				}},
			}
		case "/api/v1/conversations":
			data = map[string]any{"items": []map[string]any{task()}, "next_cursor": nil}
		case apiPath:
			detail := task()
			messages := []map[string]any{{
				"id": "20000000-0000-4000-8000-000000000005", "role": "assistant",
				"content_text": priorReply, "created_at": timestamp,
			}}
			if submissions.Load() > 0 {
				messages = append(messages,
					map[string]any{"id": userID, "role": "user", "content_text": followUp, "turn_id": turnID, "created_at": timestamp},
					map[string]any{"id": replyID, "role": "assistant", "content_text": nextReply, "turn_id": turnID, "created_at": timestamp},
				)
				detail["turns"] = []map[string]any{{"id": turnID, "status": "completed"}}
			}
			detail["messages"] = messages
			data = detail
		case apiPath + "/sensitive-data":
			data = map[string]string{"status": "idle"}
		case apiPath + "/events":
			if !browserAuthorized(w, r) {
				return true
			}
			if r.Method != http.MethodGet || r.Header.Get("Accept") != "text/event-stream" {
				t.Error("cloud history requested events without SSE negotiation")
				w.WriteHeader(http.StatusBadRequest)
				return true
			}
			streams.Add(1)
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = fmt.Fprint(w, ": fixture connected\n\n")
			return true
		case apiPath + "/turns":
			if !browserAuthorized(w, r) {
				return true
			}
			var input struct {
				Text string `json:"input_text"`
				Key  string `json:"idempotency_key"`
			}
			if r.Method != http.MethodPost || r.Header.Get(desktopProtocolHeader) != desktopProtocolVersion ||
				json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&input) != nil ||
				input.Text != followUp || input.Key == "" {
				t.Error("the cloud continuation did not submit the expected text and operation ID")
				w.WriteHeader(http.StatusBadRequest)
				return true
			}
			submissions.Add(1)
			w.WriteHeader(http.StatusAccepted)
			return encodeCloudWhiteboxResponse(w, map[string]any{"turn_id": turnID, "status": "running", "accepted": true})
		default:
			return false
		}
		if !browserAuthorized(w, r) {
			return true
		}
		if r.Method != http.MethodGet {
			t.Errorf("unexpected %s on a cloud read route", r.Method)
			w.WriteHeader(http.StatusMethodNotAllowed)
			return true
		}
		native := r.Header.Get(desktopProtocolHeader) == desktopProtocolVersion
		switch {
		case native && r.URL.Path == "/api/v1/conversations":
			lists.Add(1)
		case native && r.URL.Path == apiPath:
			desktopReads.Add(1)
		case !native && r.URL.Path == apiPath:
			if r.Header.Get("X-Linksense-Client-Build") == "" {
				t.Error("Web detail did not negotiate the browser build contract")
				w.WriteHeader(http.StatusBadRequest)
				return true
			}
			webReads.Add(1)
		}
		return encodeCloudWhiteboxResponse(w, data)
	})
	nativeWhitebox.api.Store(&fixture)
	t.Cleanup(func() { nativeWhitebox.api.Store(nil) })

	d.openMainWindowInSession(mygo.NewEphemeralSession())
	win := d.mainWindow()
	t.Cleanup(win.Destroy)
	page := win.Page()
	whiteboxWait(t, page, whiteboxDesktopWorkbench)
	whiteboxWait(t, page, `document.querySelector('[data-slot="desktop-workbench-codex-setup"]')?.dataset.state === "missing"`)
	if lists.Load() != 0 {
		t.Fatal("the device pane fetched cloud history before switching")
	}
	click := func(selector string) {
		t.Helper()
		query := fmt.Sprintf("document.querySelector(%q)", selector)
		whiteboxWait(t, page, query+`?.matches('a[href], button:enabled, [role="menuitemradio"]:not([aria-disabled="true"])') === true`)
		if _, err := page.Eval(query + `.click()`); err != nil {
			t.Fatal(err)
		}
	}
	setDraft := func(text string) {
		t.Helper()
		whiteboxWait(t, page, fmt.Sprintf(`document.querySelector(%q)?.disabled === false`, editor))
		if _, err := page.Eval(fmt.Sprintf(`(() => {
			const field = document.querySelector(%q)
			Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, %q)
			field.dispatchEvent(new Event("input", { bubbles: true }))
		})()`, editor, text)); err != nil {
			t.Fatal(err)
		}
		whiteboxWait(t, page, fmt.Sprintf(`document.querySelector(%q)?.getAttribute("aria-disabled") === "false"`, send))
	}

	click(picker)
	click(`[role="menu"] [role="menuitemradio"][aria-checked="false"]`)
	whiteboxWait(t, page, `location.pathname === "/conversations/new" &&
		document.querySelector('[data-slot="desktop-workbench"][data-pane="cloud"]') !== null`)
	assertNativeCloudComposerLayout(t, win, true)
	click(`#desktop-workbench-sidebar nav a[href="/desktop/workbench/local"]`)
	whiteboxWait(t, page, whiteboxDesktopWorkbench)
	whiteboxWait(t, page, `document.querySelector('#desktop-workbench-sidebar a[href="`+path+`"]') === null`)
	click(`#desktop-workbench-sidebar nav a[href="/conversations/new"]`)

	const link = `#desktop-workbench-sidebar a[href="` + path + `"]`
	click(link)
	whiteboxWait(t, page, fmt.Sprintf(`location.pathname === %q &&
		document.querySelector(%q)?.getAttribute("aria-current") === "page" &&
		document.querySelector("#desktop-workbench-main").innerText.includes(%q)`, path, link, priorReply))
	setDraft(followUp)
	assertNativeCloudComposerLayout(t, win, false)
	click(send)
	whiteboxWait(t, page, fmt.Sprintf(`document.querySelector("#desktop-workbench-main")?.innerText.includes(%q) === true`, nextReply))
	if submissions.Load() != 1 || desktopReads.Load() == 0 || streams.Load() == 0 {
		t.Fatalf("cloud requests did not reach the fixture: submissions=%d details=%d streams=%d",
			submissions.Load(), desktopReads.Load(), streams.Load())
	}

	browserURL := nativeWhitebox.server.URL + webHost
	web := mygo.NewWindow(mygo.WindowOptions{
		Title: "LinkSense Web fixture", Width: 1200, Height: 800,
		Page: mygo.PageOptions{Session: mygo.NewEphemeralSession(), Untrusted: true},
	})
	t.Cleanup(web.Destroy)
	web.Page().OnWillNavigate(func(event *mygo.NavigateEvent) {
		if event.URL != browserURL {
			event.PreventDefault()
		}
	})
	if err := web.Page().LoadURL(browserURL); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if !t.Failed() {
			return
		}
		diagnostic, err := web.Page().Eval(`(() => {
			const app = document.getElementById("web-client")?.contentWindow
			return { path: app?.location.pathname, bridge: typeof app?.mygo, content: app?.document.body?.innerText.slice(0, 500) }
		})()`)
		t.Logf("Web fixture frame state: %v, %v; Web detail requests=%d", diagnostic, err, webReads.Load())
	})
	whiteboxWait(t, web.Page(), `document.getElementById("web-client") !== null`)
	whiteboxWait(t, web.Page(), fmt.Sprintf(`(() => {
		const app = document.getElementById("web-client")?.contentWindow
		return app?.mygo === undefined && app?.location.pathname === %q &&
			app?.document.body?.innerText.includes(%q) === true
	})()`, path, nextReply))
	if webReads.Load() == 0 || submissions.Load() != 1 {
		t.Fatal("the Web client did not read the Desktop task over the browser protocol")
	}
}

func encodeCloudWhiteboxResponse(w http.ResponseWriter, data any) bool {
	_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": data})
	return true
}

func assertNativeCloudComposerLayout(t *testing.T, win *mygo.Window, newTask bool) {
	t.Helper()
	page := win.Page()
	for _, size := range [][2]int{{720, 540}, {1200, 800}} {
		win.SetSize(size[0], size[1])
		whiteboxWait(t, page, fmt.Sprintf(`innerWidth === %d && innerHeight === %d`, size[0], size[1]))
		for _, expanded := range []bool{false, true} {
			toggle := workbenchSidebarToggle + `.getAttribute("aria-expanded")`
			if _, err := page.Eval(fmt.Sprintf(`(() => {
				if (%s !== "%t") %s.click()
			})()`, toggle, expanded, workbenchSidebarToggle)); err != nil {
				t.Fatal(err)
			}
			whiteboxWait(t, page, fmt.Sprintf(`(() => {
				const expanded = %t
				const sidebar = document.getElementById("desktop-workbench-sidebar")
				const main = document.getElementById("desktop-workbench-main")
				const form = main?.querySelector("form.composer-shell")
				const toolbar = form?.querySelector('[data-slot="composer-toolbar"]')?.getBoundingClientRect()
				const formBounds = form?.getBoundingClientRect()
				const controls = [
					form?.querySelector("textarea"),
					form?.querySelector('button[aria-label="Choose model and reasoning effort"]'),
					form?.querySelector('button[type="submit"]'),
				]
				if (%t) controls.push(form?.querySelector('[data-slot="desktop-execution-picker"]'))
				const hittable = control => {
					const bounds = control?.getBoundingClientRect()
					return bounds && bounds.width > 0 && bounds.height > 0 &&
						bounds.left >= 0 && bounds.right <= innerWidth &&
						bounds.top >= 0 && bounds.bottom <= innerHeight &&
						control.contains(document.elementFromPoint(
							bounds.left + bounds.width / 2, bounds.top + bounds.height / 2))
				}
				const mainBottom = main?.getBoundingClientRect().bottom
				return sidebar && sidebar.hidden === !expanded &&
					Math.abs(mainBottom - innerHeight) <= 1 &&
					(!expanded || Math.abs(sidebar.getBoundingClientRect().bottom - mainBottom) <= 1) &&
					document.documentElement.scrollWidth <= innerWidth && main.scrollWidth <= main.clientWidth &&
					formBounds && toolbar && toolbar.left >= formBounds.left && toolbar.right <= formBounds.right &&
					toolbar.bottom <= formBounds.bottom && controls.every(hittable)
			})()`, expanded, newTask))
		}
	}
}
