package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo/netproxy"
)

const (
	refreshCookieName      = "linksense_refresh"
	refreshSessionPath     = "/api/v1/auth/refresh"
	desktopProtocolHeader  = "X-Linksense-Desktop-Protocol"
	desktopProtocolVersion = "1"
	desktopClientBuild     = "0000000000000000000000000000000000000000000000000000000000000000"
)

var (
	errDesktopAPIUnavailable             = errors.New("DESKTOP_API_UNAVAILABLE")
	errDesktopNetworkUnavailable         = errors.New("NETWORK_UNAVAILABLE")
	errDesktopCredentialStoreUnavailable = errors.New("DESKTOP_CREDENTIAL_STORE_UNAVAILABLE")
)

func setDesktopProtocolHeaders(header http.Header) {
	header.Set(desktopProtocolHeader, desktopProtocolVersion)
	header.Set("X-Linksense-Client-Build", desktopClientBuild)
}

func hasDesktopProtocolVersion(header http.Header) bool {
	versions := header.Values(desktopProtocolHeader)
	return len(versions) == 1 && versions[0] == desktopProtocolVersion
}

func isDesktopAPIOutage(response *http.Response) bool {
	return response.StatusCode >= 500 && response.StatusCode < 600
}

func isUnnegotiatedDesktopResponse(response *http.Response) bool {
	// A gateway can report an outage without reaching the LinkSense API.
	return !hasDesktopProtocolVersion(response.Header) &&
		!(isDesktopAPIOutage(response) && len(response.Header.Values(desktopProtocolHeader)) == 0)
}

type credentialStore interface {
	Get(string) ([]byte, error)
	Set(string, []byte) error
	Delete(string) error
}

type storedRefreshSession struct {
	Token     string          `json:"token"`
	ExpiresAt time.Time       `json:"expiresAt"`
	Offline   json.RawMessage `json:"offline,omitempty"`
}

// The refresh cookie belongs to the native client; the WebView never persists it.
type sessionTransport struct {
	server         *url.URL
	instanceID     string
	appVersion     string
	verifyInstance bool
	store          credentialStore
	base           http.RoundTripper
	account        *workspaceAccount
	offlineEnabled bool
	mu             sync.Mutex
	signedOut      bool
	signedOutPath  string
	// signOutPending is set before sign-out waits for the auth mutex or runtime
	// shutdown, so a queued or in-flight refresh/exchange cannot revive the
	// session. authEpoch increments with each request so a response that
	// started under an older sign-out intent is discarded.
	signOutPending     atomic.Bool
	authEpoch          atomic.Uint64
	profileMu          sync.Mutex
	profileInvalidPath string
	profileInvalid     atomic.Bool
	retired            atomic.Bool
}

func allowsAPIRequest(server *url.URL, request *http.Request) bool {
	u := request.URL
	if u.Scheme != server.Scheme || !strings.EqualFold(u.Hostname(), server.Hostname()) ||
		effectivePort(u) != effectivePort(server) ||
		u.User != nil || u.Fragment != "" || request.Host != u.Host ||
		!strings.HasPrefix(u.Path, "/api/v1/") || path.Clean(u.Path) != u.Path {
		return false
	}
	escaped := strings.ToLower(u.EscapedPath())
	if strings.Contains(escaped, "%2f") || strings.Contains(escaped, "%5c") ||
		strings.Contains(u.Path, "\\") || strings.ContainsRune(u.Path, 0) {
		return false
	}
	switch request.Method {
	case http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
		return true
	default:
		return false
	}
}

