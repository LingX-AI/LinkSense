package main

import (
	"context"
	"errors"
	"math"
	"net/http"
	"net/url"
	"runtime"
	"strings"

	"github.com/LingX-AI/linksense/apps/desktop/locales"
	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type serverConnectionFlow struct {
	desktop      *Desktop
	dataRoot     string
	window       *mygo.Window
	origin       *ui.Signal[string]
	status       *ui.Signal[serverConnectionStatus]
	switching    bool
	fixedSession *sessionTransport
	generation   uint64
	cancelVerify context.CancelFunc
}

type serverConnectionStatus struct {
	profile         *ServerProfile
	errorCode       string
	requiredVersion string
	addressRevision uint64
	verifying       bool
	saving          bool
	httpConfirmed   bool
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
	d.configure(*validated, newDesktopCredentialStore(dataRoot), dataRoot)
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
	var fixedSession *sessionTransport
	if d.fixedServer && d.session != nil {
		fixedSession = d.session
		initialOrigin = fixedSession.server.String()
	}
	switching := d.session != nil
	d.pendingConnectOrigin = ""
	flow := &serverConnectionFlow{
		desktop: d, dataRoot: dataRoot, origin: ui.NewSignal(initialOrigin), switching: switching, fixedSession: fixedSession,
		status: ui.NewSignal(serverConnectionStatus{errorCode: initialError, requiredVersion: requiredVersion}),
	}
	d.connectionFlow = flow
	d.mu.Unlock()
	win := mygo.NewWindow(mygo.WindowOptions{
		Title: "LinkSense", Width: 560, Height: 430, MinWidth: 480, MinHeight: 390,
		Content: ui.View(flow.view),
	})
	flow.window = win
	win.OnClose(func(event *mygo.CloseEvent) {
		if flow.status.Peek().saving && !d.quitting.Load() {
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

func (flow *serverConnectionFlow) view() {
	tx := locales.In(desktopCurrentLocale())
	profile := func() *ServerProfile { return flow.status.Get().profile }
	saving := func() bool { return flow.status.Get().saving }
	ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill)).Children(func() {
		ui.ScrollView().Style(s.Grow(1), s.Basis(0), s.Padding(24, 28, 12), s.Gap(12)).Children(func() {
			ui.DynamicOn(profile, func(verified *ServerProfile) {
				if verified == nil {
					flow.addressForm(tx)
				} else {
					flow.confirmationDetails(tx, verified)
				}
			})
			flow.connectionFeedback(tx)
		})
		ui.Row().Style(s.Padding(12, 28, 24), s.Gap(8), s.Wrap(true), s.Justify(s.End)).Children(func() {
			if flow.switching {
				ui.Button(tx.ServerCancel()).Disabled(saving).OnClick(func() { flow.window.Close() })
			}
			ui.DynamicOn(profile, func(verified *ServerProfile) {
				if verified != nil {
					flow.confirmationActions(tx, verified)
					return
				}
				if !flow.switching {
					ui.Button(tx.Quit()).OnClick(func() { mygo.App.Quit() })
				}
				ui.PrimaryButton(tx.ServerConnect()).
					Disabled(func() bool { return flow.status.Get().verifying || strings.TrimSpace(flow.origin.Get()) == "" }).
					OnClick(flow.verify)
			})
		})
	})
	if flow.switching {
		ui.Shortcut(0, ui.KeyEscape, func() {
			if !flow.status.Peek().saving {
				flow.window.Close()
			}
		})
	}
}

func (flow *serverConnectionFlow) addressForm(tx locales.Messages) {
	if flow.fixedSession != nil {
		ui.Text(tx.ServerConfirmTitle()).Style(s.FontSize(20)).Role(ui.RoleHeading).Level(1)
		ui.Text(tx.ServerAddress()).Style(s.TextColor(s.Palette.TextMuted))
		ui.Text(flow.fixedSession.server.String()).Selectable()
		if flow.fixedSession.server.Scheme == "http" {
			ui.Text(tx.ServerHTTPWarning()).Style(s.TextColor(s.Palette.Warning)).Role(ui.RoleStatus)
		}
		return
	}
	title := tx.ServerConnectionTitle()
	if flow.switching {
		title = tx.ServerChangeTitle()
	}
	ui.Text(title).Style(s.FontSize(20)).Role(ui.RoleHeading).Level(1)
	ui.Text(tx.ServerConnectionDescription()).Style(s.TextColor(s.Palette.TextMuted))
	ui.DynamicOn(func() uint64 { return flow.status.Get().addressRevision }, func(uint64) {
		ui.Field(tx.ServerOriginLabel(), func() {
			ui.TextInput(flow.origin).
				Placeholder(tx.ServerOriginPlaceholder()).
				Keyboard(ui.KeyboardURL).
				ReadOnly(func() bool { return flow.status.Get().verifying }).
				OnChange(func() {
					flow.status.Update(func(state serverConnectionStatus) serverConnectionStatus {
						state.errorCode, state.requiredVersion = "", ""
						return state
					})
				}).
				OnSubmit(flow.verify).
				SetTextSelection(0, math.MaxInt).
				AutoFocus()
		}).Error(func() string {
			state := flow.status.Get()
			if state.errorCode == "DESKTOP_SERVER_URL_INVALID" {
				return state.errorMessage(tx)
			}
			return ""
		})
	})
	ui.Show(func() bool {
		server, err := parseServerURL(flow.origin.Get())
		return err == nil && server.Scheme == "http"
	}, func() {
		ui.Text(tx.ServerHTTPWarning()).Style(s.TextColor(s.Palette.Warning)).Role(ui.RoleStatus)
	})
}

func (flow *serverConnectionFlow) confirmationDetails(tx locales.Messages, profile *ServerProfile) {
	ui.Text(tx.ServerConfirmTitle()).Style(s.FontSize(20)).Role(ui.RoleHeading).Level(1)
	ui.Text(tx.ServerConfirmDescription()).Style(s.TextColor(s.Palette.TextMuted))
	ui.Column().Style(s.Padding(12), s.Gap(5), s.Radius(10), s.Background(s.Palette.Surface)).Children(func() {
		ui.Text(tx.ServerInstanceName()).Style(s.TextColor(s.Palette.TextMuted))
		ui.Text(profile.DisplayName).Selectable()
		ui.Text(tx.ServerAddress()).Style(s.TextColor(s.Palette.TextMuted))
		ui.Text(profile.Origin).Selectable()
	})
	if strings.HasPrefix(profile.Origin, "http://") {
		ui.Text(tx.ServerHTTPWarning()).Style(s.TextColor(s.Palette.Warning)).Role(ui.RoleStatus)
	}
	if flow.switching {
		ui.Text(tx.ServerChangeDescription()).Style(s.TextColor(s.Palette.TextMuted))
	}
}

func (flow *serverConnectionFlow) connectionFeedback(tx locales.Messages) {
	ui.Show(func() bool {
		code := flow.status.Get().errorCode
		return code != "" && code != "DESKTOP_SERVER_URL_INVALID"
	}, func() {
		ui.Text(func() string { return flow.status.Get().errorMessage(tx) }).
			Style(s.TextColor(s.Palette.Danger)).Role(ui.RoleAlert)
	})
	ui.Show(func() bool {
		state := flow.status.Get()
		return state.verifying || state.saving
	}, func() {
		ui.Row().Style(s.Gap(8), s.Align(s.Center)).Role(ui.RoleStatus).Children(func() {
			ui.Spinner()
			ui.Text(func() string {
				if flow.status.Get().saving {
					return tx.ServerSaving()
				}
				return tx.ServerConnecting()
			}).Style(s.TextColor(s.Palette.TextMuted))
		})
	})
}

func (flow *serverConnectionFlow) confirmationActions(tx locales.Messages, profile *ServerProfile) {
	saving := func() bool { return flow.status.Get().saving }
	ui.Button(tx.ServerBack()).Disabled(saving).AutoFocus().
		OnClick(func() {
			flow.status.Set(serverConnectionStatus{})
		})
	ui.PrimaryButton(func() string {
		if strings.HasPrefix(profile.Origin, "http://") && !flow.status.Get().httpConfirmed {
			return tx.ServerConfirmHTTP()
		}
		return tx.ServerConfirm()
	}).Disabled(saving).OnClick(flow.confirm)
}

func (state serverConnectionStatus) errorMessage(tx locales.Messages) string {
	switch state.errorCode {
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
		return tx.ServerUpdateRequired(state.requiredVersion)
	case "DESKTOP_ARTIFACT_SAVE_IN_PROGRESS":
		return tx.ArtifactSaveInProgress()
	case "DESKTOP_ARTIFACT_EDITOR_OPEN":
		return tx.ArtifactServerSwitchBlocked()
	default:
		return tx.ServerVerificationFailed()
	}
}

func (flow *serverConnectionFlow) verify() {
	state := flow.status.Peek()
	raw := flow.origin.Peek()
	if state.verifying || strings.TrimSpace(raw) == "" {
		return
	}
	var origin *url.URL
	var client *http.Client
	if flow.fixedSession != nil {
		origin = flow.fixedSession.server
		client = &http.Client{Transport: flow.fixedSession.base}
	} else {
		var err error
		origin, err = parseServerURL(raw)
		if err != nil {
			flow.status.Set(serverConnectionStatus{
				addressRevision: state.addressRevision,
				errorCode:       "DESKTOP_SERVER_URL_INVALID",
			})
			return
		}
	}
	flow.origin.Set(origin.String())
	flow.status.Set(serverConnectionStatus{addressRevision: state.addressRevision, verifying: true})
	ctx, cancel := context.WithCancel(context.Background())
	flow.cancelVerify = cancel
	generation := flow.generation
	go func() {
		defer cancel()
		currentVersion := ""
		if !mygo.IsDev() {
			currentVersion = desktopAppVersion()
		}
		profile, err := discoverServerProfile(ctx, origin, client, currentVersion)
		flow.window.Update(func() {
			if generation != flow.generation {
				return
			}
			state := flow.status.Peek()
			state.verifying = false
			flow.cancelVerify = nil
			if err != nil {
				state.errorCode = err.Error()
				flow.desktop.recordDiagnosticError(state.errorCode)
				var updateRequired desktopVersionRequiredError
				if errors.As(err, &updateRequired) {
					state.requiredVersion = updateRequired.Minimum
				}
			} else if flow.fixedSession != nil && profile.InstanceID == flow.fixedSession.instanceID {
				// The existing instance came back while the recovery window was open.
				err := flow.desktop.reloadMainWindow(context.Background(), false)
				if err == nil {
					flow.window.Close()
				} else if !errors.Is(err, errArtifactEditorCanceled) {
					state.errorCode = err.Error()
				}
			} else {
				state.profile = profile
			}
			flow.status.Set(state)
		})
	}()
}

func (flow *serverConnectionFlow) stopVerification() {
	flow.generation++
	if flow.cancelVerify != nil {
		flow.cancelVerify()
		flow.cancelVerify = nil
	}
}

func (flow *serverConnectionFlow) prefill(origin string) {
	if flow.fixedSession != nil {
		return
	}
	update := func() {
		state := flow.status.Peek()
		if state.saving {
			return
		}
		flow.stopVerification()
		flow.origin.Set(origin)
		// Remount the address field for explicit prefills so it selects the new text.
		flow.status.Set(serverConnectionStatus{addressRevision: state.addressRevision + 1})
	}
	if flow.window == nil {
		update()
		return
	}
	flow.window.Update(update)
}

func (flow *serverConnectionFlow) confirm() {
	state := flow.status.Peek()
	if state.profile == nil || state.saving {
		return
	}
	if strings.HasPrefix(state.profile.Origin, "http://") && !state.httpConfirmed {
		state.httpConfirmed = true
		flow.status.Set(state)
		return
	}
	// Keep this address pinned through the profile write.
	state.saving = true
	flow.status.Set(state)
	previous, err := flow.desktop.beginServerChange(*state.profile)
	if err != nil {
		state.saving = false
		state.errorCode = err.Error()
		flow.desktop.recordDiagnosticError(state.errorCode)
		flow.status.Set(state)
		return
	}
	state.errorCode = ""
	flow.status.Set(state)
	profile := *state.profile
	go func() {
		err := saveServerChange(flow.dataRoot, profile, previous)
		if err == nil && previous != nil {
			flow.desktop.deactivateServerForChange()
		}
		flow.window.Update(func() {
			if flow.window.IsDestroyed() || flow.desktop.quitting.Load() {
				return
			}
			state := flow.status.Peek()
			state.saving = false
			if err != nil {
				state.errorCode = err.Error()
				flow.status.Set(state)
				flow.desktop.recordDiagnosticError(state.errorCode)
				editor, _ := flow.desktop.artifactEditorState()
				if previous != nil && editor == artifactEditorClean && !errors.Is(err, errDesktopCredentialStoreUnavailable) {
					_ = flow.desktop.reloadMainWindow(context.Background(), false)
				}
				return
			}
			if err := flow.desktop.activateServerProfile(profile, flow.fixedSession != nil, flow.dataRoot); err != nil {
				state.errorCode = err.Error()
				flow.status.Set(state)
				return
			}
			// Keep the connection window until the new workbench exists.
			flow.window.Destroy()
		})
	}()
}

func (d *Desktop) beginServerChange(profile ServerProfile) (*sessionTransport, error) {
	// An edit admission and the server-switch reservation exclude one another
	// while the credential store and profile write run on a worker.
	state := &d.localCodex
	state.mu.Lock()
	defer state.mu.Unlock()
	if state.artifactSaving || state.artifactEditorState == artifactEditorSaving {
		return nil, errArtifactEditorSaving
	}
	if state.artifactEditorState != artifactEditorClean {
		return nil, errArtifactEditorOpen
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	previous := d.session
	if d.quitting.Load() {
		return nil, errors.New("DESKTOP_HOST_NOT_READY")
	}
	if d.fixedServer && (previous == nil || !previous.profileInvalid.Load() ||
		profile.Origin != previous.server.String() || profile.InstanceID == previous.instanceID) {
		return nil, errors.New("DESKTOP_SERVER_FIXED")
	}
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
	defer func() {
		if err != nil {
			previous.signOutPending.Store(false)
		}
	}()
	// A restart must never select the new server with the previous login intact.
	return store.saveBeforePublishing(profile, previous.clearRefreshSessionForServerChange)
}

func (t *sessionTransport) clearRefreshSessionForServerChange() error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if !t.active() {
		return errors.New("DESKTOP_HOST_NOT_READY")
	}
	// Keep the account and active task available unless the credential store
	// confirms that the old refresh credential is gone.
	if err := t.store.Delete(t.secretKey()); err != nil {
		return errDesktopCredentialStoreUnavailable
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
		if fixed || d.quitting.Load() || (flow != nil && flow.status.Peek().saving) {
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
	if fixed && (session == nil || !session.profileInvalid.Load()) {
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
	d.mu.Unlock()
	// The mutexes and power dispatcher can still be referenced by old IPC
	// calls or queued power work. Reset only the retired server's state.
	state := &d.localCodex
	state.mu.Lock()
	state.run = nil
	state.status = LocalCodexStatus{}
	state.lease = accountLease{}
	state.submitting = false
	state.artifactSaving = false
	state.setArtifactEditorStateLocked(artifactEditorClean, accountLease{})
	state.updateLease = nil
	state.mu.Unlock()
	if win != nil && !win.IsDestroyed() {
		win.Destroy()
	}
}
