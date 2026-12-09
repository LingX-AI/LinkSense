package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type memoryCredentialStore struct {
	mu     sync.Mutex
	values map[string][]byte
	fail   bool
}

func (s *memoryCredentialStore) Get(key string) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fail {
		return nil, errors.New("test store is locked")
	}
	value, ok := s.values[key]
	if !ok {
		return nil, errDesktopCredentialNotFound
	}
	return value, nil
}
func (s *memoryCredentialStore) Set(key string, value []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fail {
		return errors.New("test store is locked")
	}
	if s.values == nil {
		s.values = map[string][]byte{}
	}
	s.values[key] = value
	return nil
}
func (s *memoryCredentialStore) Delete(key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fail {
		return errors.New("test store is locked")
	}
	delete(s.values, key)
	return nil
}

func TestNativeHTTPWhitelistRejectsOtherServersAndInternalPaths(t *testing.T) {
	server, _ := parseServerURL("https://example.com")
	for _, raw := range []string{
		"https://other.example/api/v1/me", "http://example.com/api/v1/me",
		"https://example.com/internal/events", "https://example.com/api/v1/../internal",
		"https://example.com/api/v1/%2f..%2finternal", "https://example.com/api/v1/%5cinternal",
		"https://example.com/api/v1//me", "https://user@example.com/api/v1/me",
	} {
		request, _ := http.NewRequest(http.MethodGet, raw, nil)
		if allowsAPIRequest(server, request) {
			t.Fatalf("accepted a forbidden native request: %q", raw)
		}
	}
	request, _ := http.NewRequest(http.MethodGet, "https://example.com/api/v1/me", nil)
	if !allowsAPIRequest(server, request) {
		t.Fatal("rejected an ordinary authenticated API request")
	}
	request.Host = "other.example"
	if allowsAPIRequest(server, request) {
		t.Fatal("allowed overriding the API host")
	}
}

func TestRendererHTTPWhitelistAllowsOnlyDesktopEndpoints(t *testing.T) {
	server, _ := parseServerURL("https://example.com")
	const resourceID = "10000000-0000-4000-8000-000000000001"
	const childID = "20000000-0000-4000-8000-000000000002"
	const conversations = "/api/v1/conversations"
	const task = conversations + "/" + resourceID
	allowed := []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/v1/system/bootstrap"},
		{http.MethodGet, "/api/v1/me"},
		{http.MethodGet, "/api/v1/me/model-preference"},
		{http.MethodPut, "/api/v1/me/model-preference"},
		{http.MethodPost, "/api/v1/auth/refresh"},
		{http.MethodPost, "/api/v1/auth/logout"},
		{http.MethodGet, conversations + "?limit=10"},
		{http.MethodPost, conversations},
		{http.MethodGet, task},
		{http.MethodPost, task + "/turns"},
		{http.MethodPost, task + "/turns/" + childID + "/interrupt"},
		{http.MethodPost, task + "/turns/" + childID + "/steer"},
		{http.MethodGet, task + "/events?last_event_id=" + resourceID + "%3A10"},
		{http.MethodGet, task + "/sources"},
		{http.MethodGet, task + "/sensitive-data"},
		{http.MethodGet, task + "/model-preference"},
		{http.MethodPut, task + "/model-preference"},
		{http.MethodGet, task + "/pending-requests"},
		{http.MethodPost, task + "/pending-requests"},
		{http.MethodPut, task + "/pending-requests/order"},
		{http.MethodDelete, task + "/pending-requests/" + childID},
		{http.MethodPost, task + "/pending-requests/" + childID + "/start"},
		{http.MethodPost, task + "/pending-requests/" + childID + "/steer"},
		{http.MethodPost, task + "/pending-requests/" + childID + "/restore-input"},
		{http.MethodPost, task + "/user-input-requests/" + childID + "/respond"},
		{http.MethodPost, task + "/plan-reviews/" + childID + "/actions"},
		{http.MethodGet, task + "/files/" + childID + "/download"},
	}
	for _, test := range allowed {
		request, _ := http.NewRequest(test.method, server.String()+test.path, nil)
		if !allowsRendererAPIRequest(server, request) {
			t.Fatalf("rejected renderer request %s %s", test.method, test.path)
		}
	}

	denied := []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/v1/system/bootstrap"},
		{http.MethodPatch, "/api/v1/me"},
		{http.MethodPost, "/api/v1/me/model-preference"},
		{http.MethodGet, "/api/v1/auth/refresh"},
		{http.MethodGet, "/api/v1/me/personalization"},
		{http.MethodGet, conversations + "/"},
		{http.MethodGet, conversations + "/artifacts"},
		{http.MethodGet, conversations + "/%31" + resourceID[1:]},
		{http.MethodGet, conversations + "/10000000-0000-0000-8000-000000000001"},
		{http.MethodGet, task + "/events%2Fhistory"},
		{http.MethodGet, task + "/events/history"},
		{http.MethodHead, task + "/events"},
		{http.MethodPost, task + "/events"},
		{http.MethodDelete, task},
		{http.MethodPost, task + "/share"},
		{http.MethodGet, task + "/browser"},
		{http.MethodPost, task + "/turns/not-a-turn/interrupt"},
		{http.MethodPut, task + "/sensitive-data"},
		{http.MethodPatch, task + "/sensitive-data"},
		{http.MethodPost, task + "/pending-requests/order"},
		{http.MethodDelete, task + "/pending-requests/order"},
		{http.MethodPatch, task + "/pending-requests/" + childID},
		{http.MethodPost, task + "/pending-requests/" + childID + "/retry"},
		{http.MethodGet, task + "/files/file-1/download"},
		{http.MethodGet, task + "/files/" + childID + "/content"},
		{http.MethodPost, task + "/files/" + childID + "/download"},
		{http.MethodDelete, "/api/v1/files/file-1"},
		{http.MethodGet, "/api/v1/admin/users"},
		{http.MethodPost, "/api/v1/desktop/devices/pair"},
		{http.MethodPost, "/api/v1/auth/desktop/authorize"},
		{http.MethodPost, desktopLoginExchangePath},
		{http.MethodDelete, "/api/v1/auth/logout"},
	}
	for _, test := range denied {
		request, _ := http.NewRequest(test.method, server.String()+test.path, nil)
		if allowsRendererAPIRequest(server, request) {
			t.Fatalf("accepted renderer request %s %s", test.method, test.path)
		}
	}
}