func allowsRendererAPIRequest(server *url.URL, request *http.Request) bool {
	if !allowsAPIRequest(server, request) {
		return false
	}
	switch request.URL.Path {
	case "/api/v1/system/bootstrap", "/api/v1/me":
		return request.Method == http.MethodGet
	case "/api/v1/me/model-preference":
		return request.Method == http.MethodGet || request.Method == http.MethodPut
	case refreshSessionPath, "/api/v1/auth/logout":
		return request.Method == http.MethodPost
	}
	if request.URL.EscapedPath() != request.URL.Path {
		return false
	}
	if request.URL.Path == "/api/v1/conversations" {
		return request.Method == http.MethodGet || request.Method == http.MethodPost
	}
	suffix, ok := strings.CutPrefix(request.URL.Path, "/api/v1/conversations/")
	if !ok {
		return false
	}
	segments := strings.Split(suffix, "/")
	if !validConversationAPIID(segments[0]) {
		return false
	}
	switch len(segments) {
	case 1:
		return request.Method == http.MethodGet
	case 2:
		switch segments[1] {
		case "events", "sources", "sensitive-data":
			return request.Method == http.MethodGet
		case "turns":
			return request.Method == http.MethodPost
		case "pending-requests":
			return request.Method == http.MethodGet || request.Method == http.MethodPost
		case "model-preference":
			return request.Method == http.MethodGet || request.Method == http.MethodPut
		}
	case 3:
		if segments[1] == "pending-requests" {
			if segments[2] == "order" {
				return request.Method == http.MethodPut
			}
			return request.Method == http.MethodDelete && validConversationAPIID(segments[2])
		}
	case 4:
		if !validConversationAPIID(segments[2]) {
			return false
		}
		switch segments[1] + "/" + segments[3] {
		case "turns/interrupt", "turns/steer", "user-input-requests/respond", "plan-reviews/actions",
			"pending-requests/start", "pending-requests/steer", "pending-requests/restore-input":
			return request.Method == http.MethodPost
		case "files/download":
			return request.Method == http.MethodGet
		}
	}
	return false
}

func validConversationAPIID(id string) bool {
	// The API uses Zod's RFC UUID validation, including its nil and max values.
	return id == "00000000-0000-0000-0000-000000000000" ||
		id == "ffffffff-ffff-ffff-ffff-ffffffffffff" ||
		(validUUID(id) && id[14] >= '1' && id[14] <= '8' && strings.ContainsRune("89abAB", rune(id[19])))
}

func effectivePort(u *url.URL) string {
	if port := u.Port(); port != "" {
		return port
	}
	if u.Scheme == "https" {
		return "443"
	}
	return "80"
}

func (t *sessionTransport) secretKey() string {
	return serverCredentialKey(t.instanceID, t.server, "refresh")
}

func serverCredentialKey(instanceID string, server *url.URL, purpose string) string {
	hash := sha256.Sum256([]byte(instanceID + "\x00" + server.String()))
	return purpose + "." + hex.EncodeToString(hash[:])
}

func (t *sessionTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	return t.roundTrip(request, nil)
}

