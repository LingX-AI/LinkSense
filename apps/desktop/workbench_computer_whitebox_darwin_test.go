//go:build desktop_whitebox && desktop_local_codex_integration

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/preferences"
)

// The real WebView, installed Codex and loopback model relay participate.
// The window picker and AX executor are synthetic and never touch a real window.
func TestNativeWorkbenchComputerUse(t *testing.T) {
	const (
		model  = "gpt-5.5"
		label  = "Synthetic Editor — Quarterly launch handoff, review notes and approvals"
		prompt = "Run the approved fixture in my synthetic editor."
	)
	input := "  Synthetic <note>" + strings.Repeat("\nContinuation 文字", 24) + "\nLast approved line."
	cli, status := discoverLocalCodex(t.Context(), os.Getenv("LINKSENSE_TEST_CODEX_PATH"))
	if status.State != LocalCodexReady {
		t.Fatalf("installed Codex not ready: %+v", status)
	}
	nativeWhiteboxSession(t, true)
	d := nativeWhitebox.desktop
	d.desktopWorkbench = true
	workspace := t.TempDir()
	var workspacePicks atomic.Int32
	d.localCodexWorkspaceDialog = func(options mygo.OpenDialogOptions) ([]string, error) {
		if options.Parent != d.mainWindow() || !options.Directory {
			t.Error("workspace picker did not receive the main window and directory mode")
		}
		workspacePicks.Add(1)
		return []string{workspace}, nil
	}
	executor := &localComputerFixtureExecutor{
		controlTestExecutor: controlTestExecutor{closedDone: make(chan struct{})},
	}
	platform := &controlTestPlatform{
		eligible: true,
		pick: func(context.Context, *Desktop) (computerSelectedTarget, error) {
			target := controlFixtureTarget()
			target.Label = label
			return target, nil
		},
		executor: func(_ context.Context, _ *Desktop, _ computerSelectedTarget, selection m1bComputerSelection) (computerProductExecutor, error) {
			return executor, executor.selectHostSelection(selection)
		},
	}
	d.localCodex.computerPlatform = platform
	t.Cleanup(func() {
		d.localCodex.mu.Lock()
		run := d.localCodex.run
		if run != nil {
			run.cancel()
		}
		d.localCodex.mu.Unlock()
		if run != nil {
			<-run.done
		}
		d.localCodex.computerPlatform = nil
		d.localCodexWorkspaceDialog = nil
		d.desktopWorkbench = false
		_ = preferences.Delete(localCodexPathPreference)
	})
	if err := preferences.Set(localCodexPathPreference, cli.path); err != nil {
		t.Fatal(err)
	}

	var grants, requests, cloudWrites atomic.Int32
	var parked atomic.Bool
	finish := make(chan struct{})
	t.Cleanup(func() { close(finish) })
	tools := []string{"computer_observe", "computer_click", "computer_type"}
	args := []string{
		`{}`,
		fmt.Sprintf(`{"observation_id":%q,"ref":%q}`, localComputerFixtureObs, localComputerFixtureRef),
		fmt.Sprintf(`{"observation_id":%q,"ref":%q,"text":%q}`, localComputerFixtureObs, localComputerFixtureRef, input),
	}
	fixture := nativeWhiteboxAPI(func(w http.ResponseWriter, r *http.Request) bool {
		fail := func(message string) bool {
			t.Error(message)
			w.WriteHeader(http.StatusBadRequest)
			return true
		}
		switch r.URL.Path {
		case "/api/v1/me/model-preference":
			if cloudAuthorized(w, r) {
				w.Header().Set("Content-Type", "application/json")
				fmt.Fprintf(w, `{"success":true,"data":{"configured":true,"default_model":%[1]q,"selected_model":%[1]q,"selected_reasoning_effort":"low","models":[{"id":%[1]q,"display_name":"Fixture model","enabled":true,"default_reasoning_effort":"low","supported_reasoning_efforts":["low"]}]}}`, model)
			}
			return true
		case localModelGrantPath:
			var body map[string]string
			if !cloudAuthorized(w, r) {
				return true
			}
			if r.Method != http.MethodPost || json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body) != nil || len(body) != 1 || body["model"] != model {
				return fail("invalid desktop model grant request")
			}
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprintf(w, `{"success":true,"data":{"token":"computer-fixture-%d"}}`, grants.Add(1))
			return true
		case localModelResponsesPath:
			type modelItem struct {
				Type   string
				CallID string `json:"call_id"`
				Output json.RawMessage
				Tools  []struct {
					Type, Name string
					Tools      []struct{ Name string }
				}
			}
			var body struct {
				Model  string
				Stream bool
				Tools  []struct{ Type string }
				Input  []modelItem
			}
			step := requests.Add(1)
			if r.Method != http.MethodPost || r.Header.Get("Cookie") != "" ||
				r.Header.Get("Authorization") != fmt.Sprintf("Bearer computer-fixture-%d", step) ||
				json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&body) != nil ||
				body.Model != model || !body.Stream || step < 1 || step > 7 {
				return fail("invalid desktop inference fixture request")
			}
			if step == 3 || step == 5 || step == 7 {
				previous := fmt.Sprintf("action-%d", step-1)
				idx := slices.IndexFunc(body.Input, func(item modelItem) bool {
					return item.Type == "function_call_output" && item.CallID == previous
				})
				if idx == -1 {
					return fail("Codex did not continue after the approval result")
				}
				output := string(body.Input[idx].Output)
				if (step == 3 && !strings.Contains(output, localComputerFixtureObs)) ||
					(step == 5 && !strings.Contains(output, "cancel")) ||
					(step == 7 && !strings.Contains(output, "done")) {
					return fail("unexpected Codex tool output from the synthetic executor")
				}
			}
			w.Header().Set("Content-Type", "text/event-stream")
			if step == 7 {
				w.WriteHeader(http.StatusOK)
				w.(http.Flusher).Flush()
				parked.Store(true)
				select {
				case <-r.Context().Done():
				case <-finish:
				}
				return true
			}
			index := (step - 1) / 2
			name := tools[index]
			var item map[string]any
			if step%2 == 1 {
				item = map[string]any{
					"type": "tool_search_call", "execution": "client", "status": "completed",
					"call_id":   fmt.Sprintf("search-%d", step),
					"arguments": map[string]any{"query": name + " in the selected window", "limit": 3},
				}
			} else {
				searchID := fmt.Sprintf("search-%d", step-1)
				for _, entry := range body.Input {
					if entry.Type != "tool_search_output" || entry.CallID != searchID {
						continue
					}
					for _, tool := range entry.Tools {
						call := map[string]any{"type": "function_call", "name": name, "arguments": args[index], "call_id": fmt.Sprintf("action-%d", step)}
						switch {
						case tool.Type == "namespace" && slices.Contains(tool.Tools, struct{ Name string }{name}):
							call["namespace"] = tool.Name
						case tool.Name == name || strings.HasSuffix(tool.Name, "__"+name):
							call["name"] = tool.Name
						default:
							continue
						}
						item = call
					}
				}
				if item == nil {
					return fail("native search did not discover the requested synthetic tool")
				}
			}
			item["id"] = fmt.Sprintf("fixture-item-%d", step)
			localCodexSSEFixture(t, w, step, item, "")
			return true
		default:
			if r.Method != http.MethodGet && (strings.HasPrefix(r.URL.Path, "/api/v1/conversations") || strings.HasPrefix(r.URL.Path, "/api/v1/desktop/devices")) {
				cloudWrites.Add(1)
				return fail("local computer task attempted a cloud write")
			}
			return false
		}
	})
	nativeWhitebox.api.Store(&fixture)
	t.Cleanup(func() { nativeWhitebox.api.Store(nil) })
	d.openMainWindow()
	win := d.mainWindow()
	t.Cleanup(win.Destroy)
	page := win.Page()
	const composer = `document.querySelector('[data-slot="desktop-local-composer"] textarea')`
	whiteboxWait(t, page, `location.pathname === "/desktop/workbench/local" && `+composer+` !== null`)
	whiteboxWait(t, page, `document.querySelector('[data-slot="desktop-local-starters"]') !== null`)
	captureWorkbenchPage(t, win, "local-home")
	click := func(button string) {
		t.Helper()
		whiteboxWait(t, page, `(`+button+`)?.disabled === false`)
		if _, err := page.Eval(`(` + button + `).click()`); err != nil {
			t.Fatal(err)
		}
	}
	approval := func(kind, action string) string {
		return `document.querySelector('[data-slot="desktop-local-approval"][data-kind="` + kind + `"] button[data-action="` + action + `"]')`
	}
	click(`[...` + composer + `.form.querySelectorAll('button')].find(button => button.textContent.trim() === "Choose folder")`)
	whiteboxWait(t, page, `[...document.querySelectorAll('button')].some(button => button.textContent.trim() === `+strconv.Quote(filepath.Base(workspace))+`)`)
	if _, err := page.Eval(`(() => {
		const field = ` + composer + `;
		Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, ` + strconv.Quote(prompt) + `);
		field.dispatchEvent(new Event('input', {bubbles: true}));
	})()`); err != nil {
		t.Fatal(err)
	}
	const send = composer + `?.form.querySelector('button[type="submit"]')`
	whiteboxWait(t, page, send+`?.disabled === false`)
	captureWorkbenchPage(t, win, "local-composer-ready")
	if _, err := page.Eval(composer + `.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }))`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, `location.pathname.startsWith("/desktop/workbench/local/")`)
	whiteboxWait(t, page, `(() => {
		const link = document.querySelector('#desktop-workbench-sidebar a[aria-current="page"]');
		const title = `+strconv.Quote(prompt)+`;
		return link?.pathname === location.pathname && link.textContent.trim() === title &&
			document.querySelector("main h1")?.textContent.trim() === title &&
			(`+approval("computerObserve", "select-window")+`)?.disabled === false;
	})()`)
	click(approval("computerObserve", "select-window"))
	whiteboxWait(t, page, `document.querySelector('[data-slot="desktop-local-computer"][data-state="active"]')?.textContent.includes(`+strconv.Quote(label)+`) === true`)
	click(approval("computerClick", "deny"))
	const typed = `document.querySelector('[data-slot="desktop-local-computer-input"]')`
	whiteboxWait(t, page, typed+`?.textContent === `+strconv.Quote(input))
	frame := win.Bounds()
	typeAction := approval("computerType", "allow-once")
	const stopComputer = `document.querySelector('[data-action="stop-computer-use"]')`
	for _, height := range []int{desktopMinimumWindowHeight, 600} {
		win.SetBounds(mygo.Rectangle{X: frame.X, Y: frame.Y, Width: desktopMinimumWindowWidth, Height: height})
		whiteboxWait(t, page, fmt.Sprintf(`window.innerWidth === %d && window.innerHeight === %d`, desktopMinimumWindowWidth, height))
		geometry, err := page.Eval(`(() => {
			const transcript = document.querySelector('[data-slot="desktop-local-transcript"]');
			const approval = ` + typeAction + `.closest('[data-slot="desktop-local-approval"]');
			const composer = ` + composer + `.form;
			const sidebar = document.querySelector('[data-slot="desktop-workbench-titlebar"]').closest('.grid');
			const main = document.querySelector('main');
			const bounds = (element) => {
				if (!element) return null;
				const {top, right, bottom, left, width, height} = element.getBoundingClientRect();
				return {top, right, bottom, left, width, height};
			};
			return {transcript: bounds(transcript), approval: bounds(approval),
				message: bounds(transcript.querySelector('article:last-of-type')),
				transcriptScrollTop: transcript.scrollTop,
				status: bounds(document.querySelector('[data-slot="desktop-local-computer"]')),
				review: bounds(approval.querySelector('[data-slot="desktop-local-approval-review"]')),
				composer: bounds(composer), notice: bounds(composer.nextElementSibling),
				sidebar: bounds(document.querySelector('#desktop-workbench-sidebar')),
				workbench: bounds(sidebar), main: bounds(main)};
		})()`)
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("%d×%d workbench geometry: %+v", desktopMinimumWindowWidth, height, geometry)
		whiteboxWait(t, page, `(() => {
			const transcript = document.querySelector('[data-slot="desktop-local-transcript"]')
			const button = `+typeAction+`;
			const card = button?.closest('[data-slot="desktop-local-approval"]')
			if (!card) return false
			const sidebar = document.querySelector('#desktop-workbench-sidebar')?.getBoundingClientRect()
			const main = document.querySelector('main')?.getBoundingClientRect()
			const composer = `+composer+`.form.getBoundingClientRect()
			// Both decisions must be reachable without scrolling the review.
			card.parentElement.scrollTop = 0
			const deny = `+approval("computerType", "deny")+`;
			const hittable = (control) => {
				const rect = control?.getBoundingClientRect()
				return rect?.top >= 0 && rect.bottom <= window.innerHeight &&
					control.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
			}
			return document.documentElement.scrollWidth <= window.innerWidth &&
				sidebar && sidebar.width < window.innerWidth * 0.4 &&
				main && main.width >= 360 && composer.width >= 320 &&
				document.querySelector('[data-slot^="desktop-workbench-brand"]') === null &&
				transcript && !transcript.contains(button) && hittable(deny) && hittable(button) &&
				hittable(`+stopComputer+`);
		})()`)
		whiteboxWait(t, page, `(() => {
			const transcript = document.querySelector('[data-slot="desktop-local-transcript"]');
			const text = `+typed+`;
			const review = text?.closest('[data-slot="desktop-local-approval-review"]');
			const deny = `+approval("computerType", "deny")+`;
			const allow = `+typeAction+`;
			const target = Array.from(review?.children ?? []).find(
				element => element.textContent === `+strconv.Quote("Window: "+label)+`);
			const controls = [transcript, review, deny, allow];
			if (!target || controls.some((control, index) => control?.tabIndex !== 0 ||
				(index > 0 && !(controls[index - 1].compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING))))
				return false;
			if (!controls.every(control => {
				control.focus({preventScroll: true});
				return document.activeElement === control;
			})) return false;
			const viewport = review.getBoundingClientRect();
			const visible = (bounds) => bounds.top >= viewport.top && bounds.bottom <= viewport.bottom;
			review.scrollTop = 0;
			const range = document.createRange();
			range.setStart(text.firstChild, 0);
			range.setEnd(text.firstChild, text.textContent.indexOf("\n"));
			const firstLineVisible = visible(range.getBoundingClientRect());
			range.selectNodeContents(text);
			const lastLine = Array.from(range.getClientRects()).at(-1);
			review.scrollTop = Math.ceil(lastLine.bottom - viewport.bottom);
			const lastLineVisible = review.scrollTop > 0 &&
				visible(Array.from(range.getClientRects()).at(-1));
			review.scrollTop = review.scrollHeight;
			const targetVisible = visible(target.getBoundingClientRect());
			review.scrollTop = 0;
			return firstLineVisible && lastLineVisible && targetVisible;
		})()`)
		whiteboxWait(t, page, `(() => {
			const transcript = document.querySelector('[data-slot="desktop-local-transcript"]');
			const scrollport = transcript.getBoundingClientRect();
			const lastMessage = transcript.querySelector('article:last-of-type');
			const notice = `+composer+`.form.nextElementSibling;
			const message = lastMessage?.getBoundingClientRect();
			const disclosure = notice?.getBoundingClientRect();
			return scrollport.height >= 80 && lastMessage?.textContent.includes(`+strconv.Quote(prompt)+`) &&
				message?.top >= scrollport.top && message.bottom <= scrollport.bottom &&
				notice.textContent.includes("Chat history stays on this Mac.") &&
				disclosure?.top >= 0 && disclosure.bottom <= window.innerHeight;
		})()`)
		if height == desktopMinimumWindowHeight {
			captureWorkbenchPage(t, win, "local-approval-720x540")
		}
	}
	click(typeAction)
	cloudBrowserWaitFor(t, 15*time.Second, "the last inference stream", parked.Load)
	if failed, err := page.Eval(`document.querySelector('[data-slot="desktop-local-transcript"]').innerText.includes("Could not load local chats.")`); err != nil || failed != false {
		t.Fatalf("started local task shows a history read error: visible=%v, eval=%v", failed, err)
	}
	click(stopComputer)
	executor.awaitClosed(t)
	const stopped = `document.querySelector('[data-slot="desktop-local-computer"][data-state="stopped"]')`
	whiteboxWait(t, page, stopped+` !== null`)
	updates := newDesktopUpdates(d)
	t.Cleanup(updates.cancelApp)
	if guard, err := updates.acquire(t.Context()); guard != nil || !errors.Is(err, errUpdateAdmissionBusy) {
		t.Fatalf("computer revoke should leave the turn running: update admission %v, %v", guard, err)
	}
	click(`document.querySelector('[data-action="stop-turn"]')`)
	whiteboxWait(t, page, `document.body.innerText.includes("This turn was stopped.") && `+send+` != null && document.querySelector('[data-action="stop-computer-use"]') === null`)
	guard, err := updates.acquire(t.Context())
	if err != nil || guard == nil {
		t.Fatalf("after native interruption: update admission %v, %v", guard, err)
	}
	guard.release()
	_, authorized, _ := executor.snapshot()
	if workspacePicks.Load() != 1 || platform.picks.Load() != 1 || executor.observeCount() != 1 || authorized != 1 ||
		grants.Load() != 7 || requests.Load() != 7 || cloudWrites.Load() != 0 {
		t.Fatalf("got workspace picks=%d window picks=%d observes=%d authorizations=%d grants=%d inference=%d cloud writes=%d",
			workspacePicks.Load(), platform.picks.Load(), executor.observeCount(), authorized, grants.Load(), requests.Load(), cloudWrites.Load())
	}
}