func TestRendererTransportStreamsCloudEventsWithReplayCursor(t *testing.T) {
	const id = "10000000-0000-4000-8000-000000000001"
	const cursor = id + ":10"
	const event = "id: " + id + ":11\ndata: ready\n\n"
	closed := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Last-Event-ID") != cursor || r.URL.Query().Get("last_event_id") != cursor {
			t.Error("Cloud conversation replay cursor was lost")
		}
		if r.Header.Get("Authorization") != "Bearer test-access" || r.Header.Get("Cookie") != "" {
			t.Error("Cloud request did not receive Bearer-only authentication")
		}
		if r.Header.Get(desktopProtocolHeader) != desktopProtocolVersion {
			t.Error("Cloud request did not negotiate Desktop protocol")
		}
		w.Header().Set(desktopProtocolHeader, desktopProtocolVersion)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, event)
		w.(http.Flusher).Flush()
		<-r.Context().Done()
		close(closed)
	}))
	defer server.Close()
	desktop := &Desktop{}
	desktop.configure(testServerProfile(server.URL), &memoryCredentialStore{}, t.TempDir())
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, server.URL+"/api/v1/conversations/"+id+"/events?last_event_id="+url.QueryEscape(cursor), nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Last-Event-ID", cursor)
	request.Header.Set("Authorization", "Bearer test-access")
	request.AddCookie(&http.Cookie{Name: refreshCookieName, Value: "test-refresh"})
	response, err := desktop.session.roundTripRenderer(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	data := make([]byte, len(event))
	if _, err := io.ReadFull(response.Body, data); err != nil || string(data) != event || !hasDesktopProtocolVersion(response.Header) {
		t.Fatalf("Cloud replay did not stream with the negotiated protocol: %v", err)
	}
	cancel()
	select {
	case <-closed:
	case <-time.After(5 * time.Second):
		t.Fatal("canceling the renderer request did not close its Cloud stream")
	}
}

