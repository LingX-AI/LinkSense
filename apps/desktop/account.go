package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// The session payload is tiny; never buffer an unbounded API response.
	maxRefreshCaptureBytes = 64 << 10
	// The refresh cookie is issued for 90 days. A server-supplied session
	// expiry beyond this must not extend native trust past the credential.
	maxAccountSessionLifetime = 90 * 24 * time.Hour
)

// workspaceAccount is the process-local identity learned from a native
// refresh. Every online accessor rejects a restored offline identity.
type workspaceAccount struct {
	mu        sync.RWMutex
	id        string
	expiresAt time.Time
	offline   bool
	// generation changes on every invalidation and every new sign-in. A relay
	// started under one generation cannot complete under another, even when the
	// server returns the same account id after a sign-out.
	generation uint64
	// sessionCtx ends when this exact account generation is invalidated or
	// replaced. A same-generation refresh keeps it, so native notification
	// delivery can wait on the session without canceling on every refresh.
	sessionCtx    context.Context
	cancelSession context.CancelFunc
	// accessToken is the short-lived token from the same native refresh that
	// proved this account. It stays in memory for authenticated native calls.
	accessToken   string
	accessExpires time.Time
	// onClear releases local runtimes and notifications that must not outlive
	// this account. It is installed once during startup.
	onClear func()
}

// accountLease pins one relay to the account generation it started under.
// expiresAt lets a relay stop at the same instant the in-memory session ends.
type accountLease struct {
	id         string
	generation uint64
	expiresAt  time.Time
	offline    bool
	// sessionCtx is canceled when the exact account generation ends.
	sessionCtx context.Context
}

func (a *workspaceAccount) set(id string, expiresAt time.Time) {
	a.setForRefresh(id, expiresAt, time.Time{})
}

// setForRefresh records an identity proven by an authenticated native refresh.
// The server-reported session expiry can never outlive the rotated refresh
// credential itself.
func (a *workspaceAccount) setForRefresh(id string, expiresAt, credentialExpiresAt time.Time) {
	a.setForRefreshIf(id, expiresAt, credentialExpiresAt, nil)
}

// setForRefreshIf publishes a refresh proof only if guard still holds under the
// same lifetime write lock that clear() takes. A sign-out that was requested
// while the response body or credential store was blocked therefore cannot be
// repopulated by a late publication: either the guard sees the invalidation, or
// the publication happens first and clear() removes it afterwards. guard runs
// under the account lock and must only read already-synchronized state.
func (a *workspaceAccount) setForRefreshIf(
	id string, expiresAt, credentialExpiresAt time.Time, guard func() bool,
) bool {
	expiresAt = boundedAccountExpiry(time.Now(), expiresAt, credentialExpiresAt)
	return a.setIdentity(id, expiresAt, false, guard)
}

func boundedAccountExpiry(now, expiresAt, credentialExpiresAt time.Time) time.Time {
	if !credentialExpiresAt.IsZero() && credentialExpiresAt.Before(expiresAt) {
		expiresAt = credentialExpiresAt
	}
	if limit := now.Add(maxAccountSessionLifetime); expiresAt.After(limit) {
		return limit
	}
	return expiresAt
}

func (a *workspaceAccount) setIdentity(id string, expiresAt time.Time, offline bool, guard func() bool) bool {
	now := time.Now()
	if !validUUID(id) || !expiresAt.After(now) {
		a.clearIf(false, guard)
		return false
	}
	// Normalize the identity once so every consumer (runtime paths, markers)
	// compares and scopes the same value.
	id = strings.ToLower(id)
	a.mu.Lock()
	if guard != nil && !guard() {
		a.mu.Unlock()
		return false
	}
	// A switch to another account, or a refresh that follows a lifetime that
	// already expired in memory, starts a new session. Relays started under the
	// previous lifetime must be released and cancelled, exactly like sign-out.
	previous := a.id
	expired := previous != "" && !now.Before(a.expiresAt)
	replaced := previous != "" && (previous != id || expired || a.offline != offline)
	if previous == "" || replaced {
		// A new account generation must never reuse the previous session's
		// short-lived access token.
		a.accessToken, a.accessExpires = "", time.Time{}
		a.generation++
		if a.cancelSession != nil {
			a.cancelSession()
		}
		a.sessionCtx, a.cancelSession = context.WithCancel(context.Background())
	}
	a.id, a.expiresAt, a.offline = id, expiresAt, offline
	onClear := a.onClear
	a.mu.Unlock()
	if replaced && onClear != nil {
		onClear()
	}
	return true
}

