package relay

import (
	"errors"
	"sync"
	"time"
)

// ErrCredentialRevoked is the named refusal for a revoked credential.
var ErrCredentialRevoked = errors.New("credential_revoked")

// maxRevocationTtl bounds how long a revocation stays in force.
const maxRevocationTtl = 5 * time.Minute

// RevocationChecker tracks revoked credentials and their revocation time.
type RevocationChecker struct {
	mu      sync.Mutex
	revoked map[string]time.Time
	ttl     time.Duration
}

// NewRevocationChecker returns a checker whose revocations stay in force for
// ttl. ttl must be <= 5 minutes so the named refusal surfaces within 5 min.
func NewRevocationChecker(ttl time.Duration) (*RevocationChecker, error) {
	if ttl <= 0 || ttl > maxRevocationTtl {
		return nil, errors.New("revocation ttl must be in (0, 5m]")
	}
	return &RevocationChecker{
		revoked: map[string]time.Time{},
		ttl:     ttl,
	}, nil
}

// Revoke records the revocation of credentialID at the current time.
func (r *RevocationChecker) Revoke(credentialID string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.revoked[credentialID] = time.Now()
}

// Check returns ErrCredentialRevoked if credentialID was revoked within ttl.
func (r *RevocationChecker) Check(credentialID string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	at, ok := r.revoked[credentialID]
	if !ok {
		return nil
	}
	if time.Since(at) > r.ttl {
		delete(r.revoked, credentialID)
		return nil
	}
	return ErrCredentialRevoked
}
