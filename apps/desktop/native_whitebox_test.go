//go:build desktop_whitebox

package main

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/fetch"
)

// nativeWhiteboxAPI is the optional test-only API hook. It is deliberately
// platform-neutral so a desktop_whitebox build that excludes a fixture's
// platform-specific _test.go file still compiles this generic file.
type nativeWhiteboxAPI func(http.ResponseWriter, *http.Request) bool

var nativeWhitebox struct {
	desktop       *Desktop
	store         *memoryCredentialStore
	server        *httptest.Server
	dataRoot      string
	logins        atomic.Int32
	refresh       atomic.Int32
	logouts       atomic.Int32
	protocol      atomic.Int32
	api           atomic.Pointer[nativeWhiteboxAPI]
	bootstrapFail atomic.Bool
}

// The real platform WebView runs on the main thread; fixtures never use an account or a GUI automation permission.
func TestMain(m *testing.M) {
	dist := os.Getenv("LINKSENSE_DESKTOP_WEB_DIST")
	if !filepath.IsAbs(dist) {
		fmt.Fprintln(os.Stderr, "LINKSENSE_DESKTOP_WEB_DIST must select a built shared Web UI")
		os.Exit(1)
	}
	if _, err := os.Stat(filepath.Join(dist, "index.html")); err != nil {
		fmt.Fprintln(os.Stderr, "Shared Web build is missing")
		os.Exit(1)
	}
	mygo.App.SetName("LinkSense Desktop Whitebox")
	mygo.App.OnWindowAllClosed(func() {})
	mygo.SetFrontend(os.DirFS(dist))
	dataRoot, err := os.MkdirTemp("", "linksense-native-whitebox-")
	if err != nil {
		fmt.Fprintln(os.Stderr, "Native whitebox data directory is unavailable")
		os.Exit(1)
	}
	mygo.App.SetPath(mygo.PathUserData, dataRoot)
	nativeWhitebox.dataRoot = dataRoot
	nativeWhitebox.store = &memoryCredentialStore{}
	nativeWhitebox.protocol.Store(1)
	nativeWhitebox.server = httptest.NewServer(http.HandlerFunc(whiteboxAPI))
	server, _ := url.Parse(nativeWhitebox.server.URL)
	nativeWhitebox.desktop = &Desktop{desktopWorkbench: true}
	nativeWhitebox.desktop.configure(testServerProfile(server.String()), nativeWhitebox.store, dataRoot)
	nativeWhitebox.desktop.openBrowser = func(raw string) error {
		authorization, err := url.Parse(raw)
		if err != nil || authorization.Path != "/desktop/authorize" || authorization.Query().Get("redirect_uri") != desktopLoginRedirectURI {
			return fmt.Errorf("unexpected browser authorization destination")
		}
		callback := url.Values{
			"state": {authorization.Query().Get("state")},
			"code":  {strings.Repeat("c", 43)},
		}.Encode()
		nativeWhitebox.desktop.handleOpenURL(desktopLoginRedirectURI + "?" + callback)
		return nil
	}
	mygo.Bind(nativeWhitebox.desktop)
	mygo.Use(fetch.New(fetch.Options{
		Client: &http.Client{
			Transport:     &configuredTransport{desktop: nativeWhitebox.desktop},
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}))
	exitCode := make(chan int, 1)
	mygo.App.WhenReady(func() {
		go func() {
			exitCode <- m.Run()
			mygo.App.Quit()
		}()
	})
	err = mygo.App.Run()
	nativeWhitebox.server.Close()
	_ = os.RemoveAll(dataRoot)
	if err != nil {
		fmt.Fprintln(os.Stderr, "Native whitebox application failed")
		os.Exit(1)
	}
	os.Exit(<-exitCode)
}

func whiteboxAPI(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/native-frame-probe" {
		w.Header().Set("Content-Type", "text/html")
		// The probe publishes two booleans; the parent checks the exact frame
		// and origin before considering the report.
		_, _ = fmt.Fprint(w, `<!doctype html><script>
			let parentBlocked = false;
			try { void parent.mygo; } catch { parentBlocked = true; }
			parent.postMessage({hostAvailable: !!window.mygo, parentBlocked}, "*");
		</script>`)
		return
	}
	serveWhiteboxAPI(w, r, refreshCookieName, strings.Repeat("a", 64))
}

const whiteboxAccessToken = "browser-test-access-token-0000000000000000"

func browserAuthorized(w http.ResponseWriter, r *http.Request) bool {
	if r.Header.Get("Authorization") == "Bearer "+whiteboxAccessToken {
		return true
	}
	w.WriteHeader(http.StatusUnauthorized)
	return false
}