func (t *sessionTransport) roundTrip(request *http.Request, offline *accountLease) (*http.Response, error) {
	authEpoch := t.authEpoch.Load()
	if !t.active() || !allowsAPIRequest(t.server, request) {
		return nil, errors.New("DESKTOP_REQUEST_FORBIDDEN")
	}
	authRequest := strings.HasPrefix(request.URL.Path, "/api/v1/auth/")
	refresh := request.URL.Path == refreshSessionPath
	verifyInstance := t.verifyInstance && (authRequest || request.URL.Path == "/api/v1/system/bootstrap")
	if !verifyInstance && t.profileInvalid.Load() {
		return nil, errServerProfileInvalid
	}
	if authRequest {
		// A request that was issued, or is waiting for the auth mutex, while
		// sign-out is pending must not establish or extend a session.
		if t.signOutPending.Load() {
			return nil, errors.New("DESKTOP_REQUEST_FORBIDDEN")
		}
		// Refresh rotation and logout must not race in the native cookie store.
		if offline == nil {
			t.mu.Lock()
		} else if !t.mu.TryLock() {
			// A pending authentication request can still revoke the proof.
			return nil, errors.New("DESKTOP_REQUEST_FORBIDDEN")
		}
		defer t.mu.Unlock()
		if !t.authRequestCurrent(authEpoch) {
			return nil, errors.New("DESKTOP_REQUEST_FORBIDDEN")
		}
	}
	out := request.Clone(request.Context())
	cancel := context.CancelFunc(func() {})
	if authRequest {
		timeout := 30 * time.Second
		if offline != nil {
			timeout = localCodexOfflineProbeTimeout
		}
		ctx, stop := context.WithTimeout(out.Context(), timeout)
		cancel = stop
		out = out.Clone(ctx)
	}
	succeeded := false
	defer func() {
		if !succeeded {
			cancel()
		}
	}()
	out.Header.Del("Cookie")
	out.Header.Del("Origin")
	out.Header.Del("Referer")
	out.Header.Del("Sec-Fetch-Site")
	blocked := false
	sentRefreshCookie := false
	var session storedRefreshSession
	if authRequest {
		var err error
		blocked, err = t.refreshBlocked()
		if err != nil {
			return nil, errDesktopCredentialStoreUnavailable
		}
		var data []byte
		if !blocked {
			data, err = t.store.Get(t.secretKey())
		} else {
			err = errDesktopCredentialNotFound
		}
		if err != nil && !errors.Is(err, errDesktopCredentialNotFound) {
			return nil, errDesktopCredentialStoreUnavailable
		}
		if err == nil {
			if json.Unmarshal(data, &session) != nil || !session.ExpiresAt.After(time.Now()) ||
				!validRefreshCookieValue(session.Token) {
				t.clearAccount()
				if err := t.store.Delete(t.secretKey()); err != nil {
					return nil, errDesktopCredentialStoreUnavailable
				}
			} else {
				out.AddCookie(&http.Cookie{Name: refreshCookieName, Value: session.Token})
				sentRefreshCookie = true
			}
		} else if t.account != nil {
			t.account.clearIf(true, t.active)
		}
	}
	if verifyInstance {
		if err := t.checkServerInstance(out.Context()); err != nil {
			if errors.Is(err, errInstanceDescriptorOffline) {
				if offline != nil && sentRefreshCookie {
					*offline = t.restoreOfflineLease(request.Context(), authEpoch, session)
				}
				return nil, errDesktopAPIUnavailable
			}
			return nil, err
		}
		if !t.active() || (authRequest && !t.authRequestCurrent(authEpoch)) {
			return nil, errors.New("DESKTOP_REQUEST_FORBIDDEN")
		}
	}
	if t.profileInvalid.Load() {
		return nil, errServerProfileInvalid
	}
	response, err := t.base.RoundTrip(out)
	if err != nil {
		if t.profileInvalid.Load() {
			return nil, errServerProfileInvalid
		}
		if offline != nil && sentRefreshCookie {
			*offline = t.restoreOfflineLease(request.Context(), authEpoch, session)
		}
		return nil, errDesktopAPIUnavailable
	}
	// Sign-out can begin while this auth request is on the wire. Discard the
	// response before storing a rotation or establishing a session; the
	// sign-out that is waiting for the auth mutex proceeds next.
	if t.profileInvalid.Load() {
		response.Body.Close()
		return nil, errServerProfileInvalid
	}
	if authRequest && !t.authRequestCurrent(authEpoch) {
		response.Body.Close()
		return nil, errors.New("DESKTOP_REQUEST_FORBIDDEN")
	}
	loginExchange := request.URL.Path == desktopLoginExchangePath
	if loginExchange && (response.StatusCode != http.StatusNoContent ||
		!hasDesktopProtocolVersion(response.Header) || out.Context().Err() != nil) {
		response.Body.Close()
		return nil, errors.New("DESKTOP_LOGIN_FAILED")
	}
	forwardResponse := func() (*http.Response, error) {
		response.Header.Del("Set-Cookie")
		response.Body = &sessionResponseBody{ReadCloser: response.Body, cancel: cancel}
		succeeded = true
		return response, nil
	}
	if (refresh || request.URL.Path == "/api/v1/auth/logout") && isUnnegotiatedDesktopResponse(response) {
		// Preserve the API response for the renderer update notice without
		// trusting session changes from an unnegotiated response.
		t.clearAccount()
		return forwardResponse()
	}
	success := response.StatusCode >= 200 && response.StatusCode < 300
	denied := refresh && (response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden)
	outage := authRequest && isDesktopAPIOutage(response)
	if denied {
		if sentRefreshCookie {
			if err := t.invalidateSessionLocked(); err != nil {
				response.Body.Close()
				return nil, err
			}
		} else {
			t.clearAccount()
		}
	}
	if refresh && outage && offline != nil && sentRefreshCookie {
		*offline = t.restoreOfflineLease(request.Context(), authEpoch, session)
	}
	var proof *refreshAccount
	if refresh && success && t.account != nil && sentRefreshCookie {
		proof = readRefreshAccount(response)
		if !t.authRequestCurrent(authEpoch) {
			response.Body.Close()
			return nil, errors.New("DESKTOP_REQUEST_FORBIDDEN")
		}
	}
	storedSession := false
	deletedRefresh := false
	var rotatedExpiry time.Time
	for _, cookie := range response.Cookies() {
		if !authRequest || denied || outage || cookie.Name != refreshCookieName {
			continue
		}
		if cookie.MaxAge < 0 || (!cookie.Expires.IsZero() && cookie.Expires.Before(time.Now())) {
			err = t.store.Delete(t.secretKey())
			t.clearAccount()
			deletedRefresh = true
			rotatedExpiry = time.Time{}
		} else if cookie.HttpOnly && cookie.Path == "/api/v1/auth" &&
			(cookie.Secure || t.server.Scheme == "http") &&
			(cookie.Domain == "" || strings.EqualFold(cookie.Domain, t.server.Hostname())) {
			if (blocked && refresh) || !validRefreshCookieValue(cookie.Value) {
				continue
			}
			now := time.Now()
			expiry := cookie.Expires
			if cookie.MaxAge > 0 {
				expiry = now.Add(time.Duration(cookie.MaxAge) * time.Second)
			}
			if !expiry.After(now) {
				continue
			}
			replacement := storedRefreshSession{Token: cookie.Value, ExpiresAt: expiry}
			if t.offlineEnabled && proof != nil {
				replacement.Offline = t.verifiedOfflineAccount(now, replacement, proof)
			}
			if err := t.storeRefreshSessionLocked(authEpoch, replacement); err != nil {
				response.Body.Close()
				return nil, err
			}
			rotatedExpiry = expiry
			if err == nil && !refresh {
				if success {
					err = t.allowNewSession()
				} else {
					t.clearAccount()
				}
			}
			if loginExchange && out.Context().Err() != nil {
				response.Body.Close()
				if clearErr := t.invalidateSessionLocked(); clearErr != nil {
					return nil, clearErr
				}
				return nil, errors.New("DESKTOP_LOGIN_CANCELLED")
			}
			storedSession = err == nil
		}
		if err != nil {
			response.Body.Close()
			return nil, errDesktopCredentialStoreUnavailable
		}
	}
	if loginExchange && !storedSession {
		response.Body.Close()
		return nil, errors.New("DESKTOP_LOGIN_FAILED")
	}
	if refresh && t.account != nil && success {
		switch {
		case proof == nil || rotatedExpiry.IsZero():
			t.clearAccount()
			if !deletedRefresh && rotatedExpiry.IsZero() && sentRefreshCookie && len(session.Offline) != 0 {
				// An incomplete success cannot vouch for an older offline proof.
				session.Offline = nil
				if err := t.storeRefreshSessionLocked(authEpoch, session); err != nil {
					response.Body.Close()
					return nil, err
				}
			}
		case !t.account.setForRefreshIf(proof.id, proof.expiresAt, rotatedExpiry, func() bool {
			return t.authRequestCurrent(authEpoch)
		}):
			response.Body.Close()
			return nil, errors.New("DESKTOP_REQUEST_FORBIDDEN")
		default:
			if lease, ok := t.account.lease(); ok {
				t.account.setAccessTokenIf(lease, proof.accessToken, proof.accessExpires, func() bool {
					return t.authRequestCurrent(authEpoch)
				})
			}
		}
	} else if refresh && !denied && !outage && !rotatedExpiry.IsZero() {
		t.clearAccount()
	}
	// A blocked body read or credential-store write can outlive the response
	// checks above. Never return an auth success once sign-out has been
	// requested; the locked clearSession that follows deletes any rotation the
	// unavoidable in-flight I/O already wrote.
	if authRequest && !t.authRequestCurrent(authEpoch) {
		response.Body.Close()
		return nil, errors.New("DESKTOP_REQUEST_FORBIDDEN")
	}
	return forwardResponse()
}

