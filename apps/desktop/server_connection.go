package main

import (
	"context"
	"errors"
	"net/url"
	"runtime"
	"strings"

	"github.com/LingX-AI/linksense/apps/desktop/locales"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

type serverConnectionFlow struct {
	desktop         *Desktop
	dataRoot        string
	window          *mygo.Window
	origin          string
	profile         *ServerProfile
	errorCode       string
	requiredVersion string
	verifying       bool
	httpConfirmed   bool
	generation      uint64
}

func (d *Desktop) presentDesktopWindow() {
	d.mu.RLock()
	flow := d.connectionFlow
	d.mu.RUnlock()
	if flow != nil && flow.window != nil && !flow.window.IsDestroyed() {
		flow.window.Show()
		flow.window.Focus()
		return
	}
	d.presentMainWindow()
}

func (d *Desktop) activateServerProfile(profile ServerProfile, fixed bool, dataRoot string) error {
	validated, err := validateServerProfile(profile)
	if err != nil {
		return err
	}
	d.mu.Lock()
	d.fixedServer = fixed
	d.connectionFlow = nil
	d.pendingConnectOrigin = ""
	d.mu.Unlock()
	d.configure(*validated, newDesktopCredentialStore(), dataRoot)
	d.openMainWindow()
	if runtime.GOOS == "darwin" || runtime.GOOS == "windows" {
		if !d.shellInstalled {
			d.installShell(dataRoot)
			d.shellInstalled = true
		}
	}
	d.startUpdates()
	return nil
}

func (d *Desktop) openServerConnectionWindow(dataRoot, initialOrigin, initialError, requiredVersion string) {
	d.mu.Lock()
	if d.connectionFlow != nil && d.connectionFlow.window != nil &&
		!d.connectionFlow.window.IsDestroyed() {
		flow := d.connectionFlow
		d.mu.Unlock()
		if initialOrigin != "" {
			flow.prefill(initialOrigin)
		} else {
			flow.window.Show()
			flow.window.Focus()
		}
		return
	}
	if initialOrigin == "" {
		initialOrigin = d.pendingConnectOrigin
	}
	d.pendingConnectOrigin = ""
	flow := &serverConnectionFlow{
		desktop: d, dataRoot: dataRoot, origin: initialOrigin, errorCode: initialError,
		requiredVersion: requiredVersion,
	}
	d.connectionFlow = flow
	d.mu.Unlock()
	win := mygo.NewWindow(mygo.WindowOptions{
		Title: "LinkSense", Width: 560, Height: 430, MinWidth: 480, MinHeight: 390,
		Content: ui.View(flow.view),
	})
	flow.window = win
}

func (flow *serverConnectionFlow) view(c *ui.Context) {
	tx := locales.In(desktopCurrentLocale())
	theme := c.Theme()
	ui.Column(c).Fill().Padding(28).Gap(16).Children(func() {
		if flow.profile != nil {
			ui.Text(c, tx.ServerConfirmTitle()).Role(ui.RoleHeading).Level(1)
			ui.Text(c, tx.ServerConfirmDescription()).TextColor(theme.TextMuted)
			ui.Column(c).Padding(16).Gap(12).Radius(10).Background(theme.Surface).Children(func() {
				ui.Text(c, tx.ServerInstanceName()).TextColor(theme.TextMuted)
				ui.Text(c, flow.profile.DisplayName).Selectable()
				ui.Text(c, tx.ServerAddress()).TextColor(theme.TextMuted)
				ui.Text(c, flow.profile.Origin).Selectable()
			})
			if strings.HasPrefix(flow.profile.Origin, "http://") {
				ui.Text(c, tx.ServerHTTPWarning()).TextColor(theme.Warning).Role(ui.RoleStatus)
			}
			if flow.errorCode != "" {
				ui.Text(c, flow.errorMessage(tx)).TextColor(theme.Danger).Role(ui.RoleAlert)
			}
			ui.Spacer(c)
			ui.Row(c).Gap(8).Justify(ui.End).Children(func() {
				if ui.Button(c, tx.ServerBack()).Clicked() {
					flow.profile = nil
					flow.errorCode = ""
					flow.requiredVersion = ""
					flow.httpConfirmed = false
					return
				}
				confirmLabel := tx.ServerConfirm()
				if strings.HasPrefix(flow.profile.Origin, "http://") && !flow.httpConfirmed {
					confirmLabel = tx.ServerConfirmHTTP()
				}
				if ui.PrimaryButton(c, confirmLabel).Clicked() {
					flow.confirm()
				}
			})
			return
		}

		ui.Text(c, tx.ServerConnectionTitle()).Role(ui.RoleHeading).Level(1)
		ui.Text(c, tx.ServerConnectionDescription()).TextColor(theme.TextMuted)
		input := ui.TextInput(c, &flow.origin).
			Label(tx.ServerOriginLabel()).
			Placeholder(tx.ServerOriginPlaceholder()).
			AutoFocus()
		if server, err := parseServerURL(flow.origin); err == nil && server.Scheme == "http" {
			ui.Text(c, tx.ServerHTTPWarning()).TextColor(theme.Warning).Role(ui.RoleStatus)
		}
		if flow.errorCode != "" {
			ui.Text(c, flow.errorMessage(tx)).TextColor(theme.Danger).Role(ui.RoleAlert)
		}
		if flow.verifying {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Role(ui.RoleStatus).Children(func() {
				ui.Spinner(c).Label(tx.ServerConnecting())
				ui.Text(c, tx.ServerConnecting()).TextColor(theme.TextMuted)
			})
		}
		ui.Spacer(c)
		ui.Row(c).Gap(8).Justify(ui.End).Children(func() {
			ui.Button(c, tx.Quit()).OnClick(func() { mygo.App.Quit() })
			if ui.PrimaryButton(c, tx.ServerConnect()).
				Disabled(flow.verifying || strings.TrimSpace(flow.origin) == "").
				Clicked() || input.Submitted() {
				flow.verify()
			}
		})
	})
}

func (flow *serverConnectionFlow) errorMessage(tx locales.Messages) string {
	switch flow.errorCode {
	case "DESKTOP_SERVER_URL_INVALID":
		return tx.ServerOriginInvalid()
	case "DESKTOP_SERVER_PROFILE_INVALID":
		return tx.ServerProfileInvalid()
	case "DESKTOP_SERVER_PROFILE_UNAVAILABLE":
		return tx.ServerSaveFailed()
	case "DESKTOP_SIGN_OUT_REQUIRED":
		return tx.ServerSignOutRequired()
	case "DESKTOP_UPDATE_REQUIRED":
		return tx.ServerUpdateRequired(flow.requiredVersion)
	default:
		return tx.ServerVerificationFailed()
	}
}

func (flow *serverConnectionFlow) verify() {
	if flow.verifying {
		return
	}
	origin, err := parseServerURL(flow.origin)
	if err != nil {
		flow.errorCode = "DESKTOP_SERVER_URL_INVALID"
		flow.profile = nil
		return
	}
	flow.origin = origin.String()
	flow.errorCode = ""
	flow.requiredVersion = ""
	flow.profile = nil
	flow.httpConfirmed = false
	flow.verifying = true
	flow.generation++
	generation := flow.generation
	go func() {
		currentVersion := ""
		if !mygo.IsDev() {
			currentVersion = desktopAppVersion()
		}
		profile, err := discoverServerProfile(context.Background(), origin, nil, currentVersion)
		flow.window.Update(func() {
			if generation != flow.generation {
				return
			}
			flow.verifying = false
			if err != nil {
				flow.errorCode = err.Error()
				flow.desktop.recordDiagnosticError(flow.errorCode)
				var updateRequired desktopVersionRequiredError
				if errors.As(err, &updateRequired) {
					flow.requiredVersion = updateRequired.Minimum
				}
				return
			}
			flow.profile = profile
		})
	}()
}

func (flow *serverConnectionFlow) prefill(origin string) {
	update := func() {
		flow.generation++
		flow.origin = origin
		flow.profile = nil
		flow.errorCode = ""
		flow.requiredVersion = ""
		flow.httpConfirmed = false
		flow.verifying = false
	}
	if flow.window == nil {
		update()
		return
	}
	flow.window.Update(update)
}

func (flow *serverConnectionFlow) confirm() {
	if flow.profile == nil {
		return
	}
	if strings.HasPrefix(flow.profile.Origin, "http://") && !flow.httpConfirmed {
		flow.httpConfirmed = true
		return
	}
	flow.desktop.mu.RLock()
	previous, fixed := flow.desktop.session, flow.desktop.fixedServer
	flow.desktop.mu.RUnlock()
	if previous != nil {
		if fixed {
			return
		}
		if err := previous.admitServerChange(true); err != nil {
			flow.errorCode = err.Error()
			flow.desktop.recordDiagnosticError(flow.errorCode)
			return
		}
	}
	if err := newServerProfileStore(flow.dataRoot).Save(*flow.profile); err != nil {
		if previous != nil {
			previous.retired.Store(false)
		}
		flow.errorCode = err.Error()
		flow.desktop.recordDiagnosticError(flow.errorCode)
		return
	}
	profile := *flow.profile
	if previous != nil {
		flow.desktop.deactivateServerForChange()
	}
	if err := flow.desktop.activateServerProfile(profile, false, flow.dataRoot); err != nil {
		flow.errorCode = err.Error()
		return
	}
	// MyGo quits when the last window closes, so keep this one until the workbench opens.
	flow.window.Destroy()
}

func connectDeepLink(raw string) (*url.URL, error) {
	if len(raw) > 4096 {
		return nil, errors.New("DESKTOP_DEEP_LINK_INVALID")
	}
	link, err := url.Parse(raw)
	if err != nil || link.Scheme != "linksense-desktop" || link.Host != "connect" ||
		link.User != nil || link.Path != "" || link.Fragment != "" {
		return nil, errors.New("DESKTOP_DEEP_LINK_INVALID")
	}
	query, err := url.ParseQuery(link.RawQuery)
	if err != nil || len(query) != 1 || len(query["origin"]) != 1 {
		return nil, errors.New("DESKTOP_DEEP_LINK_INVALID")
	}
	return parseServerURL(query.Get("origin"))
}

func (d *Desktop) handleConnectOrigin(origin string) {
	d.mu.RLock()
	fixed := d.fixedServer
	flow := d.connectionFlow
	server := d.server
	session := d.session
	dataRoot := d.dataRoot
	d.mu.RUnlock()
	if fixed {
		return
	}
	if flow != nil && flow.window != nil && !flow.window.IsDestroyed() {
		flow.prefill(origin)
		return
	}
	if server == nil || session == nil || dataRoot == "" {
		d.mu.Lock()
		d.pendingConnectOrigin = origin
		d.mu.Unlock()
		return
	}
	if session.admitServerChange(false) != nil {
		return
	}
	mygo.App.WhenReady(func() {
		d.mu.RLock()
		current := d.session == session && session.active()
		d.mu.RUnlock()
		if current {
			d.openServerConnectionWindow(dataRoot, origin, "", "")
		}
	})
}

func (d *Desktop) ChangeServer(ctx context.Context) error {
	if err := d.checkCaller(ctx); err != nil {
		return err
	}
	if err := d.ensureServerChangeAllowed(); err != nil {
		return err
	}
	mygo.RunOnMain(func() {
		d.mu.RLock()
		callerErr, dataRoot := d.checkCallerLocked(ctx), d.dataRoot
		d.mu.RUnlock()
		if callerErr == nil {
			d.openServerConnectionWindow(dataRoot, "", "", "")
		}
	})
	return nil
}

func (d *Desktop) ensureServerChangeAllowed() error {
	d.mu.RLock()
	fixed := d.fixedServer
	session := d.session
	dataRoot := d.dataRoot
	d.mu.RUnlock()
	if fixed {
		return errors.New("DESKTOP_SERVER_FIXED")
	}
	if session == nil || dataRoot == "" {
		return errors.New("DESKTOP_HOST_NOT_READY")
	}
	return session.admitServerChange(false)
}

func (d *Desktop) deactivateServerForChange() {
	d.mu.Lock()
	if d.session != nil {
		d.session.retired.Store(true)
	}
	attempt, updates := d.login, d.updates
	d.login = nil
	d.mu.Unlock()
	if attempt != nil {
		attempt.cancel()
	}
	d.account.clear()
	d.stopLocalCodex()
	if updates != nil {
		updates.shutdown()
	}
	d.mu.Lock()
	win := d.window
	d.window = nil
	d.server = nil
	d.serverProfile = ServerProfile{}
	d.desktopLoginPath = ""
	d.session = nil
	d.updates = nil
	d.fixedServer = false
	d.mu.Unlock()
	// The mutexes and power dispatcher can still be referenced by old IPC
	// calls or queued power work. Reset only the retired server's state.
	state := &d.localCodex
	state.mu.Lock()
	state.run = nil
	state.status = LocalCodexStatus{}
	state.lease = accountLease{}
	state.submitting = false
	state.updateLease = nil
	state.mu.Unlock()
	if win != nil && !win.IsDestroyed() {
		win.Destroy()
	}
}