func TestRendererTransportOwnsDesktopProtocolHeaders(t *testing.T) {
	var protocol, build, fetchSite string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		protocol = r.Header.Get(desktopProtocolHeader)
		build = r.Header.Get("X-Linksense-Client-Build")
		fetchSite = r.Header.Get("Sec-Fetch-Site")
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	desktop := &Desktop{}
	desktop.configure(testServerProfile(server.URL), &memoryCredentialStore{}, t.TempDir())
	request, _ := http.NewRequest(http.MethodGet, server.URL+"/api/v1/system/bootstrap", nil)
	request.Header.Set(desktopProtocolHeader, "2")
	request.Header.Set("X-Linksense-Client-Build", strings.Repeat("b", 64))
	request.Header.Set("Sec-Fetch-Site", "cross-site")
	response, err := desktop.session.roundTripRenderer(request)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if protocol != desktopProtocolVersion || build != desktopClientBuild || fetchSite != "" {
		t.Fatalf("native protocol or fetch metadata did not replace the renderer headers")
	}
	if request.Header.Get(desktopProtocolHeader) != "2" ||
		request.Header.Get("X-Linksense-Client-Build") != strings.Repeat("b", 64) ||
		request.Header.Get("Sec-Fetch-Site") != "cross-site" {
		t.Fatal("configured transport mutated the renderer request")
	}
}

func TestNativeRefreshRejectsUnnegotiatedResponsesWithoutChangingCredentials(t *testing.T) {
	for _, test := range []struct {
		name     string
		status   int
		versions []string
	}{
		{name: "missing", status: http.StatusOK},
		{name: "incompatible", status: http.StatusOK, versions: []string{"2"}},
		{name: "duplicate", status: http.StatusOK, versions: []string{"1", "2"}},
		{name: "unnegotiated denial", status: http.StatusUnauthorized},
		{name: "incompatible outage", status: http.StatusServiceUnavailable, versions: []string{"2"}},
	} {
		t.Run(test.name, func(t *testing.T) {
			transport, _ := accountFixtureTransport(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get(desktopProtocolHeader) != desktopProtocolVersion {
					t.Error("the native refresh omitted its protocol")
				}
				w.Header().Del(desktopProtocolHeader)
				for _, version := range test.versions {
					w.Header().Add(desktopProtocolHeader, version)
				}
				w.Header().Set("Set-Cookie", rotationCookie("unnegotiated-rotation", 3600))
				w.WriteHeader(test.status)
				_, _ = io.WriteString(w, refreshSessionBody(accountFixture, time.Now().Add(time.Hour)))
			})
			desktop := &Desktop{server: transport.server, session: transport}
			transport.account = &desktop.account
			desktop.account.set(accountFixture, time.Now().Add(time.Hour))
			before, err := transport.store.Get(transport.secretKey())
			if err != nil {
				t.Fatal(err)
			}
			err = transport.refreshNativeAccount(t.Context())
			if err == nil || err.Error() != "DESKTOP_UPDATE_REQUIRED" {
				t.Fatalf("incompatible native refresh: %v", err)
			}
			if _, ok := desktop.account.current(); ok {
				t.Fatal("the response published an account without negotiating the Desktop protocol")
			}
			after, err := transport.store.Get(transport.secretKey())
			if err != nil || string(after) != string(before) {
				t.Fatal("the response changed the secure credential without negotiating the Desktop protocol")
			}
		})
	}
}

