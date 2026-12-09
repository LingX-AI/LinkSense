package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LingX-AI/linksense/apps/desktop/locales"
	"github.com/egoist/mygo/ui"
)

type testManagedServerProfileSource struct {
	profile *ServerProfile
	err     error
}

func (s testManagedServerProfileSource) Load() (*ServerProfile, error) {
	return s.profile, s.err
}

func testServerProfile(origin string) ServerProfile {
	instanceHash := sha256.Sum256([]byte("fixture:" + origin))
	return ServerProfile{
		Version:               serverProfileVersion,
		InstanceID:            hex.EncodeToString(instanceHash[:]),
		Origin:                origin,
		DisplayName:           "Fixture LinkSense",
		DesktopLoginPath:      defaultDesktopLoginPath,
		MinimumDesktopVersion: minimumDesktopVersion,
	}
}

func writeTestInstanceDescriptor(w http.ResponseWriter, profile ServerProfile) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(desktopInstanceDescriptor{
		InstanceID:            profile.InstanceID,
		DisplayName:           profile.DisplayName,
		DesktopLoginPath:      profile.DesktopLoginPath,
		MinimumDesktopVersion: profile.MinimumDesktopVersion,
	})
}

func descriptorServer(t *testing.T, minimum string) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/v1/system/desktop-instance", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(desktopInstanceDescriptor{
			InstanceID:            strings.Repeat("a", 64),
			DisplayName:           "Fixture LinkSense",
			DesktopLoginPath:      defaultDesktopLoginPath,
			MinimumDesktopVersion: minimum,
		})
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = w.Write([]byte("<!doctype html><title>LinkSense</title>"))
	})
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return server
}

func TestStartupServerPriorityAndUniversalPackage(t *testing.T) {
	previous := desktopServerURL
	t.Cleanup(func() { desktopServerURL = previous })
	root := t.TempDir()
	saved := testServerProfile("https://saved.example.test")
	if err := newServerProfileStore(root).Save(saved); err != nil {
		t.Fatal(err)
	}
	managed := testServerProfile("https://managed.example.test")
	fixed := descriptorServer(t, minimumDesktopVersion)

	desktopServerURL = fixed.URL
	selected, err := resolveStartupServer(
		context.Background(), root, false, testManagedServerProfileSource{profile: &managed},
		fixed.Client(), minimumDesktopVersion,
	)
	if err != nil || !selected.Fixed || selected.Profile.Origin != fixed.URL ||
		selected.Profile.InstanceID != strings.Repeat("a", 64) {
		t.Fatalf("fixed selection = %+v, %v", selected, err)
	}
	if err := newServerProfileStore(root).Save(saved); err != nil {
		t.Fatal(err)
	}

	desktopServerURL = ""
	selected, err = resolveStartupServer(
		context.Background(), root, false, testManagedServerProfileSource{profile: &managed},
		nil, minimumDesktopVersion,
	)
	if err != nil || selected.Fixed || selected.Profile.Origin != managed.Origin {
		t.Fatalf("managed selection = %+v, %v", selected, err)
	}

	selected, err = resolveStartupServer(
		context.Background(), root, false, emptyManagedServerProfileSource{}, nil, minimumDesktopVersion,
	)
	if err != nil || selected.Fixed || selected.Profile.Origin != saved.Origin {
		t.Fatalf("saved selection = %+v, %v", selected, err)
	}

	if err := newServerProfileStore(root).Delete(); err != nil {
		t.Fatal(err)
	}
	selected, err = resolveStartupServer(
		context.Background(), root, false, emptyManagedServerProfileSource{}, nil, minimumDesktopVersion,
	)
	if err != nil || selected.Profile != nil || selected.Fixed {
		t.Fatalf("unconfigured universal package = %+v, %v", selected, err)
	}
}

