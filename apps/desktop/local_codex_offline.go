package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"time"
)

const (
	localCodexOfflineLifetime     = 24 * time.Hour
	localCodexOfflineProbeTimeout = 3 * time.Second
)

type LocalCodexOfflineAccount struct {
	OwnerID   string    `json:"ownerId"`
	ExpiresAt time.Time `json:"expiresAt"`
}

type storedOfflineAccount struct {
	LocalCodexOfflineAccount
	VerifiedAt time.Time `json:"verifiedAt"`
	Binding    string    `json:"binding"`
}

func offlineAccountBinding(originKey, token string, proof storedOfflineAccount) string {
	sum := sha256.Sum256([]byte(strings.Join([]string{
		originKey, token, proof.OwnerID, proof.VerifiedAt.Format(time.RFC3339Nano),
		proof.ExpiresAt.Format(time.RFC3339Nano),
	}, "\x00")))
	return hex.EncodeToString(sum[:])
}

func (t *sessionTransport) verifiedOfflineAccount(now time.Time, session storedRefreshSession, account *refreshAccount) json.RawMessage {
	expiry := boundedAccountExpiry(now, account.expiresAt, session.ExpiresAt)
	if limit := now.Add(localCodexOfflineLifetime); expiry.After(limit) {
		expiry = limit
	}
	proof := storedOfflineAccount{
		LocalCodexOfflineAccount: LocalCodexOfflineAccount{OwnerID: account.id, ExpiresAt: expiry.UTC()},
		VerifiedAt:               now.UTC(),
	}
	proof.Binding = offlineAccountBinding(t.secretKey(), session.Token, proof)
	data, _ := json.Marshal(proof)
	return data
}

// Called with the auth mutex held, only after the same credential was sent to
// the configured origin and its refresh request encountered an outage.
func (t *sessionTransport) restoreOfflineLease(ctx context.Context, epoch uint64, session storedRefreshSession) accountLease {
	if !t.offlineEnabled || t.account == nil || ctx.Err() != nil ||
		t.profileInvalid.Load() || !t.authRequestCurrent(epoch) {
		return accountLease{}
	}
	now := time.Now()
	var proof storedOfflineAccount
	if json.Unmarshal(session.Offline, &proof) != nil || !validUUID(proof.OwnerID) ||
		proof.VerifiedAt.IsZero() || proof.VerifiedAt.After(now) || !proof.ExpiresAt.After(now) ||
		proof.ExpiresAt.After(proof.VerifiedAt.Add(localCodexOfflineLifetime)) ||
		proof.ExpiresAt.After(session.ExpiresAt) ||
		proof.Binding != offlineAccountBinding(t.secretKey(), session.Token, proof) {
		t.account.clearIf(true, t.active)
		return accountLease{}
	}
	if !t.account.setIdentity(proof.OwnerID, proof.ExpiresAt, true, func() bool {
		return ctx.Err() == nil && t.authRequestCurrent(epoch)
	}) {
		return accountLease{}
	}
	lease, _ := t.account.localLease(true)
	if !t.authRequestCurrent(epoch) {
		return accountLease{}
	}
	return lease
}

func (t *sessionTransport) probeLocalCodexOfflineAccount(ctx context.Context) accountLease {
	if !t.offlineEnabled || t.account == nil {
		return accountLease{}
	}
	request, err := nativeRefreshRequest(ctx, t.server)
	if err != nil {
		return accountLease{}
	}
	var lease accountLease
	response, _ := t.roundTrip(request, &lease)
	if response != nil {
		response.Body.Close()
	}
	return lease
}

// RestoreLocalCodexAccount grants local history access after a bounded native
// refresh probe encounters an outage. The caller supplies no account data.
func (d *Desktop) RestoreLocalCodexAccount(ctx context.Context) (*LocalCodexOfflineAccount, error) {
	session, err := d.localCodexCallerSession(ctx)
	if err != nil {
		return nil, err
	}
	lease := session.probeLocalCodexOfflineAccount(ctx)
	if err := d.checkCaller(ctx); err != nil {
		return nil, err
	}
	if d.localCodexSession(lease, true) != session {
		return nil, nil
	}
	return &LocalCodexOfflineAccount{OwnerID: lease.id, ExpiresAt: lease.expiresAt}, nil
}
