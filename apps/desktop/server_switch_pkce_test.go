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
	store.arm()
	allowBrowser.Do(func() { close(continueBrowser) })
	select {
	case <-store.started:
	case <-time.After(3 * time.Second):
		t.Fatal("the prior instance did not reach credential persistence")
	}
	newProfile := testServerProfile("https://new.example.test")
	previous, err := d.beginServerChange()
	if err != nil || previous != oldSession || ctx.Err() == nil {
		t.Fatalf("confirmation did not reserve the old session and cancel its pending browser login: %v", err)
	}
	if saved, err := profiles.Load(); err != nil || *saved != oldProfile {
		t.Fatalf("reservation changed the original profile: %+v, %v", saved, err)
	}
	saved := make(chan error, 1)
	go func() { saved <- saveServerChange(root, newProfile, previous) }()
	select {
	case err := <-saved:
		t.Fatalf("the switch finished before the old credential write settled: %v", err)
	default:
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
	select {
	case err := <-saved:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("the new profile did not save after the old login finished")
	}
	if storeHasSession(store.memoryCredentialStore) {
		t.Fatal("the old instance kept the canceled login credential")
	}
	if saved, err := profiles.Load(); err != nil || *saved != newProfile {
		t.Fatalf("the confirmed server was not saved: %+v, %v", saved, err)
	}
	if oldSession.authRequestCurrent(oldSession.authEpoch.Load()) {
		t.Fatal("old authentication was admitted between saving and retiring the instance")
	}
}

func TestServerSwitchWaitsForAnExistingSignOut(t *testing.T) {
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

	if _, err := d.beginServerChange(); err == nil || err.Error() != "DESKTOP_SIGN_OUT_REQUIRED" || !session.active() {
		t.Fatalf("confirmation during sign-out returned %v", err)
	}
	if saved, err := profiles.Load(); err != nil || *saved != oldProfile {
		t.Fatalf("the rejected confirmation changed the original profile: %+v, %v", saved, err)
	}
	if err := session.clearSession(); err != nil {
		t.Fatal(err)
	}
	if session, err := d.beginServerChange(); err != nil || session != d.session {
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
	store := &memoryCredentialStore{}
	d.configure(oldProfile, store, root)
	session := d.session
	seedRefreshSession(t, session, strings.Repeat("r", 48), time.Now().Add(time.Hour))
	d.account.set(accountFixture, time.Now().Add(time.Hour))
	lease, ok := d.account.lease()
	if !ok {
		t.Fatal("the running-task fixture has no account lease")
	}
	runCtx, cancelRun := context.WithCancel(t.Context())
	defer cancelRun()
	d.localCodex.run = &desktopLocalCodexRun{
		lease: lease, ctx: runCtx, cancel: cancelRun,
	}
	before := session.authEpoch.Load()
	previous, err := d.beginServerChange()
	if err != nil {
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
	// Force the actual profile save to fail without changing the active profile.
	if err := os.Mkdir(profiles.path+".tmp", 0o700); err != nil {
		t.Fatal(err)
	}
	newProfile := testServerProfile("https://new.example.test")
	if err := saveServerChange(root, newProfile, previous); err == nil ||
		err.Error() != "DESKTOP_SERVER_PROFILE_UNAVAILABLE" || d.session != session ||
		!session.active() || session.authRequestCurrent(before) || session.signOutPending.Load() ||
		!storeHasSession(store) || !d.localCodexLeaseAuthorized(lease, true) || runCtx.Err() != nil {
		t.Fatalf("failed save did not restore admission or fenced the wrong transport: %v", err)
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

func TestServerSwitchCanRetryAfterCredentialStoreFailure(t *testing.T) {
	root := t.TempDir()
	oldProfile := testServerProfile("http://127.0.0.1:1")
	newProfile := testServerProfile("https://new.example.test")
	profiles := newServerProfileStore(root)
	if err := profiles.Save(oldProfile); err != nil {
		t.Fatal(err)
	}
	d := &Desktop{}
	store := &memoryCredentialStore{}
	d.configure(oldProfile, store, root)
	seedRefreshSession(t, d.session, strings.Repeat("s", 48), time.Now().Add(time.Hour))
	d.account.set(accountFixture, time.Now().Add(time.Hour))
	lease, ok := d.account.lease()
	if !ok {
		t.Fatal("the running-task fixture has no account lease")
	}
	runCtx, cancelRun := context.WithCancel(t.Context())
	defer cancelRun()
	d.localCodex.run = &desktopLocalCodexRun{
		lease: lease, ctx: runCtx, cancel: cancelRun,
	}
	store.fail = true
	previous, err := d.beginServerChange()
	if err != nil {
		t.Fatal(err)
	}
	if err := saveServerChange(root, newProfile, previous); err == nil ||
		err.Error() != "DESKTOP_CREDENTIAL_STORE_UNAVAILABLE" || previous.signOutPending.Load() {
		t.Fatalf("credential failure did not leave the switch retryable: %v", err)
	}
	if saved, err := profiles.Load(); err != nil || *saved != oldProfile {
		t.Fatalf("credential failure replaced the active server: %+v, %v", saved, err)
	}
	store.fail = false
	if blocked, err := previous.sessionBlocked(); err != nil || blocked {
		t.Fatalf("failed credential deletion blocked the old session: %v, %v", blocked, err)
	}
	if !d.localCodexLeaseAuthorized(lease, true) || runCtx.Err() != nil {
		t.Fatal("failed credential deletion stopped the running task or cleared its account")
	}
	previous, err = d.beginServerChange()
	if err != nil {
		t.Fatal(err)
	}
	if err := saveServerChange(root, newProfile, previous); err != nil {
		t.Fatal(err)
	}
	if storeHasSession(store) {
		t.Fatal("retry left the old credential in the app store")
	}
}

func TestServerSwitchPublishesProfileOnlyAfterDeletingOldCredential(t *testing.T) {
	root := t.TempDir()
	profiles := newServerProfileStore(root)
	oldProfile := testServerProfile("https://old.example.test")
	newProfile := testServerProfile("https://new.example.test")
	if err := profiles.Save(oldProfile); err != nil {
		t.Fatal(err)
	}
	store := newDesktopCredentialStore(root)
	d := &Desktop{}
	d.configure(oldProfile, serverSwitchObservingStore{
		credentialStore: store,
		beforeDelete: func() {
			if saved, err := newServerProfileStore(root).Load(); err != nil || *saved != oldProfile {
				t.Errorf("a restart before deleting the old credential would open the wrong server: %+v, %v", saved, err)
			}
		},
	}, root)
	seedRefreshSession(t, d.session, strings.Repeat("s", 48), time.Now().Add(time.Hour))
	previous, err := d.beginServerChange()
	if err != nil {
		t.Fatal(err)
	}
	if err := saveServerChange(root, newProfile, previous); err != nil {
		t.Fatal(err)
	}
	if saved, err := newServerProfileStore(root).Load(); err != nil || *saved != newProfile {
		t.Fatalf("confirmed server did not become active on disk: %+v, %v", saved, err)
	}
	if _, err := newDesktopCredentialStore(root).Get(previous.secretKey()); err != errDesktopCredentialNotFound {
		t.Fatalf("the previous server could still restore its credential: %v", err)
	}
}

type serverSwitchObservingStore struct {
	credentialStore
	beforeDelete func()
}

func (s serverSwitchObservingStore) Delete(slot string) error {
	s.beforeDelete()
	return s.credentialStore.Delete(slot)
}