func TestSavedDesktopProfileVerifiesInstanceBeforeUsingCredentials(t *testing.T) {
	for _, scenario := range []struct {
		name     string
		change   func(*ServerProfile)
		outage   bool
		wantCode string
	}{
		{name: "same instance"},
		{
			name: "replacement at the same address",
			change: func(profile *ServerProfile) {
				profile.InstanceID = strings.Repeat("b", 64)
			},
			wantCode: "DESKTOP_SERVER_PROFILE_INVALID",
		},
		{
			name: "higher live minimum version",
			change: func(profile *ServerProfile) {
				profile.MinimumDesktopVersion = "2.0.0"
			},
			wantCode: "DESKTOP_UPDATE_REQUIRED",
		},
		{name: "offline retains read-only history", outage: true},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			const currentVersion = "1.0.0"
			var profile ServerProfile
			var authRequests int
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case desktopInstancePath:
					if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
						t.Error("instance verification disclosed authentication")
					}
					if scenario.outage {
						w.WriteHeader(http.StatusServiceUnavailable)
						return
					}
					live := profile
					if scenario.change != nil {
						scenario.change(&live)
					}
					writeTestInstanceDescriptor(w, live)
				case refreshSessionPath:
					authRequests++
					w.Header().Set(desktopProtocolHeader, desktopProtocolVersion)
					w.Header().Set("Set-Cookie", rotationCookie("fixture-rotated", 3600))
					_, _ = io.WriteString(w, refreshSessionBody(accountFixture, time.Now().Add(time.Hour)))
				default:
					t.Errorf("unexpected request %s", r.URL.Path)
					w.WriteHeader(http.StatusNotFound)
				}
			}))
			defer server.Close()
			profile = testServerProfile(server.URL)
			root := t.TempDir()
			store := newDesktopCredentialStore(root)
			d := &Desktop{desktopWorkbench: true}
			d.configure(profile, store, root)
			session := d.session
			session.appVersion = currentVersion
			saved := storedRefreshSession{Token: "fixture-saved-refresh", ExpiresAt: time.Now().Add(time.Hour)}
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
			if scenario.outage {
				lease := session.probeLocalCodexOfflineAccount(t.Context())
				if !lease.offline || lease.id != accountFixture || authRequests != 0 {
					t.Fatalf("offline recovery did not remain local: offline=%v requests=%d", lease.offline, authRequests)
				}
				return
			}
			err = session.refreshNativeAccount(t.Context())
			if scenario.wantCode == "" {
				if err != nil || authRequests != 1 {
					t.Fatalf("same instance refresh failed: %v, requests=%d", err, authRequests)
				}
				return
			}
			if err == nil || err.Error() != scenario.wantCode || authRequests != 0 {
				t.Fatalf("incompatible instance reached authentication: %v, requests=%d", err, authRequests)
			}
			after, err := store.Get(session.secretKey())
			if err != nil || string(raw) != string(after) || session.probeLocalCodexOfflineAccount(t.Context()).id != "" {
				t.Fatal("incompatible server changed credentials or granted offline history")
			}
		})
	}
}

func TestDefaultPortNormalizationKeepsNativeAdmissionAndExistingCredentialKey(t *testing.T) {
	for _, origin := range []string{"https://example.com:443", "http://localhost:80"} {
		server, err := parseServerURL(origin)
		if err != nil {
			t.Fatal(err)
		}
		canonical := *server
		canonical.Host = canonical.Hostname()
		request, _ := http.NewRequest(http.MethodGet, canonical.String()+"/api/v1/system/bootstrap", nil)
		if !allowsAPIRequest(server, request) {
			t.Fatal("the packaged default port rejected a URL normalized by the Web frontend")
		}
		instanceID := testServerProfile(server.String()).InstanceID
		if serverCredentialKey(instanceID, server, "refresh") == serverCredentialKey(instanceID, &canonical, "refresh") {
			t.Fatal("pre-change credential identities were silently normalized")
		}
		request.URL.Host += ":444"
		request.Host = request.URL.Host
		if allowsAPIRequest(server, request) {
			t.Fatal("effective-port admission allowed a different service")
		}
	}
}

func TestRefreshSessionRotatesInNativeStoreAndNeverReachesOtherRoutes(t *testing.T) {
	token := strings.Repeat("a", 64)
	var received string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		received = r.Header.Get("Cookie")
		if r.Header.Get("Origin") != "" || r.Header.Get("Referer") != "" {
			t.Error("webview origin reached the API")
		}
		if r.URL.Path == "/api/v1/auth/login" {
			http.SetCookie(w, &http.Cookie{
				Name: refreshCookieName, Value: token, Path: "/api/v1/auth",
				HttpOnly: true, MaxAge: 3600,
			})
		}
		if r.URL.Path == refreshSessionPath || r.URL.Path == "/api/v1/auth/logout" {
			w.Header().Set(desktopProtocolHeader, desktopProtocolVersion)
		}
		if r.URL.Path == "/api/v1/auth/logout" {
			http.SetCookie(w, &http.Cookie{Name: refreshCookieName, Path: "/api/v1/auth", MaxAge: -1})
		}
		_, _ = io.WriteString(w, "{}")
	}))
	defer server.Close()
	origin, _ := url.Parse(server.URL)
	store := &memoryCredentialStore{}
	client := newDesktopHTTPClient(origin, testServerProfile(origin.String()).InstanceID, store)
	for _, route := range []string{"login", "refresh", "../me", "logout", "refresh"} {
		target := "/api/v1/auth/" + route
		if route == "../me" {
			target = "/api/v1/me"
		}
		request, _ := http.NewRequest(http.MethodPost, server.URL+target, nil)
		request.Header.Set("Cookie", "linksense_refresh=page-supplied")
		request.Header.Set("Origin", "mygo://localhost")
		response, err := client.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		if response.Header.Get("Set-Cookie") != "" {
			t.Fatal("refresh cookie was exposed to the WebView")
		}
		if route == "logout" || route == "refresh" && storeHasSession(store) {
			if received != refreshCookieName+"="+token {
				t.Fatal("native refresh credential was not restored")
			}
		} else if received != "" {
			t.Fatal("a refresh credential escaped its authentication scope")
		}
	}
}

