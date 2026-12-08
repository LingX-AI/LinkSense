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
			if browserAuthorized(w, r) {
				w.Header().Set("Content-Type", "application/json")
				fmt.Fprintf(w, `{"success":true,"data":{"configured":true,"default_model":%[1]q,"selected_model":%[1]q,"selected_reasoning_effort":"low","models":[{"id":%[1]q,"display_name":"Fixture model","enabled":true,"default_reasoning_effort":"low","supported_reasoning_efforts":["low"]}]}}`, model)
			}
			return true
		case localModelGrantPath:
			var body map[string]string
			if !browserAuthorized(w, r) {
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
	assertNativeWorkbenchHomeLayout(t, win)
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
	readyFrame := win.Bounds()
	win.SetBounds(mygo.Rectangle{
		X: readyFrame.X, Y: readyFrame.Y,
		Width: desktopMinimumWindowWidth, Height: desktopMinimumWindowHeight,
	})
	whiteboxWait(t, page, fmt.Sprintf(`window.innerWidth === %d && window.innerHeight === %d`,
		desktopMinimumWindowWidth, desktopMinimumWindowHeight))
	setNativeWorkbenchSidebar(t, page, true)
	whiteboxWait(t, page, `(() => {
		const form = `+composer+`.form
		const folder = Array.from(form.querySelectorAll('button')).find(
			button => button.textContent.trim() === `+strconv.Quote(filepath.Base(workspace))+`)
		const model = form.querySelector('button[aria-label="Choose model and reasoning effort"]')
		const send = form.querySelector('button[type="submit"]')
		const controls = [folder, model, send]
		const hittable = control => {
			const rect = control?.getBoundingClientRect()
			return rect && rect.top >= 0 && rect.bottom <= innerHeight &&
				control.contains(document.elementFromPoint(
					rect.left + rect.width / 2, rect.top + rect.height / 2))
		}
		return send?.disabled === false && controls.every(hittable) &&
			document.documentElement.scrollWidth <= innerWidth
	})()`)
	captureWorkbenchPage(t, win, "local-composer-ready")
	if _, err := page.Eval(composer + `.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }))`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, `location.pathname.startsWith("/desktop/workbench/local/")`)
	whiteboxWait(t, page, `(() => {
		const link = document.querySelector('#desktop-workbench-sidebar a[aria-current="page"]');
		const title = `+strconv.Quote(prompt)+`;
		return link?.pathname === location.pathname && link.getAttribute("aria-label") === title &&
			document.querySelector("main h1")?.textContent.trim() === title &&
			(`+approval("computerObserve", "select-window")+`)?.disabled === false;
	})()`)
	click(approval("computerObserve", "select-window"))
	whiteboxWait(t, page, `document.querySelector('[data-slot="desktop-local-computer"][data-state="active"]')?.textContent.includes(`+strconv.Quote(label)+`) === true`)
	click(approval("computerClick", "deny"))
	const typed = `document.querySelector('[data-slot="desktop-local-computer-input"]')`
	whiteboxWait(t, page, typed+`?.textContent === `+strconv.Quote(input))
	artifactName := "quarterly-launch-handoff-with-a-deliberately-long-file-name.txt"
	emitNativeWorkbenchArtifact(t, d, page, workspace, artifactName)
	frame := win.Bounds()
	typeAction := approval("computerType", "allow-once")
	const stopComputer = `document.querySelector('[data-action="stop-computer-use"]')`
	for _, size := range []struct{ width, height int }{
		{desktopMinimumWindowWidth, desktopMinimumWindowHeight},
		{900, 600},
		{1200, 800},
	} {
		win.SetBounds(mygo.Rectangle{X: frame.X, Y: frame.Y, Width: size.width, Height: size.height})
		whiteboxWait(t, page, fmt.Sprintf(`window.innerWidth === %d && window.innerHeight === %d`, size.width, size.height))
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
				artifacts: bounds(transcript.querySelector('#desktop-local-artifacts')),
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
		t.Logf("%d×%d workbench geometry: %+v", size.width, size.height, geometry)
		whiteboxWait(t, page, `(() => {
			const transcript = document.querySelector('[data-slot="desktop-local-transcript"]')
			const button = `+typeAction+`;
			const card = button?.closest('[data-slot="desktop-local-approval"]')
			if (!card) return false
			const sidebar = document.querySelector('#desktop-workbench-sidebar')?.getBoundingClientRect()
			const main = document.querySelector('main')?.getBoundingClientRect()
			const sidebarTitle = document.querySelector('[data-slot="desktop-workbench-titlebar"]')?.getBoundingClientRect()
			const taskTitle = document.querySelector('[data-slot="desktop-workbench-task-titlebar"]')?.getBoundingClientRect()
			const composerElement = `+composer+`.form
			const composer = composerElement.getBoundingClientRect()
			const toolbar = composerElement.querySelector('[data-slot="desktop-local-composer-toolbar"]')?.getBoundingClientRect()
			const toolbarControls = Array.from(composerElement.querySelectorAll('[data-slot="desktop-local-composer-toolbar"] button, [data-slot="desktop-local-composer-toolbar"] [role="combobox"]'))
			// Both decisions must be reachable without scrolling the review.
			card.parentElement.scrollTop = 0
			const deny = `+approval("computerType", "deny")+`;
			const visible = (control) => {
				const rect = control?.getBoundingClientRect()
				return rect?.left >= 0 && rect.right <= window.innerWidth &&
					rect.top >= 0 && rect.bottom <= window.innerHeight
			}
			const hittable = (control) => {
				const rect = control?.getBoundingClientRect()
				return visible(control) &&
					control.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
			}
			const ready = (control) =>
				control.matches(':disabled, [aria-disabled="true"]') ? visible(control) : hittable(control)
			return document.documentElement.scrollWidth <= window.innerWidth &&
				sidebar && sidebar.width < window.innerWidth * 0.4 &&
				main && main.width >= 360 && composer.width >= 320 &&
				Math.abs(sidebar.bottom - main.bottom) <= 1 &&
				Math.abs(main.bottom - window.innerHeight) <= 1 &&
				sidebarTitle && taskTitle && Math.abs(sidebarTitle.bottom - taskTitle.bottom) <= 1 &&
				toolbar && toolbar.left >= composer.left && toolbar.right <= composer.right &&
				toolbar.top >= composer.top && toolbar.bottom <= composer.bottom &&
				document.querySelector('[data-slot^="desktop-workbench-brand"]') === null &&
				transcript && !transcript.contains(button) && hittable(deny) && hittable(button) &&
				hittable(`+stopComputer+`) && toolbarControls.every(ready);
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
			const latestContent = transcript.querySelector('#desktop-local-artifacts') ?? lastMessage;
			const notice = `+composer+`.form.nextElementSibling;
			const content = latestContent?.getBoundingClientRect();
			const reducedMotionSettled = !matchMedia('(prefers-reduced-motion: reduce)').matches ||
				document.getAnimations().every(animation => animation.playState === 'finished');
			return scrollport.height >= 80 && lastMessage?.textContent.includes(`+strconv.Quote(prompt)+`) &&
				content?.left >= scrollport.left - 1 && content.right <= scrollport.right + 1 &&
				content.bottom >= scrollport.top && content.bottom <= scrollport.bottom + 1 &&
				notice === null && reducedMotionSettled;
		})()`)
		if size.width == desktopMinimumWindowWidth && size.height == desktopMinimumWindowHeight {
			captureWorkbenchPage(t, win, "local-approval-720x540")
		}
		setNativeWorkbenchSidebar(t, page, false)
		whiteboxWait(t, page, `(() => {
				const main = document.querySelector('main')
				const form = `+composer+`.form
				const toolbar = form.querySelector('[data-slot="desktop-local-composer-toolbar"]')
				const allow = `+typeAction+`
				const deny = `+approval("computerType", "deny")+`
				const stop = `+stopComputer+`
				const card = allow?.closest('[data-slot="desktop-local-approval"]')
				if (!main || !form || !toolbar || !card) return false
				card.parentElement.scrollTop = 0
				const bounds = element => element?.getBoundingClientRect()
				const hittable = element => {
					const rect = bounds(element)
					return rect && rect.top >= 0 && rect.bottom <= innerHeight &&
						element.contains(document.elementFromPoint(
							rect.left + rect.width / 2, rect.top + rect.height / 2))
				}
				const mainBounds = bounds(main)
				const formBounds = bounds(form)
				const toolbarBounds = bounds(toolbar)
				return document.querySelector('#desktop-workbench-sidebar')?.getClientRects().length === 0 &&
					mainBounds && Math.abs(mainBounds.bottom - innerHeight) <= 1 &&
					formBounds && toolbarBounds && toolbarBounds.left >= formBounds.left &&
					toolbarBounds.right <= formBounds.right && toolbarBounds.bottom <= formBounds.bottom &&
					hittable(allow) && hittable(deny) && hittable(stop) &&
					document.documentElement.scrollWidth <= innerWidth
			})()`)
		setNativeWorkbenchSidebar(t, page, true)
	}
	assertNativeWorkbenchArtifactLayouts(t, win, artifactName)
	click(typeAction)
	waitNativeWorkbench(t, 15*time.Second, "the last inference stream", parked.Load)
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

func setNativeWorkbenchSidebar(t *testing.T, page *mygo.Page, expanded bool) {
	t.Helper()
	want := strconv.FormatBool(expanded)
	ariaExpanded := "false"
	if expanded {
		ariaExpanded = "true"
	}
	if _, err := page.Eval(`(() => {
		const toggle = document.querySelector('[data-slot="desktop-workbench-toggle-sidebar"]')
		if (!toggle) return false
		const expanded = toggle.getAttribute('aria-expanded') === 'true'
		if (expanded !== ` + want + `) toggle.click()
		return true
	})()`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, `(() => {
		const toggle = document.querySelector('[data-slot="desktop-workbench-toggle-sidebar"]')
		const sidebar = document.querySelector('#desktop-workbench-sidebar')
		const visible = !!sidebar && sidebar.getClientRects().length > 0
		return toggle?.getAttribute('aria-expanded') === '`+ariaExpanded+`' &&
			visible === `+want+`
	})()`)
}

func assertNativeWorkbenchHomeLayout(t *testing.T, win *mygo.Window) {
	t.Helper()
	page := win.Page()
	original := win.Bounds()
	for _, size := range []struct{ width, height int }{
		{desktopMinimumWindowWidth, desktopMinimumWindowHeight},
		{900, 600},
		{1200, 800},
	} {
		win.SetBounds(mygo.Rectangle{X: original.X, Y: original.Y, Width: size.width, Height: size.height})
		whiteboxWait(t, page, fmt.Sprintf(`window.innerWidth === %d && window.innerHeight === %d`, size.width, size.height))
		for _, expanded := range []bool{true, false} {
			setNativeWorkbenchSidebar(t, page, expanded)
			wantSidebar := strconv.FormatBool(expanded)
			whiteboxWait(t, page, `(() => {
				const form = document.querySelector('[data-slot="desktop-local-composer"]')
				const toolbar = form?.querySelector('[data-slot="desktop-local-composer-toolbar"]')
				const folder = Array.from(form?.querySelectorAll('button') ?? []).find(button => button.textContent.trim() === 'Choose folder')
				const approval = form?.querySelector('[data-slot="desktop-local-approval-mode"]')
				const model = form?.querySelector('button[aria-label="Choose model and reasoning effort"]')
				const send = form?.querySelector('button[type="submit"]')
				const main = document.querySelector('main')
				const sidebar = document.querySelector('#desktop-workbench-sidebar')
				const bounds = element => element?.getBoundingClientRect()
				const visible = element => {
					const rect = bounds(element)
					return rect && rect.left >= 0 && rect.right <= innerWidth &&
						rect.top >= 0 && rect.bottom <= innerHeight
				}
				const hittable = element => {
					const rect = bounds(element)
					return rect && element.contains(document.elementFromPoint(
						rect.left + rect.width / 2, rect.top + rect.height / 2))
				}
				const formBounds = bounds(form)
				const toolbarBounds = bounds(toolbar)
				const mainBounds = bounds(main)
				const sidebarBounds = bounds(sidebar)
				const sidebarVisible = !!sidebar && sidebar.getClientRects().length > 0
				const controls = [folder, approval, model, send]
				const focusable = [folder, approval, model].filter(control => control && !control.disabled)
				const focusVisible = focusable.every(control => {
					control.focus({preventScroll: true})
					return document.activeElement === control && visible(control)
				})
				return location.pathname === '/desktop/workbench/local' &&
					controls.every(visible) && focusable.every(hittable) &&
					formBounds && toolbarBounds &&
					toolbarBounds.left >= formBounds.left && toolbarBounds.right <= formBounds.right &&
					toolbarBounds.top >= formBounds.top && toolbarBounds.bottom <= formBounds.bottom &&
					toolbar.scrollWidth <= toolbar.clientWidth + 1 &&
					mainBounds && Math.abs(mainBounds.bottom - innerHeight) <= 1 &&
					(`+wantSidebar+` ? sidebarVisible && Math.abs(sidebarBounds.bottom - mainBounds.bottom) <= 1 : !sidebarVisible) &&
					focusVisible && document.documentElement.scrollWidth <= innerWidth &&
					main.scrollWidth <= main.clientWidth
			})()`)
			if expanded && size.width == desktopMinimumWindowWidth {
				captureWorkbenchPage(t, win, "local-home-720x540")
			}
			if expanded && size.width == 1200 {
				captureWorkbenchPage(t, win, "local-home-1200x800")
			}
			assertNativeWorkbenchApprovalMenu(t, page)
		}
	}
	win.SetBounds(original)
	whiteboxWait(t, page, fmt.Sprintf(`window.innerWidth === %d && window.innerHeight === %d`, original.Width, original.Height))
	setNativeWorkbenchSidebar(t, page, true)
}

func assertNativeWorkbenchApprovalMenu(t *testing.T, page *mygo.Page) {
	t.Helper()
	const trigger = `document.querySelector('[data-slot="desktop-local-approval-mode"]')`
	if _, err := page.Eval(`(() => {
		const trigger = ` + trigger + `
		trigger.focus({preventScroll: true})
		trigger.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowDown', bubbles: true, cancelable: true}))
	})()`); err != nil {
		t.Fatal(err)
	}
	const options = `document.getElementById((` + trigger + `).getAttribute('aria-controls'))?.querySelectorAll('[role="menuitemradio"]')`
	whiteboxWait(t, page, `(() => {
		const items = `+options+`
		return items?.length === 2 && document.activeElement === items[0] &&
			items[0].getAttribute('aria-checked') === 'true' &&
			items[1].getAttribute('aria-checked') === 'false' &&
			Array.from(items).every(item => {
				const { left, top, right, bottom } = item.getBoundingClientRect()
				return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight &&
					item.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
			})
	})()`)
	if _, err := page.Eval(`document.activeElement.dispatchEvent(new KeyboardEvent(
		'keydown', {key: 'Escape', bubbles: true, cancelable: true}))`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, `(`+trigger+`)?.getAttribute('aria-expanded') === 'false' && document.activeElement === `+trigger)
}

func emitNativeWorkbenchArtifact(
	t *testing.T,
	d *Desktop,
	page *mygo.Page,
	workspace, name string,
) {
	t.Helper()
	path := filepath.Join(workspace, name)
	if err := os.WriteFile(path, []byte("Native workbench artifact preview."), 0o600); err != nil {
		t.Fatal(err)
	}
	value, err := page.Eval(`location.pathname.split('/').at(-1)`)
	threadID, ok := value.(string)
	if err != nil || !ok || !validUUID(threadID) {
		t.Fatalf("invalid native thread route: value=%v error=%v", value, err)
	}
	d.localCodex.mu.Lock()
	run := d.localCodex.run
	d.localCodex.mu.Unlock()
	if run == nil {
		t.Fatal("native Codex runtime is missing")
	}
	var turnID string
	waitNativeWorkbench(t, 10*time.Second, "the native turn id", func() bool {
		run.client.mu.Lock()
		execution, exists := run.client.activeTurns[threadID]
		run.client.mu.Unlock()
		if exists {
			turnID = execution.turnID
		}
		return turnID != ""
	})
	d.emitLocalCodexEvent(run, LocalCodexEvent{
		Kind:     "itemCompleted",
		ThreadID: threadID,
		TurnID:   turnID,
		Item: &LocalCodexItem{
			ID: "whitebox-layout-file", Kind: "fileChange", Status: "completed",
			Paths: []string{path},
		},
	})
	d.emitLocalCodexEvent(run, LocalCodexEvent{
		Kind:     "planUpdated",
		ThreadID: threadID,
		TurnID:   turnID,
		Plan: &LocalCodexPlan{Steps: []LocalCodexPlanStep{
			{Step: "Inspect the workspace", Status: "completed"},
			{Step: "Write the report", Status: "inProgress"},
		}},
	})
	whiteboxWait(t, page, `document.querySelector('[data-slot="desktop-local-file-change"]') !== null &&
		document.querySelector('[data-slot="desktop-local-plan"][data-state="active"]') !== null`)
}

func assertNativeWorkbenchArtifactLayouts(t *testing.T, win *mygo.Window, name string) {
	t.Helper()
	page := win.Page()
	frame := win.Bounds()
	previewLabel := strconv.Quote("Preview " + name)
	const overviewToggle = `document.querySelector('[data-slot="desktop-local-task-overview-toggle"]')`
	const overviewHeading = `document.getElementById('desktop-local-task-overview-heading')`
	openPreview := `Array.from(document.querySelectorAll('button')).find(button => button.getAttribute('aria-label') === ` + previewLabel + `)`
	openOverview := func() {
		t.Helper()
		if _, err := page.Eval(`(` + overviewToggle + `)?.click()`); err != nil {
			t.Fatal(err)
		}
		whiteboxWait(t, page, overviewHeading+` !== null && document.activeElement === `+overviewHeading+` && `+openPreview+` !== undefined`)
	}
	closePreview := func(focus string) {
		t.Helper()
		if _, err := page.Eval(`document.querySelector('[data-slot="desktop-local-artifact-preview"] button[aria-label="Close"]')?.click()`); err != nil {
			t.Fatal(err)
		}
		whiteboxWait(t, page, `document.querySelector('[data-slot="desktop-local-artifact-preview"]') === null && document.activeElement === `+focus)
	}

	win.SetBounds(mygo.Rectangle{X: frame.X, Y: frame.Y, Width: desktopMinimumWindowWidth, Height: desktopMinimumWindowHeight})
	whiteboxWait(t, page, fmt.Sprintf(`window.innerWidth === %d && window.innerHeight === %d`, desktopMinimumWindowWidth, desktopMinimumWindowHeight))
	setNativeWorkbenchSidebar(t, page, true)
	openOverview()
	whiteboxWait(t, page, `document.querySelector('[data-slot="desktop-local-task-overview"][data-layout="inline"] [role="progressbar"][aria-valuenow="1"]') !== null`)
	if _, err := page.Eval(`(` + openPreview + `).focus()`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, `(() => {
		const trigger = `+openPreview+`
		const rect = trigger?.getBoundingClientRect()
		const transcript = document.querySelector('[data-slot="desktop-local-transcript"]')?.getBoundingClientRect()
		return rect && transcript && rect.top >= transcript.top && rect.bottom <= transcript.bottom &&
			document.activeElement === trigger && trigger.contains(document.elementFromPoint(
				rect.left + rect.width / 2, rect.top + rect.height / 2))
	})()`)
	if _, err := page.Eval(openPreview + `.click()`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, `(() => {
		const preview = document.querySelector('[data-slot="desktop-local-artifact-preview"][data-layout="focused"]')
		const main = document.querySelector('main')
		const body = preview?.querySelector('[data-slot="desktop-local-artifact-body"]')
		const close = preview?.querySelector('button[aria-label="Close"]')
		const bounds = element => element?.getBoundingClientRect()
		const previewBounds = bounds(preview)
		const mainBounds = bounds(main)
		const hittable = element => {
			const rect = bounds(element)
			return rect && element.contains(document.elementFromPoint(
				rect.left + rect.width / 2, rect.top + rect.height / 2))
		}
		return previewBounds && mainBounds && body && body.tabIndex === 0 &&
			previewBounds.left >= mainBounds.left && previewBounds.right <= mainBounds.right &&
			Math.abs(previewBounds.top - mainBounds.top) <= 1 &&
			Math.abs(previewBounds.bottom - mainBounds.bottom) <= 1 &&
			hittable(close) && document.documentElement.scrollWidth <= innerWidth
	})()`)
	captureWorkbenchPage(t, win, "local-artifact-focused-720x540")
	closePreview(openPreview)
	if _, err := page.Eval(`(` + overviewToggle + `)?.click()`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, overviewHeading+` === null && document.activeElement === `+overviewToggle)

	win.SetBounds(mygo.Rectangle{X: frame.X, Y: frame.Y, Width: 1200, Height: 800})
	whiteboxWait(t, page, `window.innerWidth === 1200 && window.innerHeight === 800`)
	setNativeWorkbenchSidebar(t, page, true)
	openOverview()
	whiteboxWait(t, page, `(() => {
		const rail = document.querySelector('[data-slot="desktop-local-task-overview"][data-layout="docked"]')
		const pane = rail?.getBoundingClientRect()
		const railTitle = rail?.querySelector('header')?.getBoundingClientRect()
		const taskTitle = document.querySelector('[data-slot="desktop-workbench-task-titlebar"]')?.getBoundingClientRect()
		const toggleLabel = (`+overviewToggle+`)?.querySelector('span')
		const main = document.querySelector('main')?.getBoundingClientRect()
		const sidebar = document.querySelector('#desktop-workbench-sidebar')?.getBoundingClientRect()
		const composer = document.querySelector('[data-slot="desktop-local-composer"]')?.getBoundingClientRect()
		const progress = rail?.querySelector('[role="progressbar"][aria-valuenow="1"]')
		return pane && railTitle && taskTitle && main && sidebar && composer && progress &&
			Math.abs(railTitle.bottom - taskTitle.bottom) <= 1 &&
			toggleLabel?.clientWidth > 0 && toggleLabel.scrollWidth <= toggleLabel.clientWidth + 1 &&
			Math.abs(pane.top - main.top) <= 1 && Math.abs(pane.bottom - main.bottom) <= 1 &&
			Math.abs(pane.bottom - sidebar.bottom) <= 1 &&
			Math.abs(pane.right - main.right) <= 1 && composer.right <= pane.left &&
			document.documentElement.scrollWidth <= innerWidth
	})()`)
	captureWorkbenchPage(t, win, "local-overview-docked-1200x800")
	if _, err := page.Eval(openPreview + `.click()`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, `(() => {
		const preview = document.querySelector('[data-slot="desktop-local-artifact-preview"][data-layout="docked"]')
		const main = document.querySelector('main')
		const transcript = document.querySelector('[data-slot="desktop-local-transcript"]')
		const composer = document.querySelector('[data-slot="desktop-local-composer"]')
		const close = preview?.querySelector('button[aria-label="Close"]')
		const bounds = element => element?.getBoundingClientRect()
		const previewBounds = bounds(preview)
		const mainBounds = bounds(main)
		const transcriptBounds = bounds(transcript)
		const composerBounds = bounds(composer)
		const closeBounds = bounds(close)
		return previewBounds && mainBounds && transcriptBounds && composerBounds && closeBounds &&
			Math.abs(previewBounds.top - mainBounds.top) <= 1 &&
			Math.abs(previewBounds.bottom - mainBounds.bottom) <= 1 &&
			Math.abs(previewBounds.right - mainBounds.right) <= 1 &&
			transcriptBounds.right <= previewBounds.left &&
			composerBounds.right <= previewBounds.left &&
			close.contains(document.elementFromPoint(
				closeBounds.left + closeBounds.width / 2,
				closeBounds.top + closeBounds.height / 2)) &&
			document.documentElement.scrollWidth <= innerWidth
	})()`)
	captureWorkbenchPage(t, win, "local-artifact-docked-1200x800")
	closePreview(overviewToggle)
}

func waitNativeWorkbench(
	t *testing.T,
	timeout time.Duration,
	what string,
	condition func() bool,
) {
	t.Helper()
	timer := time.NewTimer(timeout)
	ticker := time.NewTicker(50 * time.Millisecond)
	defer timer.Stop()
	defer ticker.Stop()
	for {
		if condition() {
			return
		}
		select {
		case <-t.Context().Done():
			t.Fatalf("waiting for %s: %v", what, t.Context().Err())
		case <-timer.C:
			t.Fatalf("timed out waiting for %s", what)
		case <-ticker.C:
		}
	}
}
