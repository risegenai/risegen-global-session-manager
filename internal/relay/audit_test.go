package relay

import (
	"errors"
	"testing"
	"time"
)

func TestDecisionAudit(t *testing.T) {
	log := NewAuditLog()
	decisions := []string{"allow", "allow", "deny", "allow", "deny"}
	for _, d := range decisions {
		log.Record("acct-a", "channel-1", "permission:"+d, "decision")
	}
	actions := []string{"settings", "extensions", "workspace-registration", "shell"}
	for _, a := range actions {
		log.Record("acct-b", "channel-2", a, "executed")
	}
	entries := log.Entries()
	if len(entries) != 9 {
		t.Fatalf("counter: got %d entries, want 9", len(entries))
	}
	for i, e := range entries {
		if e.Account == "" || e.Channel == "" || e.Action == "" || e.Outcome == "" {
			t.Fatalf("entry %d has empty field: %+v", i, e)
		}
		if e.At.IsZero() {
			t.Fatalf("entry %d has zero At", i)
		}
	}
}

func TestCancelResolvesCancelled(t *testing.T) {
	p := &PendingPermissions{m: map[string]PermissionState{}}
	allowedAfterCancel := 0
	for i := 0; i < 50; i++ {
		id := "perm"
		p.Request(id)
		p.Cancel(id)
		if st := p.Answer(id, true); st == PermissionAllowed {
			allowedAfterCancel++
		}
	}
	if allowedAfterCancel != 0 {
		t.Fatalf("counter: %d allowed-after-cancel over 50 iterations, want 0", allowedAfterCancel)
	}
	if st := p.Answer("perm", true); st != PermissionCancelled {
		t.Fatalf("state after cancel+answer: got %q, want cancelled", st)
	}
	// Control: no cancel, answer true must yield allowed.
	p.Request("ctrl")
	if st := p.Answer("ctrl", true); st != PermissionAllowed {
		t.Fatalf("control: got %q, want allowed", st)
	}
}

func TestRevocationBlocks(t *testing.T) {
	if _, err := NewRevocationChecker(6 * time.Minute); err == nil {
		t.Fatal("ttl > 5min must be rejected")
	}
	r, err := NewRevocationChecker(5 * time.Minute)
	if err != nil {
		t.Fatalf("NewRevocationChecker(5m): %v", err)
	}
	r.Revoke("cred-1")
	if err := r.Check("cred-1"); !errors.Is(err, ErrCredentialRevoked) {
		t.Fatalf("revoked credential: got %v, want ErrCredentialRevoked", err)
	}
	if err := r.Check("cred-2"); err != nil {
		t.Fatalf("unrevoked credential: got %v, want nil", err)
	}
}
