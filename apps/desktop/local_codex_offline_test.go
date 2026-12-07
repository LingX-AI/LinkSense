package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

var offlineCredentialStores sync.Map

type deleteFailCredentialStore struct {
	credentialStore
}

func (deleteFailCredentialStore) Delete(string) error {
	return errors.New("fixture delete failure")
}

func offlineAccountFixture(t *testing.T) (transport *sessionTransport, root string) {
	t.Helper()
	root = t.TempDir()
	server, err := url.Parse("http://127.0.0.1:54001")
	if err != nil {
		t.Fatal(err)
	}
	transport = newOfflineAccountFixtureTransport(server, root, &workspaceAccount{})
	seedRefreshSession(t, transport, "legacy-fixture-refresh", time.Now().Add(72*time.Hour))
	return transport, root
}

func newOfflineAccountFixtureTransport(server *url.URL, root string, account *workspaceAccount) *sessionTransport {
	stored, _ := offlineCredentialStores.LoadOrStore(root, &memoryCredentialStore{})
	instanceID := testServerProfile(server.String()).InstanceID
	return &sessionTransport{
		server: server, instanceID: instanceID, store: stored.(*memoryCredentialStore),
		account: account, offlineEnabled: true,
		signedOutPath: filepath.Join(
			root, "sessions", serverCredentialKey(instanceID, server, "refresh")+".signed-out",
		),
	}
}

func verifyOfflineAccountFixture(t *testing.T, transport *sessionTransport, owner string, lifetime time.Duration) {
	t.Helper()
	transport.base = roundTripperFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusOK,
			Header: http.Header{
				desktopProtocolHeader: {desktopProtocolVersion},
				"Set-Cookie":          {rotationCookie("rotated-fixture-refresh", int(lifetime.Seconds()))},
			},
			Body: io.NopCloser(strings.NewReader(refreshSessionBody(owner, time.Now().Add(72*time.Hour)))),
		}, nil
	})
	runOfflineFixtureRefresh(t, transport)
}

func runOfflineFixtureRefresh(t *testing.T, transport *sessionTransport) {
	t.Helper()
	request, err := nativeRefreshRequest(t.Context(), transport.server)
	if err != nil {
		t.Fatal(err)
	}
	response, err := transport.RoundTrip(request)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
}

func offlineProbeFixture(status int) roundTripperFunc {
	return func(*http.Request) (*http.Response, error) {
		if status == 0 {
			return nil, errors.New("fixture transport unavailable")
		}
		header := http.Header{}
		if status < 500 {
			header.Set(desktopProtocolHeader, desktopProtocolVersion)
		}
		return &http.Response{
			StatusCode: status,
			Header:     header,
			Body:       io.NopCloser(strings.NewReader(`{"success":false}`)),
		}, nil
	}
}

func requireOfflineFixtureLease(t *testing.T, transport *sessionTransport) accountLease {
	t.Helper()
	lease := transport.probeLocalCodexOfflineAccount(t.Context())
	if lease.id != accountFixture || !lease.offline || !lease.expiresAt.After(time.Now()) ||
		!transport.account.matchesLocal(lease, true) || transport.account.matches(lease) {
		t.Fatal("the probe did not restore the verified account with local-only authority")
	}
	if _, ok := transport.account.currentAccessToken(); ok {
		t.Fatal("restored offline history carried an online credential")
	}
	if _, ok := transport.account.current(); ok {
		t.Fatal("restored offline history granted online account access")
	}
	return lease
}

func requireNoOfflineFixtureLease(t *testing.T, transport *sessionTransport) {
	t.Helper()
	if lease := transport.probeLocalCodexOfflineAccount(t.Context()); lease.id != "" {
		t.Fatal("an unverified credential restored local history")
	}
	if lease, ok := transport.account.localLease(true); ok && lease.offline {
		t.Fatal("the invalid credential kept a usable offline lease")
	}
}

