//go:build desktop_whitebox

package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/preferences"
)

func TestNativeDesktopWorkbenchCloudFilesWithoutCodex(t *testing.T) {
	nativeWhiteboxSession(t, true)
	d := nativeWhitebox.desktop
	d.desktopWorkbench = true
	bin := t.TempDir()
	d.localCodex.mu.Lock()
	d.localCodex.searchDirs = []string{bin}
	d.localCodex.mu.Unlock()
	t.Cleanup(func() {
		d.desktopWorkbench = false
		d.localCodex.mu.Lock()
		d.localCodex.searchDirs = nil
		d.localCodex.mu.Unlock()
		_ = preferences.Delete(localCodexPathPreference)
	})
	codex := filepath.Join(bin, "codex")
	if err := preferences.Set(localCodexPathPreference, filepath.Join(bin, "removed-codex")); err != nil {
		t.Fatal(err)
	}

	const message = "This message was generated on the cloud fixture."
	const liveMessage = "The desktop received a live update from the cloud."
	const historyEntries = 120
	const liveMessageID = "60000000-0000-4000-8000-000000000100"
	const legacyID = "30000000-0000-4000-8000-000000000001"
	const legacyTitle = "Archived legacy desktop row"
	publishMessage := make(chan struct{})
	finishFirstStream := make(chan struct{})
	firstStreamStarted := make(chan struct{})
	reconnectCursor := make(chan string, 1)
	terminalRead := make(chan struct{}, 1)
	var previews, downloads, streams, unexpectedWrites atomic.Int32
	var persisted, completed atomic.Bool
	cloudPath := "/api/v1/conversations/" + cloudConversation
	fixture := nativeWhiteboxAPI(func(w http.ResponseWriter, r *http.Request) bool {
		if r.Method != http.MethodGet &&
			(r.URL.Path == "/api/v1/conversations" || r.URL.Path == "/api/v1/desktop/devices/register" ||
				r.URL.Path == localModelGrantPath) {
			unexpectedWrites.Add(1)
			w.WriteHeader(http.StatusMethodNotAllowed)
			return true
		}
		if (strings.HasPrefix(r.URL.Path, "/api/v1/conversations/") || r.URL.Path == "/api/v1/conversations") &&
			r.URL.Query().Get("execution_target") != "cloud" {
			t.Errorf("cloud workbench requested an unscoped resource: %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
			return true
		}
		status := "running"
		if completed.Load() {
			status = "completed"
		}
		cloud := map[string]any{
			"id": cloudConversation, "title": cloudTitle, "execution_target": "cloud",
			"updated_at": fixtureTime, "project_id": nil, "archive_status": "active", "execution_status": status,
		}
		legacy := map[string]any{
			"id": legacyID, "title": legacyTitle, "execution_target": "local",
			"updated_at": fixtureTime, "project_id": nil, "archive_status": "active",
		}
		var data any
		switch r.URL.Path {
		case "/api/v1/conversations":
			data = map[string]any{"items": []any{cloud, legacy}, "next_cursor": nil}
		case cloudPath:
			messages := []any{map[string]any{"id": "cloud-message", "role": "assistant", "content": message}}
			for index := 1; index <= historyEntries; index++ {
				role, entry := "user", "Review the quarterly report and list updates for the next draft."
				if index%2 == 0 {
					role, entry = "assistant", "I checked the figures against the source notes and added the summary. The file below contains the latest changes."
				}
				messages = append(messages, map[string]any{
					"id": fmt.Sprintf("60000000-0000-4000-8001-%012d", index), "role": role,
					"content": entry, "sequence_no": index,
				})
			}
			if persisted.Load() {
				messages = append(messages, map[string]any{"id": liveMessageID, "role": "assistant", "content": liveMessage})
			}
			if status == "completed" {
				select {
				case terminalRead <- struct{}{}:
				default:
				}
			}
			data = map[string]any{
				"conversation": cloud,
				"messages":     messages,
				"files": []any{map[string]any{
					"id": cloudArtifact, "filename": cloudFile, "kind": "artifact", "mime_type": "text/plain",
					"downloadable": true, "size_bytes": len(cloudFileContent),
				}},
			}
		case cloudPath + "/events":
			if !cloudAuthorized(w, r) {
				return true
			}
			if r.URL.Query().Get("last_event_id") != r.Header.Get("Last-Event-ID") {
				t.Error("cloud workbench disagreed on the resume cursor")
			}
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("Cache-Control", "no-store")
			if streams.Add(1) == 1 {
				_, _ = io.WriteString(w, ": connected\n\n")
				w.(http.Flusher).Flush()
				close(firstStreamStarted)
				select {
				case <-publishMessage:
				case <-r.Context().Done():
					return true
				case <-time.After(10 * time.Second):
					return true
				}
				persisted.Store(true)
				id := cloudConversation + ":1"
				data, _ := json.Marshal(map[string]any{
					"id": "60000000-0000-4000-8000-000000000001", "conversation_id": cloudConversation,
					"turn_id": cloudTurn, "sequence_no": 1, "event_type": "conversation.message.completed",
					"visibility": "user_visible", "sse_event_id": id, "created_at": fixtureTime,
					"payload": map[string]any{"schema_version": 1, "message_id": liveMessageID, "role": "assistant"},
				})
				_, _ = fmt.Fprintf(w, "id: %s\nevent: conversation.message.completed\ndata: %s\n\n", id, data)
				w.(http.Flusher).Flush()
				select {
				case <-finishFirstStream:
				case <-r.Context().Done():
				case <-time.After(15 * time.Second):
				}
				return true
			}
			select {
			case reconnectCursor <- r.Header.Get("Last-Event-ID"):
			default:
			}
			completed.Store(true)
			writeCloudEvent(w, 2)
			return true
		case "/api/v1/conversations/" + legacyID:
			data = legacy
		case cloudPath + "/files/" + cloudArtifact + "/content", cloudPath + "/files/" + cloudArtifact + "/download":
			if cloudAuthorized(w, r) {
				disposition := "inline"
				if r.URL.Path == cloudPath+"/files/"+cloudArtifact+"/download" {
					downloads.Add(1)
					disposition = "attachment"
				} else {
					previews.Add(1)
				}
				w.Header().Set("Content-Type", "text/plain")
				w.Header().Set("Content-Disposition", disposition+`; filename="`+cloudFile+`"`)
				w.Header().Set("Content-Length", strconv.Itoa(len(cloudFileContent)))
				_, _ = io.WriteString(w, cloudFileContent)
			}
			return true
		default:
			return false
		}
		if cloudAuthorized(w, r) {
			_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": data})
		}
		return true
	})
	nativeWhitebox.api.Store(&fixture)
	t.Cleanup(func() { nativeWhitebox.api.Store(nil) })

	opened := make(chan string, 1)
	previousOpen := d.openBrowser
	d.openBrowser = func(raw string) error {
		opened <- raw
		return nil
	}
	saveDir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	destinations := []string{"", "chosen.txt", "replaced.txt", "reloaded.txt", "signed-out.txt"}
	var saveDialogs atomic.Int32
	d.cloudArtifactSaveDialog = func(opts mygo.SaveDialogOptions) (string, error) {
		if filepath.Base(opts.DefaultPath) != cloudFile || opts.Parent != d.mainWindow() {
			t.Error("native Save dialog did not receive the artifact's filename and parent")
		}
		index := int(saveDialogs.Add(1)) - 1
		if index >= len(destinations) {
			return "", fmt.Errorf("unexpected native save dialog %d", index+1)
		}
		if destinations[index] == "" {
			return "", nil
		}
		return filepath.Join(saveDir, destinations[index]), nil
	}
	revealed := make(chan string, len(destinations))
	previousReveal := showItemInFolder
	showItemInFolder = func(path string) {
		revealed <- path
	}
	t.Cleanup(func() {
		d.openBrowser = previousOpen
		d.cloudArtifactSaveDialog = nil
		showItemInFolder = previousReveal
	})
	d.openMainWindow()
	win := d.mainWindow()
	t.Cleanup(win.Destroy)
	page := win.Page()
	click := func(expression string) {
		t.Helper()
		whiteboxWait(t, page, expression+` != null`)
		if _, err := page.Eval(expression + `.click()`); err != nil {
			t.Fatal(err)
		}
	}

	const setup = `document.querySelector('[data-slot="desktop-workbench-codex-setup"]')`
	const cloudLink = `document.querySelector('[data-slot="desktop-workbench-cloud-link"]')`
	whiteboxWait(t, page, `location.pathname === "/desktop/workbench/local" && `+setup+`?.dataset.state === "missing"`)
	captureWorkbenchPage(t, win, "local-codex-setup")
	if err := os.WriteFile(codex, []byte("#!/bin/sh\nprintf 'codex-cli 0.171.0\\n'\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	click(`Array.from(` + setup + `.querySelectorAll("button")).find(button => button.textContent.includes("Check again"))`)
	whiteboxWait(t, page, setup+`?.dataset.state === "outdated" && `+setup+`.innerText.includes("0.171.0")`)
	captureWorkbenchPage(t, win, "local-codex-outdated")
	assertWorkbenchTitlebar(t, win)
	click(cloudLink)
	whiteboxWait(t, page, `document.querySelector('[data-slot="desktop-cloud-home"]') !== null`)
	captureWorkbenchPage(t, win, "cloud-home")
	const cloudRow = `document.querySelector('a[href="/desktop/workbench/cloud/` + cloudConversation + `"]')`
	cursorKey := strconv.Quote("linksense.sse." + cloudConversation + ".lastEventId")
	if _, err := page.Eval(`sessionStorage.setItem(` + cursorKey + `, "` + cloudConversation + `:999")`); err != nil {
		t.Fatal(err)
	}
	click(cloudRow)
	whiteboxWait(t, page, `document.body.innerText.includes(`+strconv.Quote(message)+`)`)
	whiteboxWait(t, page, `!document.body.innerText.includes(`+strconv.Quote(legacyTitle)+`) && document.querySelector("textarea") === null`)
	if _, err := page.Eval(`
		if (document.visibilityState === "hidden") {
			Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
			document.dispatchEvent(new Event("visibilitychange"));
		}
	`); err != nil {
		t.Fatal(err)
	}
	select {
	case <-firstStreamStarted:
	case <-time.After(7 * time.Second):
		t.Fatal("no scoped cloud stream reached the API from the native reader")
	}
	whiteboxWait(t, page, `!document.body.innerText.includes(`+strconv.Quote(liveMessage)+`)`)
	close(publishMessage)
	whiteboxWait(t, page, `document.body.innerText.includes(`+strconv.Quote(liveMessage)+`)`)
	close(finishFirstStream)
	select {
	case cursor := <-reconnectCursor:
		if cursor != cloudConversation+":1" {
			t.Fatalf("cloud workbench stream reconnected with unexpected cursor %q", cursor)
		}
	case <-time.After(8 * time.Second):
		t.Fatal("cloud workbench stream did not reconnect")
	}
	select {
	case <-terminalRead:
	case <-time.After(7 * time.Second):
		t.Fatal("the terminal event did not refresh cloud conversation detail")
	}
	whiteboxWait(t, page, `sessionStorage.getItem(`+cursorKey+`) === `+strconv.Quote(cloudConversation+":999"))
	t.Cleanup(func() {
		_, _ = page.Eval(`sessionStorage.removeItem(` + cursorKey + `)`)
	})
	whiteboxWait(t, page, `document.body.innerText.split(`+strconv.Quote(liveMessage)+`).length === 2`)
	whiteboxWait(t, page, fmt.Sprintf(`document.querySelectorAll("main article").length === %d`, historyEntries+2))
	assertWorkbenchFooterAlignment(t, win)
	const artifactRail = `document.querySelector('[data-slot="desktop-cloud-artifact-rail"]')`
	const artifactToggle = `document.querySelector('button[aria-controls="desktop-cloud-artifact-rail"]')`
	const railFile = artifactRail + `.querySelector('button[aria-label="Preview ` + cloudFile + `"]')`
	const inlinePreview = `document.querySelector('[data-slot="desktop-cloud-inline-preview"]')`
	const firstPreviewButton = `document.querySelector('#desktop-cloud-artifacts button[aria-label="Preview ` + cloudFile + `"]')`
	const backButton = inlinePreview + `?.querySelector('button[aria-label="Back to artifacts"]')`
	const previewClose = `document.querySelector('[role="dialog"] button[aria-label="Close document preview"]')`
	win.SetSize(1280, 720)
	whiteboxWait(t, page, `innerWidth === 1280 && `+artifactToggle+`?.getAttribute("aria-expanded") === "false"`)
	assertWorkbenchFooterAlignment(t, win)
	captureWorkbenchPage(t, win, "cloud-conversation-1280x720")
	click(artifactToggle)
	whiteboxWait(t, page, `(() => {
		const rail = `+artifactRail+`
		const transcript = document.querySelector('[data-slot="desktop-cloud-transcript"]')
		return rail && transcript && !rail.hidden &&
			document.activeElement === rail.querySelector("h2") &&
			rail.getBoundingClientRect().left >= transcript.getBoundingClientRect().right - 1 &&
			document.documentElement.scrollWidth === innerWidth
	})()`)
	captureWorkbenchPage(t, win, "cloud-artifacts-1280x720")
	click(railFile)
	whiteboxWait(t, page, `(() => {
		const preview = `+inlinePreview+`
		const close = preview?.querySelector('button[aria-label="Close document preview"]')
		const save = [...(preview?.querySelectorAll("header button") ?? [])]
			.find(button => button.textContent.trim() === "Save as")
		return !!preview?.textContent.includes(`+strconv.Quote(strings.TrimSpace(cloudFileContent))+`) &&
			document.activeElement === `+backButton+` &&
			document.querySelector('[role="dialog"]') === null && [close, save].every(button => {
				const box = button?.getBoundingClientRect()
				return box?.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight &&
					button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
			})
	})()`)
	win.SetSize(desktopMinimumWindowWidth, 600)
	whiteboxWait(t, page, `innerWidth === 720 && `+inlinePreview+` === null &&
		document.querySelector('[role="dialog"]')?.textContent.includes(`+strconv.Quote(strings.TrimSpace(cloudFileContent))+`) &&
		document.activeElement === `+previewClose)
	win.SetSize(1280, 720)
	whiteboxWait(t, page, `innerWidth === 1280 && document.querySelector('[role="dialog"]') === null &&
		`+inlinePreview+`?.textContent.includes(`+strconv.Quote(strings.TrimSpace(cloudFileContent))+`) &&
		document.activeElement === `+backButton)
	click(backButton)
	whiteboxWait(t, page, inlinePreview+` === null && document.activeElement === `+railFile)
	click(artifactRail + `.querySelector('button[aria-label="Close artifacts"]')`)
	whiteboxWait(t, page, artifactRail+`.hidden && document.activeElement === `+artifactToggle)
	click(firstPreviewButton)
	whiteboxWait(t, page, inlinePreview+`?.textContent.includes(`+strconv.Quote(strings.TrimSpace(cloudFileContent))+`)`)
	click(inlinePreview + `.querySelector('button[aria-label="Close document preview"]')`)
	whiteboxWait(t, page, artifactRail+`.hidden && document.activeElement === `+firstPreviewButton)

	win.SetSize(desktopMinimumWindowWidth, 600)
	if _, err := page.Eval(`document.documentElement.dataset.theme = "dark"; document.documentElement.classList.add("dark")`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, `innerWidth === 720 && innerHeight === 600 && document.documentElement.scrollWidth === 720`)
	assertWorkbenchFooterAlignment(t, win)
	click(`document.querySelector('button[aria-controls="desktop-cloud-artifacts"]')`)
	whiteboxWait(t, page, `(() => {
		const heading = document.getElementById("desktop-cloud-artifacts-heading");
		const scroller = heading?.closest('[data-slot="desktop-cloud-transcript"]');
		return document.activeElement === heading && scroller?.scrollTop > 0 &&
			heading.getBoundingClientRect().bottom <= innerHeight;
	})()`)
	captureWorkbenchPage(t, win, "cloud-artifacts-720x600-dark")

	click(`document.querySelector('[data-slot="desktop-workbench-open-web"]')`)
	select {
	case raw := <-opened:
		want := nativeWhitebox.server.URL + "/conversations/" + cloudConversation
		if raw != want {
			t.Fatalf("system browser received %q, want %q", raw, want)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the workbench did not open the cloud conversation in the browser")
	}
	const previewButton = `document.querySelector('button[aria-label="Preview ` + cloudFile + `"]')`
	previewsBeforeNarrow := previews.Load()
	click(previewButton)
	whiteboxWait(t, page, `document.querySelector('[role="dialog"]')?.textContent.includes(`+strconv.Quote(strings.TrimSpace(cloudFileContent))+`)`)
	cloudBrowserWaitFor(t, 5*time.Second, "one authenticated narrow preview", func() bool { return previews.Load() == previewsBeforeNarrow+1 })
	whiteboxWait(t, page, `(() => {
		const close = `+previewClose+`;
		const save = [...(close?.parentElement?.querySelectorAll("button") ?? [])]
			.find(button => button.textContent.trim() === "Save as");
		return close && document.activeElement === close && [close, save].every(button => {
			const box = button?.getBoundingClientRect();
			return box?.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight &&
				button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
		});
	})()`)
	click(previewClose)
	whiteboxWait(t, page, `document.querySelector('[role="dialog"]') === null`)
	whiteboxWait(t, page, `document.activeElement === `+previewButton)
	const saveButton = `document.querySelector('button[aria-label="Save ` + cloudFile + ` as"]')`
	click(saveButton)
	cloudBrowserWaitFor(t, 5*time.Second, "the cancelled Save dialog", func() bool { return saveDialogs.Load() == 1 })
	whiteboxWait(t, page, `!`+saveButton+`?.disabled && !document.querySelector("[data-sonner-toast]")`)
	if downloads.Load() != 0 || saveDialogs.Load() != 1 {
		t.Fatalf("cancelled Save As used the download route or lost its dialog: downloads=%d dialogs=%d", downloads.Load(), saveDialogs.Load())
	}
	saveWith := func(button, name string) string {
		t.Helper()
		path := filepath.Join(saveDir, name)
		click(button)
		var handle string
		cloudBrowserWaitFor(t, 5*time.Second, "saved bytes and Finder ticket for "+name, func() bool {
			bytes, err := os.ReadFile(path)
			handle = whiteboxCompletedArtifactHandle(d, path)
			return err == nil && string(bytes) == cloudFileContent && handle != ""
		})
		return handle
	}
	assertNoReveal := func(stage string) {
		t.Helper()
		select {
		case path := <-revealed:
			t.Fatalf("%s unexpectedly called Finder for %q", stage, path)
		default:
		}
	}
	requireRejected := func(handle string, expected error) {
		t.Helper()
		rejected, err := page.Eval(fmt.Sprintf(`mygo.call("Desktop.RevealArtifactDownload", %q)
			.then(() => false, error => String(error).includes(%q))`, handle, expected.Error()))
		if err != nil || rejected != true {
			t.Fatalf("expected reveal error %v, got rejected=%v err=%v", expected, rejected, err)
		}
		assertNoReveal(expected.Error())
	}

	const previewSave = `[...document.querySelectorAll('[role="dialog"] button')]
		.find(button => button.textContent.trim() === "Save as")`
	const previewFinder = `[...document.querySelectorAll('[role="dialog"] button')]
		.find(button => button.textContent.trim() === "Show in Finder")`
	click(previewButton)
	chosen := saveWith(previewSave, "chosen.txt")
	whiteboxWait(t, page, `(() => {
		const finder = `+previewFinder+`;
		const dialog = finder?.closest('[role="dialog"]');
		return !finder?.disabled && [...(dialog?.querySelectorAll('[role="status"]') ?? [])]
			.some(status => status.textContent.trim() === "Saved chosen.txt") &&
			!document.querySelector("[data-sonner-toast]");
	})()`)
	assertNoReveal("successful Save As")
	if focused, err := page.Eval(`(() => {
		const finder = ` + previewFinder + `;
		finder.focus();
		return document.activeElement === finder;
	})()`); err != nil || focused != true {
		t.Fatalf("could not focus Show in Finder inside the preview: %v, %v", focused, err)
	}
	click(previewFinder)
	select {
	case path := <-revealed:
		if want := filepath.Join(saveDir, "chosen.txt"); path != want {
			t.Fatalf("Finder received %q, want %q", path, want)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("explicit Show in Finder did not call the native reveal")
	}
	whiteboxWait(t, page, `document.activeElement === (`+previewSave+`) && (`+previewFinder+`) === undefined`)
	requireRejected(chosen, errArtifactDownloadStale)
	click(previewClose)
	whiteboxWait(t, page, `document.querySelector('[role="dialog"]') === null && document.activeElement === `+previewButton)

	replaced := saveWith(saveButton, "replaced.txt")
	whiteboxWait(t, page, cloudVisibleNoticeWithFile("replaced.txt"))
	replacement := filepath.Join(saveDir, "replacement")
	if err := os.WriteFile(replacement, []byte("Replacement file"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(replacement, filepath.Join(saveDir, "replaced.txt")); err != nil {
		t.Fatal(err)
	}
	requireRejected(replaced, errArtifactDownloadMissing)

	reloaded := saveWith(saveButton, "reloaded.txt")
	whiteboxWait(t, page, cloudVisibleNoticeWithFile("reloaded.txt"))
	whiteboxReload(t, page)
	whiteboxWait(t, page, `document.body.innerText.includes(`+strconv.Quote(cloudTitle)+`)`)
	requireRejected(reloaded, errArtifactDownloadStale)

	if err := page.LoadURL("/desktop/workbench/cloud/" + legacyID); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, `document.body.innerText.includes("Could not open this cloud chat") && !document.body.innerText.includes(`+strconv.Quote(legacyTitle)+`)`)
	if err := page.LoadURL("/desktop/workbench/cloud/" + cloudConversation); err != nil {
		t.Fatal(err)
	}
	signedOut := saveWith(saveButton, "signed-out.txt")
	whiteboxWait(t, page, cloudVisibleNoticeWithFile("signed-out.txt"))
	click(`document.querySelector('[data-slot="desktop-workbench-sign-out"]')`)
	click(cloudSignOutConfirm)
	whiteboxWait(t, page, `location.pathname === "/login" &&
		document.querySelector("[data-desktop-sign-in]") !== null && !`+cloudVisibleNoticeWithFile("signed-out.txt"))
	requireRejected(signedOut, errArtifactDownloadStale)

	if downloads.Load() != int32(len(destinations)-1) || unexpectedWrites.Load() != 0 {
		t.Fatalf("read-only flow made unexpected requests: downloads=%d writes=%d", downloads.Load(), unexpectedWrites.Load())
	}
}

func assertWorkbenchTitlebar(t *testing.T, win *mygo.Window) {
	t.Helper()
	page := win.Page()
	const layout = `(() => {
		const root = getComputedStyle(document.documentElement)
		const inset = parseFloat(root.getPropertyValue("--mygo-titlebar-inset-left"))
		const bottom = parseFloat(root.getPropertyValue("--mygo-titlebar-controls-bottom"))
		const header = document.querySelector('[data-slot="desktop-workbench-titlebar"]')
		const buttons = ["notifications", "search", "toggle-sidebar"].map((name) =>
			header?.querySelector('[data-slot="desktop-workbench-' + name + '"]'))
		return inset > 0 && bottom > 0 &&
			document.querySelector('[data-slot^="desktop-workbench-brand"]') === null &&
			getComputedStyle(header).getPropertyValue("--app-region").trim() === "drag" &&
			buttons.every((button) => {
				if (!button || getComputedStyle(button).getPropertyValue("--app-region").trim() !== "no-drag") return false
				const bounds = button.getBoundingClientRect()
				const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
				return bounds.left >= inset && button.contains(hit)
			}) &&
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
	whiteboxWait(t, page, `(() => {
		const button = document.querySelector('[data-slot="desktop-workbench-search"]')
		if (!button) return false
		button.focus({preventScroll: true})
		return document.activeElement === button
	})()`)
	win.SetBounds(frame)
}

func assertWorkbenchFooterAlignment(t *testing.T, win *mygo.Window) {
	t.Helper()
	whiteboxWait(t, win.Page(), `(() => {
		const sidebar = document.querySelector('[data-slot="desktop-workbench-sidebar-footer"]')?.getBoundingClientRect()
		const cloud = document.querySelector('[data-slot="desktop-cloud-footer"]')?.getBoundingClientRect()
		return sidebar && cloud &&
			Math.abs(sidebar.top - cloud.top) <= 1 &&
			Math.abs(sidebar.height - cloud.height) <= 1 &&
			Math.abs(sidebar.bottom - cloud.bottom) <= 1 &&
			Math.abs(sidebar.bottom - innerHeight) <= 1 &&
			Math.abs(cloud.bottom - innerHeight) <= 1
	})()`)
}
