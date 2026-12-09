package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"runtime"
	"strings"
	"time"

	"github.com/LingX-AI/linksense/apps/desktop/locales"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/fetch"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

func main() {
	mygo.App.SetName("LinkSense")
	desktop := &Desktop{desktopWorkbench: runtime.GOOS == "darwin" || runtime.GOOS == "windows"}
	desktop.performance.beginLaunch(time.Now())
	mygo.App.OnNotificationClick(desktop.handleNotificationClick)
	mygo.App.OnBeforeQuit(desktop.beforeQuit)
	mygo.App.OnQuitCanceled(desktop.updateQuitCanceled)
	mygo.App.OnQuit(desktop.shutdown)
	desktop.installLocalCodexPowerLifecycle()
	defer desktop.shutdown()
	mygo.Bind(desktop)
	mygo.Use(fetch.New(fetch.Options{
		Client: &http.Client{
			Transport: &configuredTransport{desktop: desktop},
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}))
	mygo.App.OnOpenURL(desktop.handleOpenURL)
	mygo.App.WhenReady(func() {
		if !mygo.App.RequestSingleInstanceLock() {
			mygo.App.Quit()
			return
		}
		mygo.App.OnSecondInstance(func(_ []string, _ string) {
			desktop.presentDesktopWindow()
		})
		root, err := mygo.App.Path(mygo.PathUserData)
		if err != nil {
			log.Fatal("DESKTOP_DATA_DIRECTORY_UNAVAILABLE")
		}
		desktop.mu.Lock()
		desktop.dataRoot = root
		desktop.mu.Unlock()
		currentVersion := ""
		if !mygo.IsDev() {
			currentVersion = desktopAppVersion()
		}
		selection, selectionErr := resolveStartupServer(
			context.Background(),
			root,
			mygo.IsDev(),
			emptyManagedServerProfileSource{},
			nil,
			currentVersion,
		)
		if selectionErr != nil && selection.Fixed {
			openBuildConfigurationError(selectionErr)
			return
		}
		if selectionErr != nil || selection.Profile == nil {
			initialError := ""
			requiredVersion := ""
			if selectionErr != nil {
				initialError = selectionErr.Error()
				var updateRequired desktopVersionRequiredError
				if errors.As(selectionErr, &updateRequired) {
					requiredVersion = updateRequired.Minimum
				}
			}
			desktop.openServerConnectionWindow(root, "", initialError, requiredVersion)
			return
		}
		if err := desktop.activateServerProfile(*selection.Profile, selection.Fixed, root); err != nil {
			if selection.Fixed {
				openBuildConfigurationError(err)
			} else {
				desktop.openServerConnectionWindow(root, selection.Profile.Origin, err.Error(), "")
			}
		}
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal("DESKTOP_START_FAILED")
	}
}

func openBuildConfigurationError(startupErr error) {
	catalog := locales.In(mygo.App.Locale())
	message := catalog.BuildConfigurationInvalid()
	var updateRequired desktopVersionRequiredError
	if errors.As(startupErr, &updateRequired) {
		message = catalog.ServerUpdateRequired(updateRequired.Minimum)
	} else if startupErr != nil && startupErr.Error() == "DESKTOP_SERVER_VERIFICATION_FAILED" {
		message = catalog.ServerVerificationFailed()
	}
	mygo.NewWindow(mygo.WindowOptions{
		Title: "LinkSense", Width: 500, Height: 310, MinWidth: 420, MinHeight: 300,
		Content: ui.View(func() {
			ui.Column().Style(s.Width(s.Fill), s.Height(s.Fill), s.Padding(28), s.Gap(16)).Children(func() {
				ui.Text(catalog.BuildConfigurationTitle()).Role(ui.RoleHeading).Level(1)
				ui.Text(message)
				ui.PrimaryButton(catalog.Quit()).OnClick(func() { mygo.App.Quit() })
			})
		}),
	})
}

// The renderer transport uses the selected origin's native API contract.
type configuredTransport struct {
	desktop *Desktop
}

func (t *configuredTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	t.desktop.mu.RLock()
	session, err := t.desktop.session, t.desktop.checkCallerLocked(request.Context())
	t.desktop.mu.RUnlock()
	if err != nil {
		return nil, err
	}
	if session == nil {
		return nil, errors.New("DESKTOP_HOST_NOT_READY")
	}
	return session.roundTripRenderer(request)
}

func (t *sessionTransport) roundTripRenderer(request *http.Request) (*http.Response, error) {
	if !allowsRendererAPIRequest(t.server, request) {
		return nil, errors.New("DESKTOP_REQUEST_FORBIDDEN")
	}
	out := request.Clone(request.Context())
	setDesktopProtocolHeaders(out.Header)
	response, err := t.RoundTrip(out)
	var upgrade desktopVersionRequiredError
	if !errors.Is(err, errServerProfileInvalid) && !errors.Is(err, errDesktopCredentialStoreUnavailable) &&
		!errors.As(err, &upgrade) {
		return response, err
	}
	body, _ := json.Marshal(struct {
		Success bool   `json:"success"`
		Code    string `json:"error_code"`
	}{Code: err.Error()})
	return &http.Response{
		StatusCode: http.StatusConflict,
		Header: http.Header{
			"Content-Type":        {"application/json"},
			desktopProtocolHeader: {desktopProtocolVersion},
		},
		Body:          io.NopCloser(strings.NewReader(string(body))),
		ContentLength: int64(len(body)),
	}, nil
}