func TestFixedServerProfileCachesVerifiedDescriptorForOfflineRestart(t *testing.T) {
	previous := desktopServerURL
	t.Cleanup(func() { desktopServerURL = previous })
	var requests int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		requests++
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(desktopInstanceDescriptor{
			InstanceID:            strings.Repeat("b", 64),
			DisplayName:           "Fixed LinkSense",
			DesktopLoginPath:      defaultDesktopLoginPath,
			MinimumDesktopVersion: "1.2.3-rc.1",
		})
	}))
	desktopServerURL = server.URL
	root := t.TempDir()
	selected, err := resolveStartupServer(
		context.Background(), root, false, emptyManagedServerProfileSource{}, server.Client(), "1.2.3",
	)
	if err != nil || !selected.Fixed || selected.Profile.InstanceID != strings.Repeat("b", 64) {
		t.Fatalf("initial fixed selection = %+v, %v", selected, err)
	}
	server.Close()
	selected, err = resolveStartupServer(
		context.Background(), root, false, emptyManagedServerProfileSource{}, nil, "1.2.3",
	)
	if err != nil || !selected.Fixed || selected.Profile.DisplayName != "Fixed LinkSense" || requests != 1 {
		t.Fatalf("cached fixed selection = %+v, requests=%d, err=%v", selected, requests, err)
	}
	selected.Profile.MinimumDesktopVersion = "2.0.0"
	if err := newServerProfileStore(root).Save(*selected.Profile); err != nil {
		t.Fatal(err)
	}
	if _, err := resolveStartupServer(
		context.Background(), root, false, emptyManagedServerProfileSource{}, nil, "1.9.9",
	); err == nil || err.Error() != "DESKTOP_UPDATE_REQUIRED" {
		t.Fatalf("cached minimum version was not enforced: %v", err)
	}
}

func TestServerProfilePersistsPublicMetadataAndReloads(t *testing.T) {
	root := t.TempDir()
	store := newServerProfileStore(root)
	profile := testServerProfile("http://192.168.2.210:19090")
	if err := store.Save(profile); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(root, serverProfileFile))
	if err != nil {
		t.Fatal(err)
	}
	for _, forbidden := range []string{"access_token", "refresh_token", "api_key", "provider"} {
		if strings.Contains(string(data), forbidden) {
			t.Fatalf("profile stored forbidden credential field %q", forbidden)
		}
	}
	reloaded, err := store.Load()
	if err != nil || *reloaded != profile {
		t.Fatalf("reloaded = %+v, %v", reloaded, err)
	}
	info, err := os.Stat(filepath.Join(root, serverProfileFile))
	if err != nil || info.Mode().Perm()&0o077 != 0 {
		t.Fatalf("profile permissions = %v, %v", info.Mode().Perm(), err)
	}
}

func TestServerInstanceIDScopesCredentialsNotificationsAndCodexHome(t *testing.T) {
	origin, err := parseServerURL("https://shared-origin.example.test")
	if err != nil {
		t.Fatal(err)
	}
	first := testServerProfile(origin.String())
	second := first
	first.InstanceID = strings.Repeat("a", 64)
	second.InstanceID = strings.Repeat("b", 64)
	for _, purpose := range []string{"refresh", "server", accountFixture} {
		if serverCredentialKey(first.InstanceID, origin, purpose) ==
			serverCredentialKey(second.InstanceID, origin, purpose) {
			t.Fatalf("instance id did not scope %q", purpose)
		}
	}
	root := t.TempDir()
	store := newDesktopCredentialStore(root)
	firstDesktop := &Desktop{}
	firstDesktop.configure(first, store, root)
	secondDesktop := &Desktop{}
	secondDesktop.configure(second, store, root)
	if firstDesktop.session.signedOutPath == secondDesktop.session.signedOutPath {
		t.Fatal("server instances share a signed-out marker")
	}
	if firstDesktop.localCodexNotificationPrefix(localCompletionNotificationIDPrefix) ==
		secondDesktop.localCodexNotificationPrefix(localCompletionNotificationIDPrefix) {
		t.Fatal("server instances share local notification identities")
	}
	firstHome := filepath.Join(
		root, localCodexDirectory,
		serverCredentialKey(first.InstanceID, origin, accountFixture),
	)
	secondHome := filepath.Join(
		root, localCodexDirectory,
		serverCredentialKey(second.InstanceID, origin, accountFixture),
	)
	if firstHome == secondHome {
		t.Fatal("server instances share a Codex home")
	}
	if err := store.Set(firstDesktop.session.secretKey(), []byte("first-secret")); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Get(secondDesktop.session.secretKey()); !errors.Is(err, errDesktopCredentialNotFound) {
		t.Fatalf("second instance read the first refresh credential: %v", err)
	}
	otherOrigin := first
	otherOrigin.Origin = "https://other-origin.example.test"
	otherDesktop := &Desktop{}
	otherDesktop.configure(otherOrigin, newDesktopCredentialStore(root), root)
	if _, err := otherDesktop.session.store.Get(otherDesktop.session.secretKey()); !errors.Is(err, errDesktopCredentialNotFound) {
		t.Fatalf("same instance ID at a different origin read the first refresh credential: %v", err)
	}
}