func (t *sessionTransport) checkServerInstance(ctx context.Context) error {
	epoch := t.authEpoch.Load()
	profile, err := discoverServerProfile(ctx, t.server, &http.Client{Transport: t.base}, "")
	if errors.Is(err, errInstanceDescriptorOffline) {
		if t.profileInvalid.Load() {
			return errServerProfileInvalid
		}
		return err
	}
	t.profileMu.Lock()
	defer t.profileMu.Unlock()
	// A descriptor already in flight must not undo a newer instance decision.
	if !t.authRequestCurrent(epoch) {
		if t.profileInvalid.Load() {
			return errServerProfileInvalid
		}
		return errors.New("DESKTOP_REQUEST_FORBIDDEN")
	}
	if err != nil || profile.InstanceID != t.instanceID {
		t.profileInvalid.Store(true)
		t.authEpoch.Add(1)
		persistErr := t.persistProfileRejectionLocked()
		t.clearAccount()
		if persistErr != nil {
			return persistErr
		}
		return errServerProfileInvalid
	}
	_, err = validateServerProfileForVersion(*profile, t.appVersion)
	if err != nil {
		t.clearAccount()
		return err
	}
	if t.profileInvalid.Swap(false) && t.profileInvalidPath != "" {
		_ = os.Remove(t.profileInvalidPath)
	}
	return nil
}

