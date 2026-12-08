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
	addressInput    ui.Ref
	selectAddress   bool
	switching       bool
	verifying       bool
	saving          bool
	httpConfirmed   bool
	generation      uint64
	cancelVerify    context.CancelFunc
}

func (d *Desktop) presentDesktopWindow() {
	d.mu.RLock()
	flow := d.connectionFlow
	d.mu.RUnlock()
	if flow != nil && flow.window != nil && !flow.window.IsDestroyed() {
		flow.present()
		return
	}
	d.presentMainWindow()
}

func (flow *serverConnectionFlow) present() {
	if flow.window.IsMinimized() {
		flow.window.Restore()
	}
	flow.window.Show()
	flow.window.Focus()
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
		}
		flow.present()
		return
	}
	if initialOrigin == "" {
		initialOrigin = d.pendingConnectOrigin
	}
	if initialOrigin == "" {
		initialOrigin = d.serverProfile.Origin
	}
	switching := d.session != nil
	d.pendingConnectOrigin = ""
	flow := &serverConnectionFlow{
		desktop: d, dataRoot: dataRoot, origin: initialOrigin, errorCode: initialError,
		requiredVersion: requiredVersion, switching: switching, selectAddress: switching,
	}
	d.connectionFlow = flow
	d.mu.Unlock()
	win := mygo.NewWindow(mygo.WindowOptions{
		Title: "LinkSense", Width: 560, Height: 430, MinWidth: 480, MinHeight: 390,
		Content: ui.View(flow.view),
	})
	flow.window = win
	win.OnClose(func(event *mygo.CloseEvent) {
		if flow.saving && !d.quitting.Load() {
			event.PreventDefault()
		}
	})
	win.OnClosed(func() {
		flow.stopVerification()
		d.mu.Lock()
		current := d.connectionFlow == flow
		if current {
			d.connectionFlow = nil
		}
		d.mu.Unlock()
		if current && switching {
			d.presentMainWindow()
		}
	})
}

func (flow *serverConnectionFlow) view(c *ui.Context) {
	tx := locales.In(desktopCurrentLocale())
	ui.Column(c).Fill().Children(func() {
		ui.Scroll(c).Grow(1).Basis(0).Padding(24, 28, 12).Gap(12).Children(func() {
			flow.connectionDetails(c, tx)
		})
		ui.Row(c).Padding(12, 28, 24).Gap(8).Wrap().Justify(ui.End).Children(func() {
			if flow.switching {
				ui.Button(c, tx.ServerCancel()).Disabled(flow.saving).OnClick(func() { flow.window.Close() })
			} else if flow.profile == nil {
				ui.Button(c, tx.Quit()).OnClick(func() { mygo.App.Quit() })
			}
			if flow.profile != nil {
				flow.confirmationActions(c, tx)
			} else {
				ui.PrimaryButton(c, tx.ServerConnect()).
					Disabled(flow.verifying || strings.TrimSpace(flow.origin) == "").
					OnClick(flow.verify)
			}
		})
	})
	if flow.switching && !flow.saving {
		c.OnWindowShortcut(0, ui.KeyEscape, func() { flow.window.Close() })
	}
}