func TestServerProfileRejectsInvalidAndCrossOriginMetadata(t *testing.T) {
	base := testServerProfile("https://linksense.example.test")
	for _, profile := range []ServerProfile{
		{Version: serverProfileVersion},
		func() ServerProfile {
			value := base
			value.DesktopLoginPath = "//evil.example/authorize"
			return value
		}(),
		func() ServerProfile {
			value := base
			value.DesktopLoginPath = "/desktop/../authorize"
			return value
		}(),
	} {
		if _, err := validateServerProfile(profile); err == nil {
			t.Fatalf("accepted invalid profile: %+v", profile)
		}
	}
}

func TestServerDiscoveryValidatesDescriptorWithoutFollowingRedirects(t *testing.T) {
	var targetHits int
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		targetHits++
		_, _ = w.Write([]byte(`{}`))
	}))
	t.Cleanup(target.Close)
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Redirect(w, &http.Request{}, target.URL, http.StatusFound)
	}))
	t.Cleanup(redirect.Close)
	redirectOrigin, _ := url.Parse(redirect.URL)
	if _, err := discoverServerProfile(context.Background(), redirectOrigin, nil, minimumDesktopVersion); err == nil {
		t.Fatal("accepted a redirected descriptor")
	}
	if targetHits != 0 {
		t.Fatal("followed a cross-origin descriptor redirect")
	}

	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, request *http.Request) {
		if request.URL.Path != desktopInstancePath {
			t.Fatalf("descriptor path = %q", request.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(desktopInstanceDescriptor{
			InstanceID:            strings.Repeat("a", 64),
			DisplayName:           "Fixture LinkSense",
			DesktopLoginPath:      defaultDesktopLoginPath,
			MinimumDesktopVersion: minimumDesktopVersion,
		})
	}))
	t.Cleanup(server.Close)
	origin, _ := url.Parse(server.URL)
	profile, err := discoverServerProfile(context.Background(), origin, nil, minimumDesktopVersion)
	if err != nil || profile.Origin != server.URL || profile.DisplayName != "Fixture LinkSense" {
		t.Fatalf("profile = %+v, %v", profile, err)
	}
}

func TestServerDiscoveryRejectsFailureOversizeAndInvalidContract(t *testing.T) {
	tests := []struct {
		name    string
		handler http.HandlerFunc
	}{
		{"failure", func(w http.ResponseWriter, _ *http.Request) {
			http.Error(w, "unavailable", http.StatusServiceUnavailable)
		}},
		{"oversize", func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte(strings.Repeat("x", maxInstanceDescriptorBytes+1)))
		}},
		{"unknown field", func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"instance_id":"` + strings.Repeat("a", 64) +
				`","display_name":"Fixture",` +
				`"desktop_login_path":"/desktop/authorize","minimum_desktop_version":"0.1.0","token":"secret"}`))
		}},
		{"non-json content type", func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/plain")
			_, _ = w.Write([]byte(`{"instance_id":"` + strings.Repeat("a", 64) +
				`","display_name":"Fixture","desktop_login_path":"/desktop/authorize",` +
				`"minimum_desktop_version":"0.1.0"}`))
		}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			server := httptest.NewServer(test.handler)
			t.Cleanup(server.Close)
			origin, _ := url.Parse(server.URL)
			if _, err := discoverServerProfile(context.Background(), origin, nil, minimumDesktopVersion); err == nil {
				t.Fatal("accepted an invalid descriptor response")
			}
		})
	}
}

func TestServerDiscoveryEnforcesMinimumProductionVersionAndSkipsDevelopment(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(desktopInstanceDescriptor{
			InstanceID:            strings.Repeat("a", 64),
			DisplayName:           "Fixture LinkSense",
			DesktopLoginPath:      defaultDesktopLoginPath,
			MinimumDesktopVersion: "2.3.4",
		})
	}))
	t.Cleanup(server.Close)
	origin, _ := url.Parse(server.URL)
	if _, err := discoverServerProfile(context.Background(), origin, nil, "2.3.3"); err == nil ||
		err.Error() != "DESKTOP_UPDATE_REQUIRED" {
		t.Fatalf("outdated production client = %v", err)
	}
	if profile, err := discoverServerProfile(context.Background(), origin, nil, "2.3.4"); err != nil ||
		profile.MinimumDesktopVersion != "2.3.4" {
		t.Fatalf("current production client = %+v, %v", profile, err)
	}
	if _, err := discoverServerProfile(context.Background(), origin, nil, ""); err != nil {
		t.Fatalf("development client did not skip minimum version: %v", err)
	}
}