func (a *workspaceAccount) setOnClear(callback func()) {
	a.mu.Lock()
	a.onClear = callback
	a.mu.Unlock()
}

func (a *workspaceAccount) clear() {
	a.clearIf(false, nil)
}

// An old transport can finish its own credential cleanup after a server
// switch. The account mutation must still belong to the active transport.
func (a *workspaceAccount) clearIf(offlineOnly bool, guard func() bool) {
	a.mu.Lock()
	var onClear func()
	if (!offlineOnly || a.offline) && (guard == nil || guard()) {
		onClear = a.clearLocked()
	}
	a.mu.Unlock()
	if onClear != nil {
		onClear()
	}
}

func (a *workspaceAccount) clearLocked() func() {
	a.id, a.expiresAt, a.offline = "", time.Time{}, false
	a.accessToken, a.accessExpires = "", time.Time{}
	// Invalidate every lease issued to the previous session, including a later
	// sign-in that happens to receive the same account id.
	a.generation++
	if a.cancelSession != nil {
		a.cancelSession()
		a.cancelSession = nil
	}
	a.sessionCtx = nil
	return a.onClear
}

func (a *workspaceAccount) current() (string, bool) {
	lease, ok := a.lease()
	return lease.id, ok
}

func (a *workspaceAccount) lease() (accountLease, bool) {
	return a.localLease(false)
}

func (a *workspaceAccount) localLease(allowOffline bool) (accountLease, bool) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	if a.id == "" || (a.offline && !allowOffline) || !time.Now().Before(a.expiresAt) {
		return accountLease{}, false
	}
	return accountLease{
		id: a.id, generation: a.generation, expiresAt: a.expiresAt, offline: a.offline, sessionCtx: a.sessionCtx,
	}, true
}

func (a *workspaceAccount) matches(lease accountLease) bool {
	return a.matchesLocal(lease, false)
}

func (a *workspaceAccount) matchesLocal(lease accountLease, allowOffline bool) bool {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.matchesLocked(lease, allowOffline)
}

func (a *workspaceAccount) matchesLocked(lease accountLease, allowOffline bool) bool {
	return lease.id != "" && a.id == lease.id && a.generation == lease.generation && a.offline == lease.offline &&
		(allowOffline || !a.offline) &&
		time.Now().Before(a.expiresAt)
}

// setAccessToken binds a short-lived native token to the exact account
// generation the refresh proved. A stale response cannot replace a newer
// session's token.
func (a *workspaceAccount) setAccessToken(lease accountLease, token string, expiresAt time.Time) bool {
	return a.setAccessTokenIf(lease, token, expiresAt, nil)
}

func (a *workspaceAccount) setAccessTokenIf(lease accountLease, token string, expiresAt time.Time, guard func() bool) bool {
	if token == "" || !expiresAt.After(time.Now()) {
		return false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if !a.matchesLocked(lease, false) || (guard != nil && !guard()) {
		return false
	}
	a.accessToken, a.accessExpires = token, expiresAt
	return true
}

func (a *workspaceAccount) currentAccessToken() (string, bool) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	if a.offline || a.accessToken == "" || !time.Now().Before(a.accessExpires) || a.id == "" {
		return "", false
	}
	return a.accessToken, true
}

