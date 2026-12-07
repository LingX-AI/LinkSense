package main

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/egoist/mygo"
)

func TestNotificationTextRejectsEmptyControlAndOversizedValues(t *testing.T) {
	for _, test := range []struct {
		value string
		ok    bool
	}{
		{"処理が中断されました", true},
		{"Processing interrupted", true},
		{"", false},
		{"line\nbreak", false},
		{"tab\tvalue", false},
		{strings.Repeat("a", notificationBodyMaxBytes+1), false},
		{string([]byte{0xff}), false},
	} {
		if got := validNotificationText(test.value); got != test.ok {
			t.Fatalf("validNotificationText(%q) = %t, want %t", test.value, got, test.ok)
		}
	}
}

func TestNotificationShowErrorsKeepDenialDistinct(t *testing.T) {
	for _, test := range []struct {
		name string
		err  error
		want error
	}{
		{"shown", nil, nil},
		{"denied", mygo.ErrNotificationsDenied, errNotificationsDenied},
		{"canceled", context.Canceled, errNotificationsCanceled},
		{"deadline", context.DeadlineExceeded, errNotificationsCanceled},
		{"unsupported", errors.ErrUnsupported, errNotificationsUnsupported},
		{"failed", errors.New("system failure"), errNotificationsFailed},
	} {
		got := notificationShowError(test.err)
		if !errors.Is(got, test.want) && !(got == nil && test.want == nil) {
			t.Fatalf("%s: notificationShowError = %v, want %v", test.name, got, test.want)
		}
	}
}

func TestNotificationSupportRejectsUntrustedCaller(t *testing.T) {
	if _, err := (&Desktop{}).NotificationsSupported(context.Background()); err == nil {
		t.Fatal("an unbound caller read notification support")
	}
}