func TestStartupProfilesEnforceSemanticMinimumVersions(t *testing.T) {
	root := t.TempDir()
	profile := testServerProfile("https://managed.example.test")
	profile.MinimumDesktopVersion = "2.0.0-beta.10"
	if _, err := resolveStartupServer(
		context.Background(), root, false, testManagedServerProfileSource{profile: &profile}, nil, "2.0.0-beta.9",
	); err == nil || err.Error() != "DESKTOP_UPDATE_REQUIRED" {
		t.Fatalf("managed prerelease minimum = %v", err)
	}
	if err := newServerProfileStore(root).Save(profile); err != nil {
		t.Fatal(err)
	}
	if _, err := resolveStartupServer(
		context.Background(), root, false, emptyManagedServerProfileSource{}, nil, "2.0.0",
	); err != nil {
		t.Fatalf("stable release did not satisfy saved prerelease minimum: %v", err)
	}
}

func TestSemanticVersionComparisonHandlesPrereleaseAndLargeIdentifiers(t *testing.T) {
	for _, test := range []struct {
		left, right string
		want        int
	}{
		{"1.0.0-alpha", "1.0.0-alpha.1", -1},
		{"1.0.0-alpha.10", "1.0.0-alpha.9", 1},
		{"1.0.0-184467440737095516160", "1.0.0-184467440737095516159", 1},
		{"184467440737095516160.0.0", "184467440737095516159.99.99", 1},
		{"1.0.0+build.2", "1.0.0+build.1", 0},
		{"1.0.0", "1.0.0-rc.1", 1},
	} {
		comparison, err := compareSemanticVersions(test.left, test.right)
		if err != nil || comparison != test.want {
			t.Fatalf("compare %q to %q = %d, %v, want %d", test.left, test.right, comparison, err, test.want)
		}
	}
	for _, invalid := range []string{"1.0", "1.0.0-01", "01.0.0", "1.0.0-"} {
		if _, err := parseSemanticVersion(invalid); err == nil {
			t.Fatalf("accepted invalid semantic version %q", invalid)
		}
	}
}

func TestManagedServerProfileFailureDoesNotFallThroughToSavedProfile(t *testing.T) {
	previous := desktopServerURL
	t.Cleanup(func() { desktopServerURL = previous })
	desktopServerURL = ""
	root := t.TempDir()
	saved := testServerProfile("https://saved.example.test")
	if err := newServerProfileStore(root).Save(saved); err != nil {
		t.Fatal(err)
	}
	expected := errors.New("managed profile unavailable")
	if _, err := resolveStartupServer(
		context.Background(), root, false, testManagedServerProfileSource{err: expected}, nil, minimumDesktopVersion,
	); !errors.Is(err, expected) {
		t.Fatalf("managed error = %v", err)
	}
}

func TestConnectDeepLinkOnlyPrefillsTheConfirmationFlow(t *testing.T) {
	origin, err := connectDeepLink("linksense-desktop://connect?origin=https%3A%2F%2FExample.COM%2F")
	if err != nil || origin.String() != "https://example.com" {
		t.Fatalf("normalized deep link origin = %v, %v", origin, err)
	}
	for _, raw := range []string{
		"linksense-desktop://connect?origin=https%3A%2F%2Fuser%3Apassword%40example.com",
		"linksense-desktop://connect?origin=https%3A%2F%2Fexample.com%2Fpath",
		"linksense-desktop://connect?origin=https%3A%2F%2Fexample.com&token=secret",
		"linksense-desktop://connect?origin=https%3A%2F%2Fexample.com%3Fx%3D1",
	} {
		if _, err := connectDeepLink(raw); err == nil {
			t.Fatalf("accepted unsafe deep link %q", raw)
		}
	}

	requests := 0
	desktop := &Desktop{}
	profile := testServerProfile("https://old.example.test")
	desktop.configure(profile, &memoryCredentialStore{}, t.TempDir())
	desktop.session.base = roundTripperFunc(func(*http.Request) (*http.Response, error) {
		requests++
		return nil, errors.New("unexpected verification request")
	})
	if !desktop.session.canPrefillServerChange() {
		t.Fatal("a saved unauthenticated server rejected a deep-link prefill")
	}
	flow := &serverConnectionFlow{
		origin: ui.NewSignal(profile.Origin),
		status: ui.NewSignal(serverConnectionStatus{
			profile:         &profile,
			errorCode:       "DESKTOP_SERVER_VERIFICATION_FAILED",
			requiredVersion: "9.9.9",
			verifying:       true,
			httpConfirmed:   true,
		}),
		generation: 4,
	}
	flow.prefill(origin.String())
	if state := flow.status.Peek(); flow.origin.Peek() != "https://example.com" ||
		state != (serverConnectionStatus{addressRevision: 1}) || flow.generation != 5 {
		t.Fatalf("prefilled origin = %q, state = %+v, generation = %d", flow.origin.Peek(), state, flow.generation)
	}
	if requests != 0 {
		t.Fatalf("deep-link prefill made %d server request(s) before confirmation", requests)
	}
}

