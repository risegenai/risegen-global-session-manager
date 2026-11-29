package relay

import (
	"sync"
	"time"
)

// AuditEntry records one permission decision or machine-changing action.
type AuditEntry struct {
	Account string
	Channel string
	Action  string
	Outcome string
	At      time.Time
}

// AuditLog is a concurrency-safe append-only decision/action audit log.
type AuditLog struct {
	mu      sync.Mutex
	entries []AuditEntry
}

func NewAuditLog() *AuditLog {
	return &AuditLog{}
}

// Record appends an entry stamped with the current time.
func (a *AuditLog) Record(account, channel, action, outcome string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.entries = append(a.entries, AuditEntry{
		Account: account,
		Channel: channel,
		Action:  action,
		Outcome: outcome,
		At:      time.Now(),
	})
}

// Entries returns a copy of all recorded entries.
func (a *AuditLog) Entries() []AuditEntry {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := make([]AuditEntry, len(a.entries))
	copy(out, a.entries)
	return out
}

// PermissionState is the lifecycle state of a pending permission request.
type PermissionState string

const (
	PermissionPending   PermissionState = "pending"
	PermissionAllowed   PermissionState = "allowed"
	PermissionDenied    PermissionState = "denied"
	PermissionCancelled PermissionState = "cancelled"
)

// PendingPermissions tracks in-flight permission requests.
type PendingPermissions struct {
	mu sync.Mutex
	m  map[string]PermissionState
}

// Request marks id as pending.
func (p *PendingPermissions) Request(id string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.m == nil {
		p.m = map[string]PermissionState{}
	}
	p.m[id] = PermissionPending
}

// Cancel moves a pending id to cancelled.
func (p *PendingPermissions) Cancel(id string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.m[id] == PermissionPending {
		p.m[id] = PermissionCancelled
	}
}

// Answer resolves a pending id. A cancelled id stays cancelled, never allowed.
func (p *PendingPermissions) Answer(id string, allow bool) PermissionState {
	p.mu.Lock()
	defer p.mu.Unlock()
	switch p.m[id] {
	case PermissionPending:
		if allow {
			p.m[id] = PermissionAllowed
		} else {
			p.m[id] = PermissionDenied
		}
	}
	return p.m[id]
}
