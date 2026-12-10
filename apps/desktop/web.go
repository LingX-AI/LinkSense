package main

import (
	"context"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/egoist/mygo"
)

const (
	desktopBridgeVersion       = 1
	desktopMinimumWindowWidth  = 720
	desktopMinimumWindowHeight = 540
)

type HostInfo struct {
	BridgeVersion    int    `json:"bridgeVersion"`
	ServerURL        string `json:"serverUrl"`
	InstanceName     string `json:"instanceName,omitzero"`
	Platform         string `json:"platform"`
	Version          string `json:"version"`
	DesktopWorkbench bool   `json:"desktopWorkbench,omitzero"`
	CanChangeServer  bool   `json:"canChangeServer,omitzero"`
}

// Desktop exposes only the capabilities used by the shared application UI.
type Desktop struct {
	mu                        sync.RWMutex
	server                    *url.URL
	serverProfile             ServerProfile
	desktopLoginPath          string
	fixedServer               bool
	window                    *mygo.Window
	connectionFlow            *serverConnectionFlow
	pendingConnectOrigin      string
	shellInstalled            bool
	session                   *sessionTransport
	account                   workspaceAccount
	localCodexWorkspaceDialog func(mygo.OpenDialogOptions) ([]string, error)
	login                     *browserLoginAttempt
	openBrowser               func(string) error
	localCodex                desktopLocalCodex
	remoteControl             desktopRemoteControl
	localCodexNotifications   localCodexNotificationState
	desktopWorkbench          bool
	updates                   *desktopUpdates
	// computerShortcut is the optional background Pause/Stop binding. It is
	// installed only on macOS and released on quit; the app-menu accelerators
	// remain the app-local fallback.
	computerShortcut *computerEmergencyShortcut
	// diagnostics guards the single native export and provides local test seams.
	diagnostics  desktopDiagnostics
	performance  desktopPerformanceState
	dataRoot     string
	shutdownOnce sync.Once
	// closeToTray and preferencesWritable are used only on the main thread.
	closeToTray bool
	// Only the main window's UI callbacks access these fields.
	artifactEditorPageGone     bool
	artifactConfirming         bool
	artifactNavigationPending  bool
	artifactNavigationRevision uint64
	// quitting is set by OnBeforeQuit and cleared by OnQuitCanceled. The
	// diagnostics worker reads it off the main thread, so it is atomic.
	quitting            atomic.Bool
	preferencesWritable bool
}

func (d *Desktop) configure(profile ServerProfile, store credentialStore, dataRoot string) {
	server, _ := profile.ServerURL()
	client := newDesktopHTTPClient(server, profile.InstanceID, store)
	session := client.Transport.(*sessionTransport)
	session.account = &d.account
	session.verifyInstance = d.desktopWorkbench
	if !mygo.IsDev() {
		session.appVersion = desktopAppVersion()
	}
	session.offlineEnabled = d.desktopWorkbench
	sessionPath := filepath.Join(dataRoot, "sessions", session.secretKey())
	session.signedOutPath = sessionPath + ".signed-out"
	session.profileInvalidPath = sessionPath + ".profile-invalid"
	if _, err := os.Stat(session.profileInvalidPath); !errors.Is(err, os.ErrNotExist) {
		session.profileInvalid.Store(true)
	}
	d.account.setOnClear(func() {
		d.cancelInvalidLocalCodex()
		if updates := d.updateController(); updates != nil {
			updates.cancelUpdateNotification()
		}
	})
	d.mu.Lock()
	d.server = server
	d.serverProfile = profile
	d.desktopLoginPath = profile.DesktopLoginPath
	d.dataRoot = dataRoot
	d.session = session
	if runtime.GOOS == "darwin" && desktopUpdateFeed != "" {
		// Only C's self-hosted URL-directory workflow gets the in-place
		// lifecycle. Legacy package feeds keep CheckForUpdate and can never
		// stage an install; Windows keeps the same check-only bridge.
		d.updates = newDesktopUpdates(d)
	}
	d.mu.Unlock()
	d.localCodex.mu.Lock()
	d.localCodex.closed = false
	d.localCodex.mu.Unlock()
}

