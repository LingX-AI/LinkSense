package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestServerSwitchFencesInFlightBrowserLoginCleanup(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != desktopLoginExchangePath || r.Method != http.MethodPost {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set(desktopProtocolHeader, desktopProtocolVersion)
		http.SetCookie(w, &http.Cookie{
			Name: refreshCookieName, Value: strings.Repeat("r", 48),
			HttpOnly: true, Path: "/api/v1/auth", MaxAge: 3600,
		})
		w.WriteHeader(http.StatusNoContent)
	}))
	defer upstream.Close()
	root := t.TempDir()
	store := &blockingCredentialStore{
		memoryCredentialStore: &memoryCredentialStore{},
		started:               make(chan struct{}),
		release:               make(chan struct{}),
	}
	d := &Desktop{}
	oldProfile := testServerProfile(upstream.URL)
	profiles := newServerProfileStore(root)
	if err := profiles.Save(oldProfile); err != nil {
		t.Fatal(err)
	}
	d.configure(oldProfile, store, root)
	oldSession := d.session
	if err := oldSession.clearSession(); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	callback := make(chan string, 1)
	state := strings.Repeat("s", 43)
	d.login = &browserLoginAttempt{state: state, code: callback, cancel: cancel}
	browser := make(chan struct{})
	continueBrowser := make(chan struct{})
	result := make(chan error, 1)
	var allowBrowser, allowStore sync.Once
	defer allowBrowser.Do(func() { close(continueBrowser) })
	defer allowStore.Do(func() { close(store.release) })
	go func() {
		result <- browserSignIn(ctx, oldSession.server, defaultDesktopLoginPath, oldSession, func(string) error {
			close(browser)
			<-continueBrowser
			return nil
		}, state, callback)
	}()
	select {
	case <-browser:
	case <-time.After(time.Second):
		t.Fatal("the login fixture did not start")
	}
	// The desktop callback arrived before the native confirmation, but its
	// already-dispatched worker has not sent the code exchange yet.
	d.acceptLoginCallback(desktopLoginRedirectURI + "?state=" + state + "&code=" + strings.Repeat("c", 43))
	if err := d.ensureServerChangeAllowed(); err != nil {
		t.Fatalf("the signed-out server did not admit the pending confirmation: %v", err)
	}
	store.arm()
	allowBrowser.Do(func() { close(continueBrowser) })
	select {
	case <-store.started:
	case <-time.After(3 * time.Second):
		t.Fatal("the prior instance did not reach credential persistence")
	}
	newProfile := testServerProfile("https://new.example.test")
	flow := &serverConnectionFlow{desktop: d, dataRoot: root, profile: &newProfile}
	flow.confirm()
	if flow.errorCode != "DESKTOP_SIGN_OUT_REQUIRED" {
		t.Fatalf("confirmation during credential persistence returned %q", flow.errorCode)
	}
	if saved, err := profiles.Load(); err != nil || *saved != oldProfile {
		t.Fatalf("the rejected confirmation changed the original profile: %+v, %v", saved, err)
	}
	// The retirement fence also applies to teardown if a worker already
	// entered the old instance's secure store.
	d.deactivateServerForChange()
	d.configure(newProfile, &memoryCredentialStore{}, root)
	d.account.set(accountFixture, time.Now().Add(time.Hour))
	newLease, ok := d.account.lease()
	if !ok {
		t.Fatal("the new instance did not establish its account")
	}
	allowStore.Do(func() { close(store.release) })
	select {
	case err := <-result:
		if err == nil {
			t.Fatal("the prior instance reported a successful switch-canceled login")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("the switch-canceled login did not finish")
	}
	if storeHasSession(store.memoryCredentialStore) {
		t.Fatal("the old instance kept the canceled login credential")
	}
	if !d.account.matches(newLease) {
		t.Fatal("cleanup for the canceled login cleared the new instance account")
	}
}

func TestServerSwitchRequiresCompletedSignOut(t *testing.T) {
	root := t.TempDir()
	oldProfile := testServerProfile("https://old.example.test")
	profiles := newServerProfileStore(root)
	if err := profiles.Save(oldProfile); err != nil {
		t.Fatal(err)
	}
	d := &Desktop{}
	d.configure(oldProfile, &memoryCredentialStore{}, root)
	session := d.session
	session.requestSignOut()

	newProfile := testServerProfile("https://new.example.test")
	flow := &serverConnectionFlow{desktop: d, dataRoot: root, profile: &newProfile}
	flow.confirm()
	if flow.errorCode != "DESKTOP_SIGN_OUT_REQUIRED" || !session.active() {
		t.Fatalf("confirmation before completed sign-out returned %q", flow.errorCode)
	}
	if saved, err := profiles.Load(); err != nil || *saved != oldProfile {
		t.Fatalf("the rejected confirmation changed the original profile: %+v, %v", saved, err)
	}
	if err := session.clearSession(); err != nil {
		t.Fatal(err)
	}
	if err := d.ensureServerChangeAllowed(); err != nil {
		t.Fatalf("completed sign-out did not admit a server switch: %v", err)
	}
}

func TestServerSwitchReservationRejectsQueuedAuthAndReopensOnProfileSaveFailure(t *testing.T) {
	var requests int
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		requests++
		w.Header().Set(desktopProtocolHeader, desktopProtocolVersion)
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer upstream.Close()
	root := t.TempDir()
	d := &Desktop{}
	oldProfile := testServerProfile(upstream.URL)
	profiles := newServerProfileStore(root)
	if err := profiles.Save(oldProfile); err != nil {
		t.Fatal(err)
	}
	d.configure(oldProfile, &memoryCredentialStore{}, root)
	session := d.session
	if err := session.clearSession(); err != nil {
		t.Fatal(err)
	}
	before := session.authEpoch.Load()
	if err := session.admitServerChange(true); err != nil {
		t.Fatal(err)
	}
	request := refreshRequest(t, upstream.URL)
	if response, err := session.RoundTrip(request); err == nil {
		response.Body.Close()
		t.Fatal("reserved server transport admitted an auth request")
	}
	if session.authRequestCurrent(before) {
		t.Fatal("reservation left a queued auth request current")
	}
	session.retired.Store(false)

	// Force the actual profile save to fail without changing the active profile.
	if err := os.Mkdir(profiles.path+".tmp", 0o700); err != nil {
		t.Fatal(err)
	}
	before = session.authEpoch.Load()
	newProfile := testServerProfile("https://new.example.test")
	flow := &serverConnectionFlow{desktop: d, dataRoot: root, profile: &newProfile}
	flow.confirm()
	if flow.errorCode != "DESKTOP_SERVER_PROFILE_UNAVAILABLE" || d.session != session ||
		!session.active() || session.authRequestCurrent(before) {
		t.Fatalf("failed save did not restore admission or fenced the wrong transport: %q", flow.errorCode)
	}
	if saved, err := profiles.Load(); err != nil || *saved != oldProfile {
		t.Fatalf("the failed save changed the original profile: %+v, %v", saved, err)
	}
	response, err := session.RoundTrip(request)
	if err != nil {
		t.Fatalf("a fresh auth request was not admitted after the failed save: %v", err)
	}
	response.Body.Close()
	if requests != 1 {
		t.Fatalf("upstream received %d requests, want only the fresh request", requests)
	}
}