func storeHasSession(store *memoryCredentialStore) bool {
	store.mu.Lock()
	defer store.mu.Unlock()
	return len(store.values) > 0
}

func TestLockedCredentialStorePreventsAuthenticationRequest(t *testing.T) {
	called := false
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { called = true }))
	defer server.Close()
	origin, _ := url.Parse(server.URL)
	client := newDesktopHTTPClient(
		origin, testServerProfile(origin.String()).InstanceID, &memoryCredentialStore{fail: true},
	)
	if _, err := client.Post(server.URL+"/api/v1/auth/refresh", "application/json", nil); err == nil {
		t.Fatal("authentication proceeded without secure credential storage")
	}
	if called {
		t.Fatal("authentication request escaped before checking the credential store")
	}
}

func TestNativeHTTPDoesNotFollowRedirectsAndCancelsStreams(t *testing.T) {
	redirectCalls := 0
	streamClosed := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/redirect":
			http.Redirect(w, r, "/api/v1/destination", http.StatusFound)
		case "/api/v1/destination":
			redirectCalls++
		case "/api/v1/events":
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "data: ready\n\n")
			w.(http.Flusher).Flush()
			<-r.Context().Done()
			close(streamClosed)
		}
	}))
	defer server.Close()
	origin, _ := url.Parse(server.URL)
	client := newDesktopHTTPClient(origin, testServerProfile(origin.String()).InstanceID, &memoryCredentialStore{})
	response, err := client.Get(server.URL + "/api/v1/redirect")
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusFound || redirectCalls != 0 {
		t.Fatal("native API client followed a redirect")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	request, _ := http.NewRequestWithContext(ctx, http.MethodGet, server.URL+"/api/v1/events", nil)
	response, err = client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	data := make([]byte, len("data: ready\n\n"))
	if _, err := io.ReadFull(response.Body, data); err != nil || string(data) != "data: ready\n\n" {
		t.Fatal("SSE response did not stream before the connection closed")
	}
	cancel()
	response.Body.Close()
	select {
	case <-streamClosed:
	case <-time.After(5 * time.Second):
		t.Fatal("canceling the client did not close the API stream")
	}
}

func TestExpiredRefreshSessionIsRemovedBeforeRequest(t *testing.T) {
	var received string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		received = r.Header.Get("Cookie")
		w.Header().Set(desktopProtocolHeader, desktopProtocolVersion)
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer server.Close()
	origin, _ := url.Parse(server.URL)
	store := &memoryCredentialStore{}
	transport := &sessionTransport{
		server: origin, instanceID: testServerProfile(origin.String()).InstanceID,
		store: store, base: http.DefaultTransport,
	}
	data, _ := json.Marshal(storedRefreshSession{Token: "expired", ExpiresAt: time.Now().Add(-time.Hour)})
	_ = store.Set(transport.secretKey(), data)
	request, _ := http.NewRequest(http.MethodPost, server.URL+"/api/v1/auth/refresh", nil)
	response, err := transport.RoundTrip(request)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if received != "" || storeHasSession(store) {
		t.Fatal("an expired native refresh session was reused")
	}
}

func TestAuthHeaderTimeoutReleasesTheCredentialLock(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/auth/refresh" {
			<-r.Context().Done()
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	origin, _ := url.Parse(server.URL)
	client := newDesktopHTTPClient(origin, testServerProfile(origin.String()).InstanceID, &memoryCredentialStore{})
	transport := client.Transport.(*sessionTransport)
	transport.base.(*http.Transport).ResponseHeaderTimeout = 20 * time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	request, _ := http.NewRequestWithContext(ctx, http.MethodPost, server.URL+"/api/v1/auth/refresh", nil)
	if _, err := client.Do(request); err == nil {
		t.Fatal("an authentication request without headers did not time out")
	}
	request, _ = http.NewRequestWithContext(ctx, http.MethodPost, server.URL+"/api/v1/auth/logout", nil)
	response, err := client.Do(request)
	if err != nil {
		t.Fatal("a timed-out refresh blocked a later authentication request")
	}
	response.Body.Close()
}