func TestServerConfirmationBackReturnsToEditableOrigin(t *testing.T) {
	previousLocale := desktopCurrentLocale
	t.Cleanup(func() { desktopCurrentLocale = previousLocale })
	desktopCurrentLocale = func() string { return "en-US" }

	profile := testServerProfile("http://example.test")
	flow := &serverConnectionFlow{
		origin: ui.NewSignal(profile.Origin),
		status: ui.NewSignal(serverConnectionStatus{profile: &profile, httpConfirmed: true}),
	}
	tx := locales.In("en-US")
	tester := ui.NewTester(flow.view, 560, 430)
	t.Cleanup(tester.Close)
	if err := tester.Click(tx.ServerBack()); err != nil {
		t.Fatal(err)
	}
	if state := flow.status.Peek(); state.profile != nil || state.httpConfirmed || flow.origin.Peek() != profile.Origin {
		t.Fatal("Going back did not discard confirmation while keeping the server address")
	}
	if _, ok := tester.Find(tx.ServerConnectionTitle()); !ok {
		t.Fatal("Going back did not return to the server connection form")
	}
}

func TestServerChangeFormKeepsItsActionsVisibleAndSupportsKeyboardCorrection(t *testing.T) {
	previousLocale := desktopCurrentLocale
	t.Cleanup(func() { desktopCurrentLocale = previousLocale })
	for _, locale := range locales.Catalog.Languages() {
		t.Run(locale, func(t *testing.T) {
			desktopCurrentLocale = func() string { return locale }
			tx := locales.In(locale)
			const width, height = 480, 350
			origin := "http://127.0.0.1:1"
			flow := &serverConnectionFlow{
				origin: ui.NewSignal(origin), status: ui.NewSignal(serverConnectionStatus{}), switching: true,
			}
			tester := ui.NewTester(flow.view, width, height)
			t.Cleanup(tester.Close)
			if !tester.Focused(tx.ServerOriginLabel()) {
				t.Fatal("the server address field did not receive focus")
			}
			tester.Type("not an origin")
			if flow.origin.Peek() != "not an origin" {
				t.Fatalf("typing did not replace the prefilled origin: %q", flow.origin.Peek())
			}
			tester.Key(0, ui.KeyEnter)
			if flow.status.Peek().errorCode != "DESKTOP_SERVER_URL_INVALID" || !tester.HasText(tx.ServerOriginInvalid()) {
				t.Fatal("submitting an invalid origin did not explain the error")
			}
			tester.Type("x")
			if flow.status.Peek().errorCode != "" || tester.HasText(tx.ServerOriginInvalid()) {
				t.Fatal("editing did not clear the stale validation error")
			}

			profile := testServerProfile("http://" + strings.Repeat(strings.Repeat("a", 59)+".", 4) + "example")
			profile.DisplayName = strings.Repeat("a", 120)
			flow.origin.Set(profile.Origin)
			flow.status.Set(serverConnectionStatus{profile: &profile})
			tester.Frame()
			for _, label := range []string{tx.ServerCancel(), tx.ServerBack(), tx.ServerConfirmHTTP()} {
				box, ok := tester.Find(label)
				if !ok || box.X < 0 || box.Y < 0 || box.X+box.W > width || box.Y+box.H > height {
					t.Fatalf("%q is clipped at the minimum window size: %+v", label, box)
				}
			}
			if !tester.Focused(tx.ServerBack()) {
				t.Fatal("confirmation did not focus the edit action")
			}
			tester.Key(0, ui.KeyEnter)
			if flow.status.Peek().profile != nil || !tester.Focused(tx.ServerOriginLabel()) {
				t.Fatal("keyboard editing did not restore address focus")
			}
		})
	}
}

