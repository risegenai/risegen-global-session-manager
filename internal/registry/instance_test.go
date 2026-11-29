package registry

import (
	"strings"
	"testing"
)

// TestRegistration: counter = instances successfully registered.
func TestRegistration(t *testing.T) {
	r := NewRegistry()
	registered := 0

	inst, err := r.Register("m-1", "acct-1", "default")
	if err != nil {
		t.Fatalf("register m-1/default: %v", err)
	}
	registered++
	if inst.InstanceID != "m-1/default" {
		t.Fatalf("instance_id = %q, want %q", inst.InstanceID, "m-1/default")
	}
	if inst.MachineID != "m-1" || inst.AccountID != "acct-1" || inst.Name != "default" {
		t.Fatalf("fields = %+v, want m-1/acct-1/default", inst)
	}
	if inst.Health != HealthListening {
		t.Fatalf("fresh health = %q, want %q", inst.Health, HealthListening)
	}
	if inst.Health == HealthHealthy {
		t.Fatal("listening instance must not be healthy")
	}

	badNames := []string{"Bad_Name", "UPPER", "-lead", strings.Repeat("a", 33)}
	for _, name := range badNames {
		if _, err := r.Register("m-1", "acct-1", name); err == nil {
			t.Errorf("register %q: want error, got nil", name)
		}
	}

	if _, err := r.Register("m-1", "acct-1", "default"); err == nil {
		t.Error("duplicate instance_id m-1/default: want error, got nil")
	}

	if registered != 1 {
		t.Fatalf("counter = %d, want 1", registered)
	}
}

// TestListeningNotHealthy: counter = health transitions asserted.
func TestListeningNotHealthy(t *testing.T) {
	r := NewRegistry()
	if _, err := r.Register("m-2", "acct-1", "worker"); err != nil {
		t.Fatalf("register: %v", err)
	}
	id := "m-2/worker"

	transitions := 0
	if err := r.SetHealth(id, HealthListening); err != nil {
		t.Fatalf("SetHealth listening: %v", err)
	}
	got, ok := r.Get(id)
	if !ok {
		t.Fatalf("Get(%s): not found", id)
	}
	if got.Health != HealthListening {
		t.Fatalf("health = %q, want %q", got.Health, HealthListening)
	}
	if got.Health == HealthHealthy {
		t.Fatal("listening instance reported healthy (FR-002)")
	}
	transitions++

	if err := r.SetHealth(id, HealthHealthy); err != nil {
		t.Fatalf("SetHealth healthy: %v", err)
	}
	got, _ = r.Get(id)
	if got.Health != HealthHealthy {
		t.Fatalf("health = %q, want %q", got.Health, HealthHealthy)
	}
	transitions++

	if transitions != 2 {
		t.Fatalf("counter = %d, want 2", transitions)
	}
}

// TestTreeRollup: counters = machines, instances, workspaces, sessions in the account tree.
func TestTreeRollup(t *testing.T) {
	r := NewRegistry()
	machines := map[string]string{"m-1/alpha": "m-1", "m-1/beta": "m-1", "m-2/gamma": "m-2", "m-2/delta": "m-2"}
	names := map[string]string{"m-1/alpha": "alpha", "m-1/beta": "beta", "m-2/gamma": "gamma", "m-2/delta": "delta"}
	for id, m := range machines {
		if _, err := r.Register(m, "acct-1", names[id]); err != nil {
			t.Fatalf("register %s: %v", id, err)
		}
	}
	// Another account must NOT appear (FR-008 account isolation).
	if _, err := r.Register("m-3", "acct-2", "other"); err != nil {
		t.Fatalf("register other account: %v", err)
	}

	ws := map[string][]string{
		"m-1/alpha": {"ws-a1", "ws-a2"},
		"m-1/beta":  {"ws-b1"},
		"m-2/gamma": {"ws-g1"},
		"m-2/delta": {"ws-d1"},
	}
	wantWS := 0
	for id, list := range ws {
		for _, w := range list {
			if err := r.AddWorkspace(id, Workspace{WorkspaceID: w, Path: "/p/" + w, Name: w, Trusted: true, Role: "owner"}); err != nil {
				t.Fatalf("AddWorkspace %s/%s: %v", id, w, err)
			}
			wantWS++
		}
	}
	sess := []struct{ inst, ws, id string }{
		{"m-1/alpha", "ws-a1", "sess-1"},
		{"m-1/alpha", "ws-a1", "sess-2"},
		{"m-1/beta", "ws-b1", "sess-3"},
		{"m-2/gamma", "ws-g1", "sess-4"},
		{"m-2/delta", "ws-d1", "sess-5"},
	}
	for _, s := range sess {
		if err := r.AddSession(s.inst, Session{SessionID: s.id, WorkspaceID: s.ws, Title: s.id, State: "idle"}); err != nil {
			t.Fatalf("AddSession %s: %v", s.id, err)
		}
	}

	tree := r.Tree("acct-1")
	instanceCount, workspaceCount, sessionCount := 0, 0, 0
	for _, m := range tree {
		if m.MachineID == "m-3" {
			t.Fatalf("account isolation violated: m-3 (acct-2) appeared in acct-1 tree")
		}
		for _, inst := range m.Instances {
			instanceCount++
			if inst.AccountID != "acct-1" {
				t.Fatalf("account isolation violated: %s has account %s", inst.InstanceID, inst.AccountID)
			}
			if inst.Limits.SessionsPerWorkspace != 8 || inst.Limits.TotalSessions != 32 || inst.Limits.QueuedPrompts != 16 {
				t.Fatalf("limits not stored on %s: %+v", inst.InstanceID, inst.Limits)
			}
			workspaceCount += len(inst.Workspaces)
			sessionCount += len(inst.Sessions)
			for _, s := range inst.Sessions {
				found := false
				for _, w := range inst.Workspaces {
					if w.WorkspaceID == s.WorkspaceID {
						found = true
					}
				}
				if !found {
					t.Fatalf("session %s references missing workspace %s", s.SessionID, s.WorkspaceID)
				}
			}
		}
	}
	if len(tree) != 2 {
		t.Fatalf("counter machines = %d, want 2", len(tree))
	}
	if instanceCount != 4 {
		t.Fatalf("counter instances = %d, want 4", instanceCount)
	}
	if workspaceCount != wantWS || wantWS != 5 {
		t.Fatalf("counter workspaces = %d, want 5", workspaceCount)
	}
	if sessionCount != len(sess) || len(sess) != 5 {
		t.Fatalf("counter sessions = %d, want 5", sessionCount)
	}
}