func TestLocalSignOutErasesCredentialsAfterNetworkFailure(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	origin, _ := url.Parse(server.URL)
	server.Close()
	store := &memoryCredentialStore{}
	client := newDesktopHTTPClient(origin, testServerProfile(origin.String()).InstanceID, store)
	transport := client.Transport.(*sessionTransport)
	data, _ := json.Marshal(storedRefreshSession{
		Token: strings.Repeat("a", 64), ExpiresAt: time.Now().Add(time.Hour),
	})
	_ = store.Set(transport.secretKey(), data)
	if _, err := client.Post(server.URL+"/api/v1/auth/logout", "application/json", nil); err == nil {
		t.Fatal("the isolated API should be unreachable")
	}
	if err := transport.clearSession(); err != nil {
		t.Fatal(err)
	}
	if storeHasSession(store) {
		t.Fatal("offline sign-out left a refresh credential to restore next launch")
	}
}

func TestSignOutIntentPreventsRestoringASecretThatTheOSCouldNotDelete(t *testing.T) {
	var cookie string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cookie = r.Header.Get("Cookie")
		w.Header().Set(desktopProtocolHeader, desktopProtocolVersion)
		if r.URL.Path == "/api/v1/auth/login" {
			http.SetCookie(w, &http.Cookie{
				Name: refreshCookieName, Value: strings.Repeat("b", 64),
				Path: "/api/v1/auth", HttpOnly: true, MaxAge: 3600,
			})
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	origin, _ := url.Parse(server.URL)
	store := &memoryCredentialStore{}
	instanceID := testServerProfile(origin.String()).InstanceID
	client := newDesktopHTTPClient(origin, instanceID, store)
	transport := client.Transport.(*sessionTransport)
	transport.signedOutPath = filepath.Join(t.TempDir(), "signed-out")
	data, _ := json.Marshal(storedRefreshSession{
		Token: strings.Repeat("a", 64), ExpiresAt: time.Now().Add(time.Hour),
	})
	_ = store.Set(transport.secretKey(), data)
	store.fail = true
	if transport.clearSession() == nil {
		t.Fatal("failed OS credential deletion was hidden")
	}
	store.fail = false
	restarted := newDesktopHTTPClient(origin, instanceID, store)
	restarted.Transport.(*sessionTransport).signedOutPath = transport.signedOutPath
	response, err := restarted.Post(server.URL+"/api/v1/auth/refresh", "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if cookie != "" {
		t.Fatal("a signed-out native session silently restored a leftover credential")
	}
	response, err = restarted.Post(server.URL+"/api/v1/auth/login", "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if _, err := os.Stat(transport.signedOutPath); !os.IsNotExist(err) {
		t.Fatal("a fresh explicit sign-in did not clear the sign-out marker")
	}
	response, err = restarted.Post(server.URL+"/api/v1/auth/refresh", "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if cookie != refreshCookieName+"="+strings.Repeat("b", 64) {
		t.Fatal("a fresh explicit sign-in could not restore its new credential")
	}
}

func TestSignOutReportsMarkerFailureAndStillErasesTheCredential(t *testing.T) {
	origin, _ := url.Parse("https://example.test")
	store := &memoryCredentialStore{}
	transport := newDesktopHTTPClient(
		origin, testServerProfile(origin.String()).InstanceID, store,
	).Transport.(*sessionTransport)
	blocker := filepath.Join(t.TempDir(), "not-a-directory")
	if err := os.WriteFile(blocker, []byte("occupied"), 0o600); err != nil {
		t.Fatal(err)
	}
	transport.signedOutPath = filepath.Join(blocker, "signed-out")
	_ = store.Set(transport.secretKey(), []byte("existing"))
	if transport.clearSession() == nil {
		t.Fatal("sign-out marker failure was hidden")
	}
	if storeHasSession(store) || !transport.signedOut {
		t.Fatal("marker failure prevented clearing the in-memory and stored session")
	}
}