func (flow *serverConnectionFlow) connectionDetails(c *ui.Context, tx locales.Messages) {
	theme := c.Theme()
	if flow.profile != nil {
		ui.Text(c, tx.ServerConfirmTitle()).FontSize(20).Role(ui.RoleHeading).Level(1)
		ui.Text(c, tx.ServerConfirmDescription()).TextColor(theme.TextMuted)
		ui.Column(c).Padding(12).Gap(5).Radius(10).Background(theme.Surface).Children(func() {
			ui.Text(c, tx.ServerInstanceName()).TextColor(theme.TextMuted)
			ui.Text(c, flow.profile.DisplayName).Selectable()
			ui.Text(c, tx.ServerAddress()).TextColor(theme.TextMuted)
			ui.Text(c, flow.profile.Origin).Selectable()
		})
		if strings.HasPrefix(flow.profile.Origin, "http://") {
			ui.Text(c, tx.ServerHTTPWarning()).TextColor(theme.Warning).Role(ui.RoleStatus)
		}
		if flow.switching {
			ui.Text(c, tx.ServerChangeDescription()).TextColor(theme.TextMuted)
		}
	} else {
		title := tx.ServerConnectionTitle()
		if flow.switching {
			title = tx.ServerChangeTitle()
		}
		ui.Text(c, title).FontSize(20).Role(ui.RoleHeading).Level(1)
		ui.Text(c, tx.ServerConnectionDescription()).TextColor(theme.TextMuted)
		field := ui.Field(c, tx.ServerOriginLabel(), func() {
			ui.TextInput(c, &flow.origin).
				Ref(&flow.addressInput).
				Placeholder(tx.ServerOriginPlaceholder()).
				Keyboard(ui.KeyboardURL).
				ReadOnly(flow.verifying).
				AutoFocus().
				OnChange(func() {
					flow.errorCode = ""
					flow.requiredVersion = ""
				}).
				OnSubmit(flow.verify)
			if flow.selectAddress {
				flow.addressInput.SelectAll(c)
				flow.selectAddress = false
			}
		})
		if flow.errorCode == "DESKTOP_SERVER_URL_INVALID" {
			field.Error(flow.errorMessage(tx))
		}
		if server, err := parseServerURL(flow.origin); err == nil && server.Scheme == "http" {
			ui.Text(c, tx.ServerHTTPWarning()).TextColor(theme.Warning).Role(ui.RoleStatus)
		}
	}
	if flow.errorCode != "" && flow.errorCode != "DESKTOP_SERVER_URL_INVALID" {
		ui.Text(c, flow.errorMessage(tx)).TextColor(theme.Danger).Role(ui.RoleAlert)
	}
	if flow.verifying || flow.saving {
		label := tx.ServerConnecting()
		if flow.saving {
			label = tx.ServerSaving()
		}
		ui.Row(c).Gap(8).AlignItems(ui.Center).Role(ui.RoleStatus).Children(func() {
			ui.Spinner(c)
			ui.Text(c, label).TextColor(theme.TextMuted)
		})
	}
}

func (flow *serverConnectionFlow) confirmationActions(c *ui.Context, tx locales.Messages) {
	ui.Button(c.Key("edit-server-address"), tx.ServerBack()).Disabled(flow.saving).AutoFocus().
		OnClick(func() {
			flow.profile = nil
			flow.errorCode = ""
			flow.requiredVersion = ""
			flow.httpConfirmed = false
			flow.selectAddress = true
		})
	label := tx.ServerConfirm()
	if strings.HasPrefix(flow.profile.Origin, "http://") && !flow.httpConfirmed {
		label = tx.ServerConfirmHTTP()
	}
	ui.PrimaryButton(c, label).Disabled(flow.saving).OnClick(flow.confirm)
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
	case "DESKTOP_CREDENTIAL_STORE_UNAVAILABLE":
		return tx.ServerSignOutFailed()
	case "DESKTOP_UPDATE_REQUIRED":
		return tx.ServerUpdateRequired(flow.requiredVersion)
	default:
		return tx.ServerVerificationFailed()
	}
}