func serveWhiteboxAPI(w http.ResponseWriter, r *http.Request, cookieName, refreshToken string) {
	w.Header().Set("Content-Type", "application/json")
	protocol := fmt.Sprint(nativeWhitebox.protocol.Load())
	if requested := r.Header.Get(desktopProtocolHeader); requested != "" {
		w.Header().Set(desktopProtocolHeader, protocol)
		if requested != protocol || r.Header.Get("X-Linksense-Client-Build") != desktopClientBuild {
			w.WriteHeader(http.StatusConflict)
			_ = json.NewEncoder(w).Encode(map[string]any{"success": false, "error_code": "DESKTOP_UPDATE_REQUIRED"})
			return
		}
	} else if build := r.Header.Get("X-Linksense-Client-Build"); build != "" {
		if _, err := hex.DecodeString(build); err != nil || len(build) != 64 || build != strings.ToLower(build) || build == desktopClientBuild {
			w.WriteHeader(http.StatusConflict)
			_ = json.NewEncoder(w).Encode(map[string]any{"success": false, "error_code": "CLIENT_UPDATE_REQUIRED"})
			return
		}
		w.Header().Set("X-Linksense-Build", build)
	}
	// A test may install optional synthetic rows that share this authentic
	// protocol/build gate and its response headers.
	if api := nativeWhitebox.api.Load(); api != nil && (*api)(w, r) {
		return
	}
	data := any(map[string]any{"items": []any{}, "next_cursor": nil})
	user := map[string]any{
		"id": "10000000-0000-4000-8000-000000000001", "name": "Eli", "email": "eli@example.com",
		"role": "admin", "status": "active", "avatar_url": nil, "avatar_object_key": nil,
		"preferred_locale": "en-US", "language": "en-US", "running_message_action": "queue",
		"registration_source": "organization_invitation",
		"last_login_at":       "2026-07-11T08:00:00Z", "last_login_method": "password",
		"password_updated_at": "2026-07-11T08:00:00Z",
		"created_at":          "2026-07-11T08:00:00Z", "updated_at": "2026-07-11T08:00:00Z",
	}
	switch r.URL.Path {
	case desktopInstancePath:
		writeTestInstanceDescriptor(w, testServerProfile("http://"+r.Host))
		return
	case "/api/v1/system/bootstrap":
		if nativeWhitebox.bootstrapFail.Load() {
			w.WriteHeader(http.StatusInternalServerError)
			_ = json.NewEncoder(w).Encode(map[string]any{"success": false, "error_code": "FIXTURE_BOOTSTRAP_FAILURE"})
			return
		}
		data = map[string]any{"initialized": true, "system_name": "LinkSense", "default_language": "en-US"}
	case "/api/v1/auth/login", desktopLoginExchangePath, "/api/v1/auth/refresh":
		if r.URL.Path == "/api/v1/auth/refresh" {
			cookie, err := r.Cookie(cookieName)
			if err != nil || cookie.Value != refreshToken {
				w.WriteHeader(http.StatusUnauthorized)
				_ = json.NewEncoder(w).Encode(map[string]any{"success": false, "error_code": "AUTH_SESSION_EXPIRED"})
				return
			}
			nativeWhitebox.refresh.Add(1)
		} else {
			nativeWhitebox.logins.Add(1)
		}
		http.SetCookie(w, &http.Cookie{
			Name: cookieName, Value: refreshToken,
			Path: "/api/v1/auth", HttpOnly: true, MaxAge: 3600,
		})
		if r.URL.Path == desktopLoginExchangePath {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		authUser := maps.Clone(user)
		for _, key := range []string{"avatar_url", "language", "registration_source"} {
			delete(authUser, key)
		}
		data = map[string]any{
			"access_token":               whiteboxAccessToken,
			"access_token_expires_at":    time.Now().Add(time.Hour).UTC().Format(time.RFC3339),
			"refresh_session_expires_at": time.Now().Add(24 * time.Hour).UTC().Format(time.RFC3339),
			"user":                       authUser,
		}
	case "/api/v1/me":
		if !browserAuthorized(w, r) {
			return
		}
		data = user
	case "/api/v1/auth/logout":
		if cookie, err := r.Cookie(cookieName); err == nil && cookie.Value == refreshToken {
			nativeWhitebox.logouts.Add(1)
		}
		http.SetCookie(w, &http.Cookie{Name: cookieName, Path: "/api/v1/auth", HttpOnly: true, MaxAge: -1})
		w.WriteHeader(http.StatusNoContent)
		return
	case "/api/v1/me/model-preference":
		if !browserAuthorized(w, r) {
			return
		}
		data = map[string]any{
			"configured": false, "models": []any{}, "default_model": nil,
			"selected_model": nil, "selected_reasoning_effort": nil,
		}
	}
	_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": data})
}

func whiteboxWait(t *testing.T, page *mygo.Page, expression string) {
	t.Helper()
	whiteboxWaitContext(t, t.Context(), page, expression)
}

func whiteboxWaitContext(t *testing.T, parent context.Context, page *mygo.Page, expression string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(parent, 25*time.Second)
	defer cancel()
	var last any
	for ctx.Err() == nil {
		value, err := page.EvalContext(ctx, expression)
		if err == nil && value == true {
			return
		}
		last = value
		select {
		case <-ctx.Done():
		case <-time.After(100 * time.Millisecond):
		}
	}
	diagnostic, stop := context.WithTimeout(parent, time.Second)
	defer stop()
	body, _ := page.EvalContext(diagnostic, "document.body.innerText.slice(0, 1500)")
	host, _ := page.EvalContext(diagnostic, `mygo.call("Desktop.Info").then(info => ({bridgeVersion: info.bridgeVersion, platform: info.platform, version: info.version})).catch(error => ({error: String(error)}))`)
	t.Fatalf("native page condition failed: %s; last=%v; host=%v; body=%v", expression, last, host, body)
}

func whiteboxReload(t *testing.T, page *mygo.Page) {
	t.Helper()
	whiteboxReloadContext(t, t.Context(), page)
}

func whiteboxReloadContext(t *testing.T, ctx context.Context, page *mygo.Page) {
	t.Helper()
	ready := make(chan struct{}, 1)
	off := page.OnDOMReady(func() {
		select {
		case ready <- struct{}{}:
		default:
		}
	})
	defer off()
	page.Reload()
	select {
	case <-ready:
	case <-ctx.Done():
		t.Fatal("the native WebView reload deadline expired")
	case <-time.After(10 * time.Second):
		t.Fatal("the native WebView did not reload its document")
	}
}

func nativeWhiteboxSession(t *testing.T, signedIn bool) {
	t.Helper()
	if err := mygo.DefaultSession().ClearData(mygo.SiteDataAll); err != nil {
		t.Fatal(err)
	}
	session := nativeWhitebox.desktop.session
	if err := session.clearSession(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := session.clearSession(); err != nil {
			t.Error(err)
		}
		nativeWhitebox.protocol.Store(1)
	})
	session.mu.Lock()
	defer session.mu.Unlock()
	if err := session.allowNewSession(); err != nil {
		t.Fatal(err)
	}
	if !signedIn {
		return
	}
	refresh, err := json.Marshal(storedRefreshSession{
		Token: strings.Repeat("a", 64), ExpiresAt: time.Now().Add(time.Hour),
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := nativeWhitebox.store.Set(session.secretKey(), refresh); err != nil {
		t.Fatal(err)
	}
}

const whiteboxDesktopLogin = `location.pathname === "/login" &&
	document.querySelector("[data-desktop-sign-in]") !== null`
const whiteboxDesktopWorkbench = `location.pathname === "/desktop/workbench/local" &&
	document.querySelector('[data-slot="desktop-workbench"]') !== null`
const whiteboxDesktopSettings = `document.querySelector('[data-slot="desktop-workbench-settings-page"]') !== null`

func TestNativeSharedUILoginAndSecureSessionRestore(t *testing.T) {
	nativeWhiteboxSession(t, false)
	nativeWhitebox.logins.Store(0)
	desktop := nativeWhitebox.desktop
	desktop.openMainWindow()
	win := desktop.mainWindow()
	defer win.Destroy()
	page := win.Page()
	whiteboxWait(t, page, whiteboxDesktopLogin)
	policy, err := page.Eval(`document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content.includes("script-src 'self' 'wasm-unsafe-eval'") === true`)
	if err != nil || policy != true {
		t.Fatal("the embedded UI lost the shared Web content security policy")
	}
	if _, err := page.Eval(`
		if (document.querySelector("#login-email") || document.querySelector('input[type="password"]'))
			throw new Error("desktop retained its embedded password login");
		document.querySelector("[data-desktop-sign-in]").click();
	`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, whiteboxDesktopWorkbench)
	if nativeWhitebox.logins.Load() != 1 || !storeHasSession(nativeWhitebox.store) {
		t.Fatal("shared login did not use the native credential store")
	}
	stored, err := page.Eval(`localStorage.getItem("linksense.auth.access-session")`)
	if err != nil || stored != nil {
		t.Fatal("desktop access token was persisted in WebView storage")
	}
	before := nativeWhitebox.refresh.Load()
	whiteboxReload(t, page)
	whiteboxWait(t, page, whiteboxDesktopWorkbench)
	if nativeWhitebox.refresh.Load() <= before {
		t.Fatal("reloading the shared UI did not restore the native refresh session")
	}
	info, err := page.Eval(`mygo.call("Desktop.Info").then(info => info.bridgeVersion === 1)`)
	if err != nil || info != true {
		t.Fatal("generated native host API is unavailable")
	}
	if _, err := page.Eval(fmt.Sprintf(`(() => {
		const origin = %q;
		const frame = document.createElement("iframe");
		window.addEventListener("message", event => {
			if (event.source === frame.contentWindow && event.origin === origin)
				window.__nativeFrameProbe = event.data;
		});
		frame.src = origin + "/native-frame-probe";
		document.body.append(frame);
	})()`, nativeWhitebox.server.URL)); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, `window.__nativeFrameProbe?.parentBlocked === true &&
		window.__nativeFrameProbe?.hostAvailable === false`)
	nativeWhitebox.protocol.Store(2)
	whiteboxReload(t, page)
	whiteboxWait(t, page, `document.querySelector('[role="dialog"]') !== null && document.body.innerText.includes("incompatible")`)
	if _, err := page.Eval(`Array.from(document.querySelectorAll('[role="dialog"] button')).find(button => button.textContent.trim() === "Check for updates")?.click()`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, `document.body.innerText.includes("This installation cannot check for updates.")`)
	const retryButton = `Array.from(document.querySelectorAll('[role="dialog"] button')).find(button => button.textContent.trim() === "Retry")`
	var discard, prompts atomic.Int32
	stubArtifactDiscardDialog(t, func(opts mygo.MessageOptions) int {
		prompts.Add(1)
		return int(discard.Load())
	})
	mygo.RunOnMain(func() {
		desktop.localCodex.mu.Lock()
		defer desktop.localCodex.mu.Unlock()
		desktop.localCodex.setArtifactEditorStateLocked(artifactEditorDirty, accountLease{})
	})
	nativeWhitebox.protocol.Store(1)
	if _, err := page.Eval(`window.__nativeRetryProbe = true; ` + retryButton + `.click()`); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for prompts.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(25 * time.Millisecond)
	}
	if prompts.Load() != 1 {
		t.Fatalf("retry did not request one native discard confirmation: %d", prompts.Load())
	}
	whiteboxWait(t, page, `window.__nativeRetryProbe === true && `+retryButton+`?.hasAttribute("aria-busy") === false`)
	if editor, _ := desktop.artifactEditorState(); editor != artifactEditorDirty {
		t.Fatalf("canceling retry cleared the editor marker: %s", editor)
	}
	discard.Store(1)
	if _, err := page.Eval(retryButton + `.click()`); err != nil {
		t.Fatal(err)
	}
	whiteboxWait(t, page, whiteboxDesktopWorkbench)
	if editor, _ := desktop.artifactEditorState(); editor != artifactEditorClean || prompts.Load() != 2 {
		t.Fatalf("confirmed retry did not replace the document: editor=%s prompts=%d", editor, prompts.Load())
	}
	beforeLogout := nativeWhitebox.logouts.Load()
	whiteboxSignOut(t, t.Context(), page)
	if nativeWhitebox.logouts.Load() != beforeLogout+1 || storeHasSession(nativeWhitebox.store) {
		t.Fatal("sign-out did not revoke the server refresh session and remove the native credential")
	}
	whiteboxReload(t, page)
	whiteboxWait(t, page, whiteboxDesktopLogin)
}

func whiteboxSignOut(t *testing.T, ctx context.Context, page *mygo.Page) {
	t.Helper()
	if _, err := page.EvalContext(ctx, `document.querySelector('[data-slot="desktop-workbench-sign-out"]').click()`); err != nil {
		t.Fatal(err)
	}
	const confirm = `Array.from(document.querySelectorAll('[role="dialog"] button')).find(button => button.textContent.trim() === "Sign Out")`
	whiteboxWaitContext(t, ctx, page, confirm+` != null`)
	if _, err := page.EvalContext(ctx, confirm+`.click()`); err != nil {
		t.Fatal(err)
	}
	whiteboxWaitContext(t, ctx, page, whiteboxDesktopLogin)
}
