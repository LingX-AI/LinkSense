package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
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
	previous, err := d.beginServerChange(newProfile)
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
	newProfile := testServerProfile("https://new.example.test")
	profiles := newServerProfileStore(root)
	if err := profiles.Save(oldProfile); err != nil {
		t.Fatal(err)
	}
	d := &Desktop{}
	d.configure(oldProfile, &memoryCredentialStore{}, root)
	session := d.session
	session.requestSignOut()

	if _, err := d.beginServerChange(newProfile); err == nil || err.Error() != "DESKTOP_SIGN_OUT_REQUIRED" || !session.active() {
		t.Fatalf("confirmation during sign-out returned %v", err)
	}
	if saved, err := profiles.Load(); err != nil || *saved != oldProfile {
		t.Fatalf("the rejected confirmation changed the original profile: %+v, %v", saved, err)
	}
	if err := session.clearSession(); err != nil {
		t.Fatal(err)
	}
	if session, err := d.beginServerChange(newProfile); err != nil || session != d.session {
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
	newProfile := testServerProfile("https://new.example.test")
	previous, err := d.beginServerChange(newProfile)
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
	previous, err := d.beginServerChange(newProfile)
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
	previous, err = d.beginServerChange(newProfile)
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
	previous, err := d.beginServerChange(newProfile)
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

func TestFixedServerReenrollmentRequiresAnInvalidProfile(t *testing.T) {
	var status atomic.Int32
	var replaced atomic.Bool
	var authRequests atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == refreshSessionPath && !replaced.Load() {
			authRequests.Add(1)
			w.Header().Set(desktopProtocolHeader, desktopProtocolVersion)
			w.Header().Set("Set-Cookie", rotationCookie("fixture-rotated", 3600))
			_, _ = io.WriteString(w, refreshSessionBody(accountFixture, time.Now().Add(time.Hour)))
			return
		}
		if r.URL.Path != desktopInstancePath {
			t.Errorf("request %s reached an unconfirmed instance", r.URL.Path)
			w.WriteHeader(http.StatusForbidden)
			return
		}
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Error("a recovery descriptor request carried a credential")
		}
		if status.Load() == http.StatusServiceUnavailable {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		profile := testServerProfile("http://" + r.Host)
		if replaced.Load() {
			profile.InstanceID = strings.Repeat("b", 64)
		}
		writeTestInstanceDescriptor(w, profile)
	}))
	defer upstream.Close()

	root := t.TempDir()
	profiles := newServerProfileStore(root)
	oldProfile := testServerProfile(upstream.URL)
	previousFixedOrigin := desktopServerURL
	desktopServerURL = oldProfile.Origin
	t.Cleanup(func() { desktopServerURL = previousFixedOrigin })
	newProfile := oldProfile
	newProfile.InstanceID = strings.Repeat("b", 64)
	if err := profiles.Save(oldProfile); err != nil {
		t.Fatal(err)
	}
	store := newDesktopCredentialStore(root)
	d := &Desktop{desktopWorkbench: true, fixedServer: true}
	d.configure(oldProfile, store, root)
	oldSession := d.session
	d.account.set(accountFixture, time.Now().Add(time.Hour))
	saved := storedRefreshSession{Token: "fixture-refresh", ExpiresAt: time.Now().Add(time.Hour)}
	saved.Offline = oldSession.verifiedOfflineAccount(time.Now(), saved, &refreshAccount{
		id: accountFixture, expiresAt: saved.ExpiresAt,
	})
	raw, err := json.Marshal(saved)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Set(oldSession.secretKey(), raw); err != nil {
		t.Fatal(err)
	}
	if _, err := d.beginServerChange(newProfile); err == nil {
		t.Fatal("healthy fixed install admitted re-enrollment")
	}

	status.Store(http.StatusServiceUnavailable)
	if lease := oldSession.probeLocalCodexOfflineAccount(t.Context()); !lease.offline {
		t.Fatal("ordinary outage removed access to offline history")
	}
	if _, err := d.beginServerChange(newProfile); err == nil {
		t.Fatal("ordinary outage admitted fixed re-enrollment")
	}

	status.Store(http.StatusOK)
	replaced.Store(true)
	d.account.setOnClear(func() {
		if _, err := os.Stat(oldSession.profileInvalidPath); err != nil {
			t.Errorf("the account was cleared before the failed verification was saved: %v", err)
		}
	})
	if err := oldSession.refreshNativeAccount(t.Context()); !errors.Is(err, errServerProfileInvalid) {
		t.Fatalf("replacement did not invalidate the saved instance: %v", err)
	}
	if _, ok := d.account.localLease(true); ok {
		t.Fatal("replacement retained the old account")
	}
	status.Store(http.StatusServiceUnavailable)
	if lease := oldSession.probeLocalCodexOfflineAccount(t.Context()); lease.id != "" {
		t.Fatal("an outage after observing a replacement restored the previous instance's proof")
	}
	restarted := &Desktop{desktopWorkbench: true, fixedServer: true}
	restarted.configure(oldProfile, store, root)
	if lease := restarted.session.probeLocalCodexOfflineAccount(t.Context()); lease.id != "" {
		t.Fatal("restarting during the outage restored the rejected instance's proof")
	}
	if active, err := profiles.Load(); err != nil || *active != oldProfile {
		t.Fatalf("an unconfirmed replacement changed the saved profile: %+v, %v", active, err)
	}
	if _, err := store.Get(oldSession.secretKey()); err != nil {
		t.Fatal("an unconfirmed replacement deleted the old credential")
	}
	status.Store(http.StatusOK)
	replaced.Store(false)
	if err := restarted.session.refreshNativeAccount(t.Context()); err != nil || authRequests.Load() != 1 {
		t.Fatalf("the returning original instance could not restore its credential: %v", err)
	}
	if _, err := restarted.beginServerChange(newProfile); err == nil {
		t.Fatal("the returning original instance left re-enrollment enabled")
	}
	replaced.Store(true)
	if err := oldSession.refreshNativeAccount(t.Context()); !errors.Is(err, errServerProfileInvalid) {
		t.Fatalf("replacement did not invalidate the returning instance: %v", err)
	}
	foreign := newProfile
	foreign.Origin = "https://other.example.test"
	if _, err := d.beginServerChange(foreign); err == nil {
		t.Fatal("a fixed package allowed confirmation of another origin")
	}
	if _, err := d.beginServerChange(oldProfile); err == nil {
		t.Fatal("a fixed package allowed re-enrollment of its existing instance")
	}
	d.account.setOnClear(nil)
	previous, err := d.beginServerChange(newProfile)
	if err != nil || previous != oldSession {
		t.Fatalf("fixed server did not admit re-enrollment after observing a replacement: %v", err)
	}
	if err := saveServerChange(root, newProfile, previous); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Get(oldSession.secretKey()); !errors.Is(err, errDesktopCredentialNotFound) {
		t.Fatalf("confirmed replacement left the old credential available: %v", err)
	}
	if active, err := profiles.Load(); err != nil || *active != newProfile {
		t.Fatalf("confirmed replacement did not persist under the same origin: %+v, %v", active, err)
	}
	d.deactivateServerForChange()
	if !d.fixedServer || oldSession.active() {
		t.Fatal("deactivation removed the origin lock or kept the old transport active")
	}
	d.configure(newProfile, store, root)
	if _, err := d.beginServerChange(foreign); err == nil {
		t.Fatal("the re-enrolled installation admitted a server change")
	}
	if d.session.secretKey() == oldSession.secretKey() || d.session.profileInvalid.Load() {
		t.Fatal("the replacement inherited the old instance's credential slot or invalidation")
	}
	if _, err := store.Get(d.session.secretKey()); !errors.Is(err, errDesktopCredentialNotFound) {
		t.Fatalf("the replacement inherited a credential: %v", err)
	}
	status.Store(http.StatusServiceUnavailable)
	selection, err := resolveStartupServer(t.Context(), root, false, nil, nil, minimumDesktopVersion)
	if err != nil || !selection.Fixed || selection.Profile == nil || *selection.Profile != newProfile {
		t.Fatalf("a fixed restart did not select the confirmed replacement: %+v, %v", selection, err)
	}
}