// profileMu serializes rejection with refresh credential writes without
// waiting for an auth request that's still on the network with mu held.
func (t *sessionTransport) persistProfileRejectionLocked() error {
	if t.profileInvalidPath != "" &&
		os.MkdirAll(filepath.Dir(t.profileInvalidPath), 0o700) == nil &&
		os.WriteFile(t.profileInvalidPath, []byte("profile-invalid\n"), 0o600) == nil {
		return nil
	}
	// If a restart cannot see the marker, it must have no old proof to restore.
	if err := t.store.Delete(t.secretKey()); err != nil {
		return errDesktopCredentialStoreUnavailable
	}
	return nil
}

// Caller holds mu. A stale response must not write after rejection deleted its proof.
func (t *sessionTransport) storeRefreshSessionLocked(epoch uint64, session storedRefreshSession) error {
	data, err := json.Marshal(session)
	if err == nil {
		t.profileMu.Lock()
		if t.profileInvalid.Load() {
			t.profileMu.Unlock()
			return errServerProfileInvalid
		}
		if !t.authRequestCurrent(epoch) {
			t.profileMu.Unlock()
			return errors.New("DESKTOP_REQUEST_FORBIDDEN")
		}
		err = t.store.Set(t.secretKey(), data)
		t.profileMu.Unlock()
	}
	if err != nil {
		// The server may already have invalidated the previous token.
		_ = t.invalidateSessionLocked()
		return errDesktopCredentialStoreUnavailable
	}
	return nil
}

func validRefreshCookieValue(value string) bool {
	return value != "" && (&http.Cookie{Name: refreshCookieName, Value: value}).Valid() == nil
}

func (t *sessionTransport) authRequestCurrent(epoch uint64) bool {
	return t.active() && !t.signOutPending.Load() && t.authEpoch.Load() == epoch
}

func (t *sessionTransport) active() bool {
	return !t.retired.Load()
}

type sessionResponseBody struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (body *sessionResponseBody) Close() error {
	defer body.cancel()
	return body.ReadCloser.Close()
}

