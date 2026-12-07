package main

import (
	"context"
	"testing"
)

func TestOnlyApplicationFrontendCanStayInTheMainWindow(t *testing.T) {
	for _, raw := range []string{
		"mygo://localhost/",
		"mygo://localhost/desktop/workbench/local",
		"http://mygo.localhost/",
	} {
		if !frontendNavigation(raw) {
			t.Fatalf("rejected frontend navigation: %s", raw)
		}
	}
	for _, raw := range []string{
		"https://example.com/", "file:///tmp/index.html", "data:text/html,example",
		"mygo://other/", "mygo://localhost:4000/", "http://localhost:18173/",
	} {
		if frontendNavigation(raw) {
			t.Fatalf("trusted an external frontend: %s", raw)
		}
	}
	desktop := &Desktop{}
	if _, err := desktop.Info(context.Background()); err == nil {
		t.Fatal("an unbound caller read native host information")
	}
	if err := desktop.OpenExternal(context.Background(), "https://example.com"); err == nil {
		t.Fatal("an unbound caller opened a system URL")
	}
	if err := desktop.SignIn(context.Background()); err == nil {
		t.Fatal("an unbound caller started native sign-in")
	}
	if err := desktop.CancelSignIn(context.Background()); err == nil {
		t.Fatal("an unbound caller cancelled native sign-in")
	}
	if err := desktop.ClearSession(context.Background()); err == nil ||
		err.Error() != "DESKTOP_CALLER_FORBIDDEN" {
		t.Fatal("an unbound caller entered sign-out")
	}
}

func TestSystemBrowserOnlyAcceptsWebURLs(t *testing.T) {
	for _, raw := range []string{
		"file:///tmp/file",
		"javascript:alert(1)",
		"https://user:password@example.com",
	} {
		if _, err := externalURL(raw); err == nil {
			t.Fatalf("accepted an unsafe external URL: %s", raw)
		}
	}
}