func TestFixedInstanceReplacementRevokesOfflineProofWhenMarkerCannotBeWritten(t *testing.T) {
	var offline atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != desktopInstancePath {
			t.Errorf("request %s reached the replacement instance", r.URL.Path)
			w.WriteHeader(http.StatusForbidden)
			return
		}
		if offline.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		profile := testServerProfile("http://" + r.Host)
		profile.InstanceID = strings.Repeat("b", 64)
		writeTestInstanceDescriptor(w, profile)
	}))
	defer server.Close()
	root := t.TempDir()
	store := newDesktopCredentialStore(root)
	profile := testServerProfile(server.URL)
	d := &Desktop{desktopWorkbench: true, fixedServer: true}
	d.configure(profile, store, root)
	session := d.session
	saved := storedRefreshSession{Token: "fixture-refresh", ExpiresAt: time.Now().Add(time.Hour)}
	saved.Offline = session.verifiedOfflineAccount(time.Now(), saved, &refreshAccount{
		id: accountFixture, expiresAt: saved.ExpiresAt,
	})
	raw, err := json.Marshal(saved)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Set(session.secretKey(), raw); err != nil {
		t.Fatal(err)
	}
	blocker := filepath.Join(root, "not-a-directory")
	if err := os.WriteFile(blocker, []byte("occupied"), 0o600); err != nil {
		t.Fatal(err)
	}
	session.profileInvalidPath = filepath.Join(blocker, "profile-invalid")

	if err := session.refreshNativeAccount(t.Context()); !errors.Is(err, errServerProfileInvalid) {
		t.Fatalf("instance replacement did not refuse the session: %v", err)
	}
	if _, err := store.Get(session.secretKey()); !errors.Is(err, errDesktopCredentialNotFound) {
		t.Fatalf("failed marker write left the rejected instance's offline proof available: %v", err)
	}
	offline.Store(true)
	restarted := &Desktop{desktopWorkbench: true, fixedServer: true}
	restarted.configure(profile, store, root)
	if lease := restarted.session.probeLocalCodexOfflineAccount(t.Context()); lease.id != "" {
		t.Fatal("restart during an outage recovered the rejected account")
	}
}

