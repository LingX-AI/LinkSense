package main

import (
	"context"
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
)

type testManagedServerProfileSource struct {
	profile *ServerProfile
	err     error
}

func (s testManagedServerProfileSource) Load() (*ServerProfile, error) {
	return s.profile, s.err
}

func testServerProfile(origin string) ServerProfile {
	server, _ := url.Parse(origin)
	profile := fixedServerProfile(server)
	profile.DisplayName = "Fixture LinkSense"
	return profile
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

	desktopServerURL = "https://fixed.example.test"
	selected, err := resolveStartupServer(root, false, testManagedServerProfileSource{profile: &managed})
	if err != nil || !selected.Fixed || selected.Profile.Origin != "https://fixed.example.test" {
		t.Fatalf("fixed selection = %+v, %v", selected, err)
	}

	desktopServerURL = ""
	selected, err = resolveStartupServer(root, false, testManagedServerProfileSource{profile: &managed})
	if err != nil || selected.Fixed || selected.Profile.Origin != managed.Origin {
		t.Fatalf("managed selection = %+v, %v", selected, err)
	}

	selected, err = resolveStartupServer(root, false, emptyManagedServerProfileSource{})
	if err != nil || selected.Fixed || selected.Profile.Origin != saved.Origin {
		t.Fatalf("saved selection = %+v, %v", selected, err)
	}

	if err := newServerProfileStore(root).Delete(); err != nil {
		t.Fatal(err)
	}
	selected, err = resolveStartupServer(root, false, emptyManagedServerProfileSource{})
	if err != nil || selected.Profile != nil || selected.Fixed {
		t.Fatalf("unconfigured universal package = %+v, %v", selected, err)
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
	if _, err := resolveStartupServer(root, false, testManagedServerProfileSource{err: expected}); !errors.Is(err, expected) {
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

	flow := &serverConnectionFlow{
		origin: "https://old.example.test",
		profile: func() *ServerProfile {
			profile := testServerProfile("https://old.example.test")
			return &profile
		}(),
		errorCode:       "DESKTOP_SERVER_VERIFICATION_FAILED",
		requiredVersion: "9.9.9",
		verifying:       true,
		httpConfirmed:   true,
		generation:      4,
	}
	flow.prefill(origin.String())
	if flow.origin != "https://example.com" || flow.profile != nil || flow.errorCode != "" ||
		flow.requiredVersion != "" || flow.verifying || flow.httpConfirmed || flow.generation != 5 {
		t.Fatalf("prefilled flow = %+v", flow)
	}
}

func TestServerChangeClearsTheActiveInstanceBeforeAnotherCanStart(t *testing.T) {
	root := t.TempDir()
	oldProfile := testServerProfile("https://old.example.test")
	if err := newServerProfileStore(root).Save(oldProfile); err != nil {
		t.Fatal(err)
	}
	oldServer, _ := oldProfile.ServerURL()
	store := &memoryCredentialStore{}
	desktop := &Desktop{
		server:           oldServer,
		serverProfile:    oldProfile,
		desktopLoginPath: oldProfile.DesktopLoginPath,
		dataRoot:         root,
		desktopWorkbench: true,
	}
	desktop.configure(oldServer, store, root)
	desktop.session.signedOut = true
	desktop.account.set(accountFixture, time.Now().Add(time.Hour))
	oldHome := filepath.Join(root, localCodexDirectory, serverCredentialKey(oldServer, accountFixture))

	if err := desktop.prepareServerChange(); err != nil {
		t.Fatal(err)
	}
	if desktop.server != nil || desktop.session != nil || desktop.serverProfile.Origin != "" ||
		desktop.desktopLoginPath != "" || desktop.localCodex.run != nil {
		t.Fatalf("old instance remained active: %+v", desktop.serverProfile)
	}
	if _, err := newServerProfileStore(root).Load(); !errors.Is(err, errProfileMissing) {
		t.Fatalf("server profile survived the switch: %v", err)
	}
	newProfile := testServerProfile("https://new.example.test")
	newServer, _ := newProfile.ServerURL()
	newHome := filepath.Join(root, localCodexDirectory, serverCredentialKey(newServer, accountFixture))
	if oldHome == newHome {
		t.Fatal("different server instances share a Codex home")
	}
}