func newDesktopHTTPClient(server *url.URL, instanceID string, store credentialStore) *http.Client {
	base := netproxy.Transport().Clone()
	base.ResponseHeaderTimeout = 30 * time.Second
	base.TLSHandshakeTimeout = 10 * time.Second
	return &http.Client{
		Transport: &sessionTransport{server: server, instanceID: instanceID, store: store, base: base},
		// API redirects are returned to the UI, never followed with credentials.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

func (d *Desktop) ensureAccessToken(ctx context.Context, lease accountLease) (string, error) {
	session := d.localCodexSession(lease, false)
	if session == nil {
		return "", errAccountRequired
	}
	if token, ok := d.account.accessTokenFor(lease); ok {
		return token, nil
	}
	if err := session.refreshNativeAccount(ctx); err != nil {
		return "", err
	}
	token, ok := d.account.accessTokenFor(lease)
	if !ok {
		return "", errAccountRequired
	}
	return token, nil
}

func (t *sessionTransport) refreshNativeAccount(ctx context.Context) error {
	request, err := nativeRefreshRequest(ctx, t.server)
	if err != nil {
		return err
	}
	response, err := t.RoundTrip(request)
	if err != nil {
		if errors.Is(err, errDesktopAPIUnavailable) {
			return errDesktopNetworkUnavailable
		}
		return err
	}
	defer response.Body.Close()
	if isUnnegotiatedDesktopResponse(response) {
		return errors.New("DESKTOP_UPDATE_REQUIRED")
	}
	if isDesktopAPIOutage(response) {
		return errDesktopNetworkUnavailable
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 64<<10))
	if response.StatusCode != http.StatusOK {
		return errors.New("AUTH_SESSION_EXPIRED")
	}
	if !t.active() || t.account == nil {
		return errAccountRequired
	}
	if _, ok := t.account.current(); !ok {
		return errAccountRequired
	}
	return nil
}

func nativeRefreshRequest(ctx context.Context, server *url.URL) (*http.Request, error) {
	endpoint := *server
	endpoint.Path = refreshSessionPath
	request, err := http.NewRequestWithContext(
		ctx,
		http.MethodPost,
		endpoint.String(),
		strings.NewReader("{}"),
	)
	if err != nil {
		return nil, errors.New("DESKTOP_REQUEST_INVALID")
	}
	request.Header.Set("Content-Type", "application/json")
	setDesktopProtocolHeaders(request.Header)
	return request, nil
}

func readAPIErrorCode(reader io.Reader) string {
	payload, err := io.ReadAll(io.LimitReader(reader, 4096))
	if err != nil || !json.Valid(payload) {
		return ""
	}
	var envelope struct {
		ErrorCode string `json:"error_code"`
	}
	if json.Unmarshal(payload, &envelope) != nil {
		return ""
	}
	return envelope.ErrorCode
}

// requestSignOut makes sign-out intent and account invalidation visible before
// waiting for the auth mutex or runtime shutdown. It releases every relay under
// the previous lease; the credential is deleted by clearSession afterwards.
func (t *sessionTransport) markSignOut() {
	t.signOutPending.Store(true)
	t.authEpoch.Add(1)
}

func (t *sessionTransport) requestSignOut() {
	t.markSignOut()
	t.clearAccount()
}

func (t *sessionTransport) clearSession() error {
	defer t.signOutPending.Store(false)
	return t.clearRefreshSession()
}

func (t *sessionTransport) clearRefreshSession() error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if !t.active() {
		return errors.New("DESKTOP_HOST_NOT_READY")
	}
	return t.invalidateSessionLocked()
}

func (t *sessionTransport) clearAccount() {
	if t.account != nil {
		t.account.clearIf(false, t.active)
	}
}

func (t *sessionTransport) invalidateSessionLocked() error {
	t.signedOut = true
	t.clearAccount()
	var markerErr error
	if t.signedOutPath != "" {
		markerErr = os.MkdirAll(filepath.Dir(t.signedOutPath), 0o700)
		if markerErr == nil {
			// This non-secret marker prevents restoring a credential the store could not delete.
			markerErr = os.WriteFile(t.signedOutPath, []byte("signed-out\n"), 0o600)
		}
	}
	deleteErr := t.store.Delete(t.secretKey())
	if markerErr != nil || deleteErr != nil {
		return errDesktopCredentialStoreUnavailable
	}
	return nil
}

// Caller holds mu; unlike the credential, the logout intent is safe to keep on disk.
func (t *sessionTransport) refreshBlocked() (bool, error) {
	if t.signOutPending.Load() {
		return true, nil
	}
	if t.signedOut || t.signedOutPath == "" {
		return t.signedOut, nil
	}
	_, err := os.Stat(t.signedOutPath)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return true, err
	}
	t.signedOut = true
	return true, nil
}

func (t *sessionTransport) sessionBlocked() (bool, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.refreshBlocked()
}

// An unsolicited deep link may prefill an active client, but never verify or
// switch it before the user confirms the connection window.
func (t *sessionTransport) canPrefillServerChange() bool {
	if !t.mu.TryLock() {
		return false
	}
	defer t.mu.Unlock()
	return t.active() && !t.signOutPending.Load()
}

func (t *sessionTransport) allowNewSession() error {
	if t.signedOutPath != "" {
		if err := os.Remove(t.signedOutPath); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	t.signedOut = false
	// A login, exchange, registration, or OIDC callback can select a different
	// account. Drop the previous identity until the next native refresh proves one.
	t.clearAccount()
	return nil
}