func TestServerFormSelectsNewOriginAfterDeepLinkPrefill(t *testing.T) {
	previousLocale := desktopCurrentLocale
	t.Cleanup(func() { desktopCurrentLocale = previousLocale })
	desktopCurrentLocale = func() string { return "en-US" }
	flow := &serverConnectionFlow{
		origin: ui.NewSignal("https://previous.example.test"),
		status: ui.NewSignal(serverConnectionStatus{}),
	}
	tester := ui.NewTester(flow.view, 560, 430)
	t.Cleanup(tester.Close)
	flow.prefill("http://127.0.0.1:1")
	tester.Frame()
	tx := locales.In("en-US")
	if !tester.Focused(tx.ServerOriginLabel()) || !tester.HasText(tx.ServerHTTPWarning()) {
		t.Fatal("the prefilled address field did not receive focus and show the HTTP warning")
	}
	tester.Type("https://replacement.example.test")
	if flow.origin.Peek() != "https://replacement.example.test" || tester.HasText(tx.ServerHTTPWarning()) {
		t.Fatal("typing did not replace the prefilled address and clear the HTTP warning")
	}
}

func TestConfirmedServerChangeClearsLocalSignInAndKeepsHistoryIsolated(t *testing.T) {
	root := t.TempDir()
	oldProfile := testServerProfile("https://old.example.test")
	if err := newServerProfileStore(root).Save(oldProfile); err != nil {
		t.Fatal(err)
	}
	oldServer, _ := oldProfile.ServerURL()
	store := newDesktopCredentialStore(root)
	desktop := &Desktop{
		server:           oldServer,
		serverProfile:    oldProfile,
		desktopLoginPath: oldProfile.DesktopLoginPath,
		dataRoot:         root,
		desktopWorkbench: true,
	}
	desktop.configure(oldProfile, store, root)
	oldSession := desktop.session
	seedRefreshSession(t, oldSession, strings.Repeat("s", 48), time.Now().Add(time.Hour))
	desktop.account.set(accountFixture, time.Now().Add(time.Hour))
	oldLease, _ := desktop.account.lease()
	oldHome := filepath.Join(
		root, localCodexDirectory,
		serverCredentialKey(oldProfile.InstanceID, oldServer, accountFixture),
	)

	newProfile := testServerProfile("https://new.example.test")
	previous, err := desktop.beginServerChange(newProfile)
	if err != nil || previous != oldSession {
		t.Fatalf("could not confirm a new address without signing out first: %v", err)
	}
	if desktop.server == nil || desktop.session == nil || desktop.serverProfile != oldProfile ||
		desktop.desktopLoginPath != oldProfile.DesktopLoginPath {
		t.Fatalf("server change preparation modified the active instance: %+v", desktop.serverProfile)
	}
	if stored, err := newServerProfileStore(root).Load(); err != nil || *stored != oldProfile {
		t.Fatalf("server profile changed before confirmation: %+v, %v", stored, err)
	}
	newServer, _ := newProfile.ServerURL()
	newHome := filepath.Join(
		root, localCodexDirectory,
		serverCredentialKey(newProfile.InstanceID, newServer, accountFixture),
	)
	if oldHome == newHome {
		t.Fatal("different server instances share a Codex home")
	}
	if err := saveServerChange(root, newProfile, previous); err != nil {
		t.Fatal(err)
	}
	if _, err := newDesktopCredentialStore(root).Get(oldSession.secretKey()); !errors.Is(err, errDesktopCredentialNotFound) {
		t.Fatalf("confirmed switch kept the old credential: %v", err)
	}
	if desktop.localCodexLeaseAuthorized(oldLease, true) {
		t.Fatal("confirmed switch kept the old credential or lease usable")
	}
	desktop.deactivateServerForChange()
	if desktop.server != nil || desktop.session != nil || desktop.serverProfile.Origin != "" ||
		desktop.desktopLoginPath != "" || desktop.localCodex.run != nil {
		t.Fatalf("confirmed switch retained the old instance: %+v", desktop.serverProfile)
	}
	if stored, err := newServerProfileStore(root).Load(); err != nil || *stored != newProfile {
		t.Fatalf("confirmed switch lost the new profile: %+v, %v", stored, err)
	}
	desktop.configure(newProfile, newDesktopCredentialStore(root), root)
	desktop.account.set(accountFixture, time.Now().Add(time.Hour))
	if oldSession.active() || desktop.localCodexLeaseAuthorized(oldLease, true) {
		t.Fatal("activating the new server revived a lease from the previous server")
	}
}