func (a *workspaceAccount) accessTokenFor(lease accountLease) (string, bool) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	now := time.Now()
	if !a.matchesLocked(lease, false) || !now.Before(a.accessExpires) || a.accessToken == "" {
		return "", false
	}
	return a.accessToken, true
}

func (a *workspaceAccount) currentAccessTokenIdentity() (string, string, bool) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	if a.offline || a.accessToken == "" || !time.Now().Before(a.accessExpires) || a.id == "" {
		return "", "", false
	}
	return a.id, a.accessToken, true
}

// withLease runs fn only while this exact account session is still current and
// holds the read lease until fn returns. It is used at the private pipe's
// admission point so a cleanup frame is written only under a valid lease; the
// callback must stay bounded and must not wait for a reply. Invalidation takes
// the account write lock before releasing relays, so admission and clear/change
// are ordered without holding the account lock across a relay.
func (a *workspaceAccount) withLease(lease accountLease, fn func() error) error {
	return a.withLocalLease(lease, false, fn)
}

func (a *workspaceAccount) withLocalLease(lease accountLease, allowOffline bool, fn func() error) error {
	a.mu.RLock()
	defer a.mu.RUnlock()
	if !a.matchesLocked(lease, allowOffline) {
		return errAccountRequired
	}
	return fn()
}

type refreshSessionEnvelope struct {
	Success bool `json:"success"`
	Data    struct {
		User struct {
			ID string `json:"id"`
		} `json:"user"`
		AccessToken             string `json:"access_token"`
		AccessTokenExpiresAt    string `json:"access_token_expires_at"`
		RefreshSessionExpiresAt string `json:"refresh_session_expires_at"`
	} `json:"data"`
}

type refreshAccount struct {
	id            string
	expiresAt     time.Time
	accessToken   string
	accessExpires time.Time
}

// readRefreshAccount parses the proof without changing the body the WebView
// receives. The transport publishes it only after persisting the rotation.
func readRefreshAccount(response *http.Response) *refreshAccount {
	if response.Body == nil {
		return nil
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, maxRefreshCaptureBytes+1))
	if err != nil || len(body) > maxRefreshCaptureBytes {
		response.Body = &replayedResponseBody{
			Reader: io.MultiReader(bytes.NewReader(body), response.Body),
			closer: response.Body,
		}
		return nil
	}
	_ = response.Body.Close()
	response.Body = io.NopCloser(bytes.NewReader(body))
	response.ContentLength = int64(len(body))
	response.Header.Set("Content-Length", strconv.Itoa(len(body)))
	var envelope refreshSessionEnvelope
	if json.Unmarshal(body, &envelope) != nil || !envelope.Success || !validUUID(envelope.Data.User.ID) {
		return nil
	}
	expiresAt, err := time.Parse(time.RFC3339Nano, envelope.Data.RefreshSessionExpiresAt)
	if err != nil || !expiresAt.After(time.Now()) {
		return nil
	}
	accessExpires, _ := time.Parse(time.RFC3339Nano, envelope.Data.AccessTokenExpiresAt)
	return &refreshAccount{
		id: strings.ToLower(envelope.Data.User.ID), expiresAt: expiresAt,
		accessToken: envelope.Data.AccessToken, accessExpires: accessExpires,
	}
}

type replayedResponseBody struct {
	io.Reader
	closer io.Closer
}

func (body *replayedResponseBody) Close() error {
	return body.closer.Close()
}

// errAccountRequired is returned when no verified account is available. It is
// deliberately the same code the login and local relay paths already use.
var errAccountRequired = errors.New("AUTH_REQUIRED")

// A refresh without a verifiable, successful native response leaves no
// account to act on. The returned lease must still match after every relay so
// a switch, expiry, or same-id sign-in cannot carry a result across sessions.
func requireAccount(account *workspaceAccount) (accountLease, error) {
	if account == nil {
		return accountLease{}, errAccountRequired
	}
	lease, ok := account.lease()
	if !ok || !validUUID(lease.id) {
		return accountLease{}, errAccountRequired
	}
	return lease, nil
}