func TestInstanceReplacementFencesInFlightRefresh(t *testing.T) {
	var replacement atomic.Bool
	refreshStarted := make(chan struct{})
	releaseRefresh := make(chan struct{})
	var release sync.Once
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case desktopInstancePath:
			profile := testServerProfile("http://" + r.Host)
			if replacement.Load() {
				profile.InstanceID = strings.Repeat("b", 64)
			}
			writeTestInstanceDescriptor(w, profile)
		case refreshSessionPath:
			close(refreshStarted)
			<-releaseRefresh
			w.Header().Set(desktopProtocolHeader, desktopProtocolVersion)
			w.Header().Set("Set-Cookie", rotationCookie("fixture-rotated", 3600))
			_, _ = io.WriteString(w, refreshSessionBody(accountFixture, time.Now().Add(time.Hour)))
		default:
			t.Errorf("request %s reached the replacement instance", r.URL.Path)
			w.WriteHeader(http.StatusForbidden)
		}
	}))
	defer server.Close()
	defer release.Do(func() { close(releaseRefresh) })
	root := t.TempDir()
	store := &memoryCredentialStore{}
	d := &Desktop{desktopWorkbench: true, fixedServer: true}
	d.configure(testServerProfile(server.URL), store, root)
	session := d.session
	seedRefreshSession(t, session, "fixture-refresh", time.Now().Add(time.Hour))
	before, err := store.Get(session.secretKey())
	if err != nil {
		t.Fatal(err)
	}
	result := make(chan error, 1)
	go func() { result <- session.refreshNativeAccount(t.Context()) }()
	select {
	case <-refreshStarted:
	case <-time.After(3 * time.Second):
		t.Fatal("the native refresh did not start")
	}
	replacement.Store(true)
	request, err := http.NewRequestWithContext(t.Context(), http.MethodGet, server.URL+"/api/v1/system/bootstrap", nil)
	if err != nil {
		t.Fatal(err)
	}
	if response, err := session.RoundTrip(request); !errors.Is(err, errServerProfileInvalid) {
		if response != nil {
			response.Body.Close()
		}
		t.Fatalf("bootstrap did not reject the replacement: %v", err)
	}
	release.Do(func() { close(releaseRefresh) })
	select {
	case err := <-result:
		if !errors.Is(err, errServerProfileInvalid) {
			t.Fatalf("the stale refresh did not report the invalid instance: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("the native refresh did not finish")
	}
	after, err := store.Get(session.secretKey())
	if err != nil || string(before) != string(after) {
		t.Fatal("the in-flight refresh replaced the original instance's credential")
	}
	if _, ok := d.account.localLease(true); ok {
		t.Fatal("the in-flight refresh revived the invalid account")
	}
}

func TestInstanceReplacementDeletesRotationAlreadyBeingWritten(t *testing.T) {
	var replaced atomic.Bool
	replacementServed := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case desktopInstancePath:
			profile := testServerProfile("http://" + r.Host)
			replacement := replaced.Load()
			if replacement {
				profile.InstanceID = strings.Repeat("b", 64)
			}
			writeTestInstanceDescriptor(w, profile)
			if replacement {
				close(replacementServed)
			}
		case refreshSessionPath:
			w.Header().Set(desktopProtocolHeader, desktopProtocolVersion)
			w.Header().Set("Set-Cookie", rotationCookie("fixture-rotated", 3600))
			_, _ = io.WriteString(w, refreshSessionBody(accountFixture, time.Now().Add(time.Hour)))
		default:
			t.Errorf("request %s reached the replacement instance", r.URL.Path)
			w.WriteHeader(http.StatusForbidden)
		}
	}))
	defer server.Close()
	store := &blockingCredentialStore{
		memoryCredentialStore: &memoryCredentialStore{},
		started:               make(chan struct{}),
		release:               make(chan struct{}),
	}
	releaseWrite := sync.OnceFunc(func() { close(store.release) })
	defer releaseWrite()
	d := &Desktop{desktopWorkbench: true, fixedServer: true}
	root := t.TempDir()
	d.configure(testServerProfile(server.URL), store, root)
	session := d.session
	session.profileInvalidPath = filepath.Join(root, "unavailable", "profile-invalid")
	if err := os.WriteFile(filepath.Dir(session.profileInvalidPath), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	seedRefreshSession(t, session, "fixture-refresh", time.Now().Add(time.Hour))
	store.arm()
	refreshed := make(chan error, 1)
	go func() { refreshed <- session.refreshNativeAccount(t.Context()) }()
	select {
	case <-store.started:
	case <-time.After(3 * time.Second):
		t.Fatal("the refresh did not reach credential persistence")
	}

	replaced.Store(true)
	request, err := http.NewRequestWithContext(t.Context(), http.MethodGet, server.URL+"/api/v1/system/bootstrap", nil)
	if err != nil {
		t.Fatal(err)
	}
	bootstrap := make(chan error, 1)
	go func() {
		response, err := session.RoundTrip(request)
		if response != nil {
			response.Body.Close()
		}
		bootstrap <- err
	}()
	select {
	case <-replacementServed:
	case <-time.After(3 * time.Second):
		t.Fatal("bootstrap did not receive the replacement descriptor")
	}
	select {
	case err := <-bootstrap:
		t.Fatalf("bootstrap returned before the credential write settled: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	releaseWrite()
	select {
	case err := <-bootstrap:
		if !errors.Is(err, errServerProfileInvalid) {
			t.Fatalf("bootstrap did not reject the replacement: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("the rejection stalled after the credential write finished")
	}
	select {
	case <-refreshed:
	case <-time.After(3 * time.Second):
		t.Fatal("the outstanding refresh did not finish")
	}
	if _, err := store.Get(session.secretKey()); !errors.Is(err, errDesktopCredentialNotFound) {
		t.Fatalf("the rejected instance kept a rotated credential with its offline proof: %v", err)
	}
	if _, ok := d.account.localLease(true); ok {
		t.Fatal("the rejected instance kept an account lease")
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