func TestLocalCodexOfflineColdRestartUsesOnlyThePersistedVerifiedAccount(t *testing.T) {
	transport, root := offlineAccountFixture(t)
	transport.base = offlineProbeFixture(0)
	requireNoOfflineFixtureLease(t, transport)
	before := time.Now()
	verifyOfflineAccountFixture(t, transport, accountFixture, 72*time.Hour)
	for _, status := range []int{0, http.StatusServiceUnavailable} {
		t.Run(strconv.Itoa(status), func(t *testing.T) {
			reopened := newOfflineAccountFixtureTransport(transport.server, root, &workspaceAccount{})
			reopened.base = roundTripperFunc(func(r *http.Request) (*http.Response, error) {
				cookie, err := r.Cookie(refreshCookieName)
				deadline, hasDeadline := r.Context().Deadline()
				if err != nil || cookie.Value != "rotated-fixture-refresh" ||
					r.URL.Path != refreshSessionPath || r.Method != http.MethodPost ||
					!hasDeadline || time.Until(deadline) > localCodexOfflineProbeTimeout {
					t.Error("the offline probe must send the rotated native credential with a bounded refresh")
				}
				return offlineProbeFixture(status)(r)
			})
			lease := requireOfflineFixtureLease(t, reopened)
			if lease.expiresAt.Before(before.Add(localCodexOfflineLifetime)) ||
				lease.expiresAt.After(time.Now().Add(localCodexOfflineLifetime)) {
				t.Fatal("the offline lease was not limited to 24 hours from verification")
			}
		})
	}
}

func TestLocalCodexOfflineRejectsInvalidProofs(t *testing.T) {
	cases := map[string]func(*sessionTransport, *storedRefreshSession){
		"malformed": func(_ *sessionTransport, session *storedRefreshSession) {
			session.Offline = json.RawMessage(`"unexpected"`)
		},
		"expired": func(transport *sessionTransport, session *storedRefreshSession) {
			past := time.Now().Add(-25 * time.Hour)
			session.Offline = transport.verifiedOfflineAccount(past, *session, &refreshAccount{
				id: accountFixture, expiresAt: past.Add(time.Hour),
			})
		},
		"credential replaced": func(_ *sessionTransport, session *storedRefreshSession) {
			session.Token = "different-fixture-refresh"
		},
		"origin changed": func(transport *sessionTransport, _ *storedRefreshSession) {
			other := *transport.server
			other.Host = "127.0.0.1:54002"
			transport.server = &other
		},
	}
	for name, alter := range cases {
		t.Run(name, func(t *testing.T) {
			transport, root := offlineAccountFixture(t)
			verifyOfflineAccountFixture(t, transport, accountFixture, time.Hour)
			var record storedRefreshSession
			data, err := transport.store.Get(transport.secretKey())
			if err != nil || json.Unmarshal(data, &record) != nil || len(record.Offline) == 0 {
				t.Fatal("missing valid setup proof")
			}
			alter(transport, &record)
			data, err = json.Marshal(record)
			if err != nil {
				t.Fatal(err)
			}
			if err := transport.store.Set(transport.secretKey(), data); err != nil {
				t.Fatal(err)
			}
			reopened := newOfflineAccountFixtureTransport(transport.server, root, &workspaceAccount{})
			reopened.base = offlineProbeFixture(0)
			requireNoOfflineFixtureLease(t, reopened)
		})
	}
}