// shutdown is idempotent because App.OnQuit runs it synchronously (also on
// session end, which may skip main's defers) and main defers it as well.
func (d *Desktop) shutdown() {
	d.shutdownOnce.Do(func() {
		d.stopLocalCodex()
		if updates := d.updateController(); updates != nil {
			updates.shutdown()
		}
		d.cancelSignIn()
	})
}

func (d *Desktop) ClearSession(ctx context.Context) error {
	d.mu.Lock()
	if err := d.checkCallerLocked(ctx); err != nil {
		d.mu.Unlock()
		return err
	}
	session := d.session
	if session == nil || !session.active() {
		d.mu.Unlock()
		return errors.New("DESKTOP_HOST_NOT_READY")
	}
	if session.signOutPending.Load() {
		d.mu.Unlock()
		return errors.New("DESKTOP_SIGN_OUT_REQUIRED")
	}
	session.markSignOut()
	attempt := d.login
	d.mu.Unlock()
	if attempt != nil {
		attempt.cancel()
	}
	session.clearAccount()
	return session.clearSession()
}

func (d *Desktop) mainWindow() *mygo.Window {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return d.window
}

func (d *Desktop) checkCaller(ctx context.Context) error {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return d.checkCallerLocked(ctx)
}

func (d *Desktop) checkCallerLocked(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	win := d.window
	if win == nil || win.IsDestroyed() || mygo.CallerPage(ctx) != win.Page() {
		return errors.New("DESKTOP_CALLER_FORBIDDEN")
	}
	return nil
}

// desktopAppVersion returns the app bundle version MyGo reports. Unpackaged
// development builds have none.
func desktopAppVersion() string {
	return mygo.App.Version()
}

func desktopAppVersionHeaderValue() (string, bool) {
	version := desktopAppVersion()
	if len(version) < 1 || len(version) > 40 {
		return "", false
	}
	for index := 0; index < len(version); index++ {
		char := version[index]
		if (char < 'a' || char > 'z') && (char < 'A' || char > 'Z') &&
			(char < '0' || char > '9') && char != '.' && char != '_' &&
			char != '+' && char != '-' {
			return "", false
		}
	}
	return version, true
}

func (d *Desktop) Info(ctx context.Context) (HostInfo, error) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	if err := d.checkCallerLocked(ctx); err != nil {
		return HostInfo{}, err
	}
	if d.server == nil {
		return HostInfo{}, errors.New("DESKTOP_HOST_NOT_READY")
	}
	version := desktopAppVersion()
	if version == "" {
		version = "development"
	}
	return HostInfo{
		BridgeVersion:    desktopBridgeVersion,
		ServerURL:        d.server.String(),
		InstanceName:     d.serverProfile.DisplayName,
		Platform:         runtime.GOOS,
		Version:          version,
		DesktopWorkbench: d.desktopWorkbench,
		CanChangeServer:  !d.fixedServer,
	}, nil
}

func externalURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") ||
		u.Host == "" || u.User != nil || strings.ContainsAny(raw, "\x00\r\n") {
		return nil, errors.New("DESKTOP_EXTERNAL_URL_FORBIDDEN")
	}
	return u, nil
}

func (d *Desktop) OpenExternal(ctx context.Context, raw string) error {
	if err := d.checkCaller(ctx); err != nil {
		return err
	}
	u, err := externalURL(raw)
	if err != nil {
		return err
	}
	return d.openInSystemBrowser(u.String())
}

func (d *Desktop) openInSystemBrowser(raw string) error {
	if d.openBrowser != nil {
		return d.openBrowser(raw)
	}
	return mygo.Shell.OpenExternal(raw)
}

