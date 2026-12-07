package main

import (
	"context"
	"errors"
	"log"
	"runtime"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/egoist/mygo"
)

const (
	localCompletionNotificationIDPrefix = "linksense:local-completion:"
	localApprovalNotificationIDPrefix   = "linksense:local-approval:"
	notificationBodyMaxBytes            = 512
	notificationShowTimeout             = 90 * time.Second
)

var (
	errNotificationInvalid      = errors.New("DESKTOP_NOTIFICATION_INVALID")
	errNotificationsUnsupported = errors.New("DESKTOP_NOTIFICATIONS_UNSUPPORTED")
	errNotificationsDenied      = errors.New("DESKTOP_NOTIFICATIONS_DENIED")
	errNotificationsCanceled    = errors.New("DESKTOP_NOTIFICATIONS_CANCELED")
	errNotificationsFailed      = errors.New("DESKTOP_NOTIFICATIONS_FAILED")
	desktopNativeNotifications  = func() bool {
		return (runtime.GOOS == "darwin" || runtime.GOOS == "windows") &&
			mygo.NotificationsSupported()
	}
	showSystemNotification = func(ctx context.Context, options mygo.NotificationOptions) error {
		return mygo.NewNotification(options).ShowContext(ctx)
	}
	closeSystemNotification = func(id string) {
		mygo.NewNotification(mygo.NotificationOptions{ID: id}).Close()
	}
)

func (d *Desktop) NotificationsSupported(ctx context.Context) (bool, error) {
	if err := d.checkCaller(ctx); err != nil {
		return false, err
	}
	return desktopNativeNotifications(), nil
}

func (d *Desktop) showNotification(ctx context.Context, options mygo.NotificationOptions) error {
	if !desktopNativeNotifications() {
		return errNotificationsUnsupported
	}
	if !validNotificationText(options.Body) {
		return errNotificationInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, notificationShowTimeout)
	defer cancel()
	options.Title = mygo.App.Name()
	return notificationShowError(showSystemNotification(ctx, options))
}

func notificationShowError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, mygo.ErrNotificationsDenied):
		return errNotificationsDenied
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return errNotificationsCanceled
	case errors.Is(err, errors.ErrUnsupported):
		return errNotificationsUnsupported
	default:
		return errNotificationsFailed
	}
}

func validNotificationText(value string) bool {
	if value == "" || len(value) > notificationBodyMaxBytes || !utf8.ValidString(value) {
		return false
	}
	for _, char := range value {
		if unicode.IsControl(char) {
			return false
		}
	}
	return true
}

func (d *Desktop) handleNotificationClick(id string) {
	if id == updateNotificationID {
		d.handleUpdateNotificationClick()
		return
	}
	if strings.HasPrefix(id, localApprovalNotificationIDPrefix) ||
		strings.HasPrefix(id, localCompletionNotificationIDPrefix) {
		d.handleLocalCodexNotificationClick(id)
	}
}

func (d *Desktop) handleUpdateNotificationClick() {
	mygo.App.WhenReady(func() {
		if d.server == nil {
			return
		}
		win := d.presentMainWindow()
		if win == nil {
			return
		}
		if err := desktopNavigate.Emit(win, desktopUpdateSettingsPath); err != nil {
			log.Print("DESKTOP_NOTIFICATION_NAVIGATION_UNAVAILABLE")
			return
		}
		closeNotification(updateNotificationID)
	})
}

func closeNotification(id string) {
	if desktopNativeNotifications() {
		closeSystemNotification(id)
	}
}