func TestLocalCodexOfflineDowngradeAndReconnectReplaceAuthority(t *testing.T) {
	transport, _ := offlineAccountFixture(t)
	verifyOfflineAccountFixture(t, transport, accountFixture, time.Hour)
	desktop := &Desktop{server: transport.server, session: transport}
	transport.account = &desktop.account
	verifyOfflineAccountFixture(t, transport, accountFixture, time.Hour)
	desktop.account.setOnClear(desktop.cancelInvalidLocalCodex)
	online, ok := desktop.account.lease()
	if !ok {
		t.Fatal("the online fixture has no account")
	}
	runCtx, cancel := context.WithCancel(online.sessionCtx)
	defer cancel()
	desktop.localCodex.run = &desktopLocalCodexRun{lease: online, ctx: runCtx, cancel: cancel}
	transport.base = offlineProbeFixture(http.StatusBadGateway)
	offline := requireOfflineFixtureLease(t, transport)
	if runCtx.Err() == nil || desktop.account.matches(online) || offline.generation == online.generation {
		t.Fatal("the outage left the online runtime or its authority alive")
	}
	if relay, err := desktop.startLocalCodexRelay(t.Context(), offline); err != errAccountRequired {
		if relay != nil {
			relay.close()
		}
		t.Fatalf("offline lease could create a model relay: %v", err)
	}
	verifyOfflineAccountFixture(t, transport, accountFixture, time.Hour)
	reconnected, ok := desktop.account.lease()
	if !ok || reconnected.offline || reconnected.generation == offline.generation ||
		offline.sessionCtx.Err() == nil || desktop.account.matchesLocal(offline, true) {
		t.Fatal("reconnect kept the earlier offline lease or runtime")
	}
}

func TestLocalCodexOfflineRevokedOrMalformedRefreshCannotRestoreOnTheNextOutage(t *testing.T) {
	for _, status := range []int{http.StatusUnauthorized, http.StatusForbidden, http.StatusOK} {
		t.Run(strconv.Itoa(status), func(t *testing.T) {
			transport, root := offlineAccountFixture(t)
			verifyOfflineAccountFixture(t, transport, accountFixture, time.Hour)
			transport.base = offlineProbeFixture(0)
			lease := requireOfflineFixtureLease(t, transport)
			transport.base = offlineProbeFixture(status)
			requireNoOfflineFixtureLease(t, transport)
			if transport.account.matchesLocal(lease, true) || lease.sessionCtx.Err() == nil {
				t.Fatal("the rejected online refresh kept the previous offline authority")
			}
			reopened := newOfflineAccountFixtureTransport(transport.server, root, &workspaceAccount{})
			reopened.base = offlineProbeFixture(http.StatusServiceUnavailable)
			requireNoOfflineFixtureLease(t, reopened)
		})
	}
}

func TestLocalCodexOfflineSignOutWinsAgainstPendingProbeAndFailedDeletion(t *testing.T) {
	transport, root := offlineAccountFixture(t)
	verifyOfflineAccountFixture(t, transport, accountFixture, time.Hour)
	transport.store = deleteFailCredentialStore{credentialStore: transport.store}
	started, release := make(chan struct{}), make(chan struct{})
	transport.base = roundTripperFunc(func(r *http.Request) (*http.Response, error) {
		close(started)
		select {
		case <-release:
		case <-r.Context().Done():
		}
		return offlineProbeFixture(0)(r)
	})
	result := make(chan accountLease, 1)
	go func() { result <- transport.probeLocalCodexOfflineAccount(t.Context()) }()
	<-started
	transport.requestSignOut()
	close(release)
	if lease := <-result; lease.id != "" {
		t.Fatal("a probe completed across sign-out")
	}
	if err := transport.clearSession(); err == nil {
		t.Fatal("the fixture did not block deletion")
	}
	if _, ok := transport.account.localLease(true); ok {
		t.Fatal("sign-out left a live account")
	}
	reopened := newOfflineAccountFixtureTransport(transport.server, root, &workspaceAccount{})
	if _, err := reopened.store.Get(reopened.secretKey()); err != nil {
		t.Fatal("the test credential should have survived the failed deletion")
	}
	reopened.base = roundTripperFunc(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Cookie") != "" {
			t.Error("a credential survived its signed-out marker")
		}
		return offlineProbeFixture(http.StatusServiceUnavailable)(r)
	})
	requireNoOfflineFixtureLease(t, reopened)
}