func frontendNavigation(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Port() != "" {
		return false
	}
	return (u.Scheme == "mygo" && u.Host == "localhost") ||
		(u.Scheme == "http" && (u.Host == "mygo.localhost" || u.Host == "localhost.mygo.localhost"))
}

func validUUID(id string) bool {
	if len(id) != 36 {
		return false
	}
	for i, c := range id {
		if i == 8 || i == 13 || i == 18 || i == 23 {
			if c != '-' {
				return false
			}
		} else if !strings.ContainsRune("0123456789abcdefABCDEF", c) {
			return false
		}
	}
	return true
}

func (d *Desktop) openMainWindow() {
	d.openMainWindowInSession(nil)
}

func (d *Desktop) openMainWindowInSession(session *mygo.Session) {
	pageOptions := mygo.PageOptions{DevTools: mygo.DevToolsDisabled, Session: session}
	if runtime.GOOS == "darwin" || runtime.GOOS == "windows" {
		// Keep the local workbench current when the window is hidden in the tray.
		pageOptions.BackgroundThrottling = mygo.ThrottlingOff
	}
	options := mygo.WindowOptions{
		Title: "LinkSense", URL: "/",
		Width: 1200, Height: 800,
		MinWidth: desktopMinimumWindowWidth, MinHeight: desktopMinimumWindowHeight,
		StateKey: "desktop-main",
		Page:     pageOptions,
	}
	if runtime.GOOS == "darwin" {
		// Keep the native traffic lights and let the shared UI own the top area.
		// A larger top inset aligns them with the compact brand row.
		options.TitleBarStyle = mygo.TitleBarHidden
		options.TrafficLightPosition = &mygo.Point{X: 14, Y: 14}
	}
	win := mygo.NewWindow(options)
	d.mu.Lock()
	d.window = win
	d.mu.Unlock()
	page := win.Page()
	d.resetArtifactEditorPage(win, false)
	page.OnDidNavigate(func(string) { d.resetArtifactEditorPage(win, false) })
	page.OnDidFailLoad(func(*mygo.LoadError) {
		if d.mainWindow() == win && !page.IsLoading() {
			d.finishArtifactPageNavigation(d.artifactNavigationRevision)
		}
	})
	page.OnRenderProcessGone(func(string) { d.resetArtifactEditorPage(win, true) })
	page.OnContextMenu(removeUnguardedContextMenuNavigation)
	page.OnWillNavigate(func(event *mygo.NavigateEvent) {
		if frontendNavigation(event.URL) {
			if d.quitting.Load() {
				event.PreventDefault()
				return
			}
			target, _, hasFragment := strings.Cut(event.URL, "#")
			current, _, _ := strings.Cut(page.URL(), "#")
			if d.artifactNavigationPending || (hasFragment && target == current) {
				return
			}
			if d.confirmArtifactEditorDeparture(win) != nil {
				event.PreventDefault()
				return
			}
			d.beginArtifactPageNavigation(win)
			return
		}
		event.PreventDefault()
		if u, err := externalURL(event.URL); err == nil && event.UserInitiated {
			_ = mygo.Shell.OpenExternal(u.String())
		}
	})
	page.SetWindowOpenHandler(func(request mygo.WindowOpenRequest) *mygo.WindowOptions {
		if u, err := externalURL(request.URL); err == nil && request.UserInitiated {
			_ = mygo.Shell.OpenExternal(u.String())
		}
		return nil
	})
	win.OnClose(func(event *mygo.CloseEvent) { d.closeMainWindow(event, win.Hide) })
	win.OnClosed(func() { d.resetArtifactEditorPage(win, true) })
}

func removeUnguardedContextMenuNavigation(event *mygo.ContextMenuEvent) {
	// MyGo skips OnWillNavigate for native reload and history actions.
	event.Menu.Remove(mygo.ContextMenuReload, mygo.ContextMenuBack, mygo.ContextMenuForward)
}