func (flow *serverConnectionFlow) verify() {
	if flow.verifying || strings.TrimSpace(flow.origin) == "" {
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
	ctx, cancel := context.WithCancel(context.Background())
	flow.cancelVerify = cancel
	generation := flow.generation
	go func() {
		defer cancel()
		currentVersion := ""
		if !mygo.IsDev() {
			currentVersion = desktopAppVersion()
		}
		profile, err := discoverServerProfile(ctx, origin, nil, currentVersion)
		flow.window.Update(func() {
			if generation != flow.generation {
				return
			}
			flow.verifying = false
			flow.cancelVerify = nil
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

func (flow *serverConnectionFlow) stopVerification() {
	flow.generation++
	if flow.cancelVerify != nil {
		flow.cancelVerify()
		flow.cancelVerify = nil
	}
	flow.verifying = false
}

func (flow *serverConnectionFlow) prefill(origin string) {
	update := func() {
		if flow.saving {
			return
		}
		flow.stopVerification()
		flow.origin = origin
		flow.profile = nil
		flow.errorCode = ""
		flow.requiredVersion = ""
		flow.httpConfirmed = false
		flow.selectAddress = true
	}
	if flow.window == nil {
		update()
		return
	}
	flow.window.Update(update)
}

func (flow *serverConnectionFlow) confirm() {
	if flow.profile == nil || flow.saving {
		return
	}
	if strings.HasPrefix(flow.profile.Origin, "http://") && !flow.httpConfirmed {
		flow.httpConfirmed = true
		return
	}
	previous, err := flow.desktop.beginServerChange()
	if err != nil {
		flow.errorCode = err.Error()
		flow.desktop.recordDiagnosticError(flow.errorCode)
		return
	}
	flow.saving = true
	flow.errorCode = ""
	profile := *flow.profile
	go func() {
		err := saveServerChange(flow.dataRoot, profile, previous)
		if err == nil && previous != nil {
			flow.desktop.deactivateServerForChange()
		}
		flow.window.Update(func() {
			flow.saving = false
			if flow.window.IsDestroyed() || flow.desktop.quitting.Load() {
				return
			}
			if err != nil {
				flow.errorCode = err.Error()
				flow.desktop.recordDiagnosticError(flow.errorCode)
				if previous != nil {
					if win := flow.desktop.mainWindow(); win != nil && !win.IsDestroyed() {
						win.Page().Reload()
					}
				}
				return
			}
			if err := flow.desktop.activateServerProfile(profile, false, flow.dataRoot); err != nil {
				flow.errorCode = err.Error()
				return
			}
			// Keep the connection window until the new workbench exists.
			flow.window.Destroy()
		})
	}()
}

func (d *Desktop) beginServerChange() (*sessionTransport, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.fixedServer {
		return nil, errors.New("DESKTOP_SERVER_FIXED")
	}
	previous := d.session
	if previous != nil {
		if !previous.active() {
			return nil, errors.New("DESKTOP_HOST_NOT_READY")
		}
		if previous.signOutPending.Load() {
			return nil, errors.New("DESKTOP_SIGN_OUT_REQUIRED")
		}
		previous.markSignOut()
		if d.login != nil {
			d.login.cancel()
		}
	}
	return previous, nil
}

func saveServerChange(dataRoot string, profile ServerProfile, previous *sessionTransport) (err error) {
	store := newServerProfileStore(dataRoot)
	if previous == nil {
		return store.Save(profile)
	}
	previousProfile, err := store.Load()
	if err != nil {
		previous.signOutPending.Store(false)
		return err
	}
	defer func() {
		if err != nil {
			previous.signOutPending.Store(false)
		}
	}()
	if err = store.Save(profile); err != nil {
		return err
	}
	if err = previous.clearRefreshSessionForServerChange(); err != nil {
		if restoreErr := store.Save(*previousProfile); restoreErr != nil {
			return restoreErr
		}
		return err
	}
	return nil
}

func (t *sessionTransport) clearRefreshSessionForServerChange() error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if !t.active() {
		return errors.New("DESKTOP_HOST_NOT_READY")
	}
	// Keep the account and active task available unless the system store
	// confirms that the old refresh credential is gone.
	if err := t.store.Delete(t.secretKey()); err != nil {
		return errors.New("DESKTOP_CREDENTIAL_STORE_UNAVAILABLE")
	}
	t.signedOut = true
	t.clearAccount()
	return nil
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
	mygo.App.WhenReady(func() {
		d.mu.RLock()
		fixed, session, flow, dataRoot := d.fixedServer, d.session, d.connectionFlow, d.dataRoot
		d.mu.RUnlock()
		if fixed || d.quitting.Load() || (flow != nil && flow.saving) {
			return
		}
		if session != nil && !session.canPrefillServerChange() {
			return
		}
		if session == nil && flow == nil {
			d.mu.Lock()
			d.pendingConnectOrigin = origin
			d.mu.Unlock()
			return
		}
		d.openServerConnectionWindow(dataRoot, origin, "", "")
	})
}

func (d *Desktop) ChangeServer(ctx context.Context) error {
	err := errors.New("DESKTOP_HOST_NOT_READY")
	mygo.RunOnMain(func() {
		err = d.checkCaller(ctx)
		if err == nil {
			err = d.showServerChangeWindow()
		}
	})
	return err
}

func (d *Desktop) showServerChangeWindow() error {
	d.mu.RLock()
	fixed := d.fixedServer
	session := d.session
	flow := d.connectionFlow
	dataRoot := d.dataRoot
	d.mu.RUnlock()
	if fixed {
		return errors.New("DESKTOP_SERVER_FIXED")
	}
	if dataRoot == "" || d.quitting.Load() || (session == nil && flow == nil) {
		return errors.New("DESKTOP_HOST_NOT_READY")
	}
	d.openServerConnectionWindow(dataRoot, "", "", "")
	return nil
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
