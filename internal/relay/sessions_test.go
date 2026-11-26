package relay

import (
	"strings"
	"testing"

	"github.com/risegenai/risegen-global-session-manager/internal/registry"
)

func TestSessionNewOpenResume(t *testing.T) {
	s := NewSessionStore()
	a1 := s.New("ws-a", "alpha")
	a2 := s.New("ws-a", "beta")
	b1 := s.New("ws-b", "gamma")
	if a1 == nil || a2 == nil || b1 == nil {
		t.Fatal("New returned nil records")
	}
	for _, rec := range []*SessionRecord{a1, a2, b1} {
		got, err := s.Open(rec.SessionID)
		if err != nil {
			t.Fatalf("Open(%s): %v", rec.SessionID, err)
		}
		if got.LastSeq != rec.LastSeq || got.Model != rec.Model || got.ApprovalMode != rec.ApprovalMode {
			t.Fatalf("Open(%s) mismatch: %+v vs %+v", rec.SessionID, got, rec)
		}
	}
	if _, snap, err := s.Resume(a1.SessionID, a1.LastSeq); err != nil || snap {
		t.Fatalf("Resume at lastSeq: snap=%v err=%v", snap, err)
	}
	if _, snap, err := s.Resume(a1.SessionID, 0); err != nil || !snap {
		t.Fatalf("Resume beyond window: snap=%v err=%v", snap, err)
	}
}

func TestListSearchGroup(t *testing.T) {
	s := NewSessionStore()
	s.New("ws-a", "alpha")
	s.New("ws-a", "beta")
	s.New("ws-b", "gamma")
	all := s.List("", "")
	if len(all) != 3 {
		t.Fatalf("empty query: got %d, want 3", len(all))
	}
	matches := s.List("", "a")
	if len(matches) != 3 {
		t.Fatalf("query a: got %d, want 3", len(matches))
	}
	byWS := map[string]int{}
	for _, rec := range matches {
		if !strings.Contains(rec.Title, "a") {
			t.Fatalf("query a returned non-match %q", rec.Title)
		}
		byWS[rec.WorkspaceID]++
	}
	if byWS["ws-a"] != 2 || byWS["ws-b"] != 1 {
		t.Fatalf("grouping: %v", byWS)
	}
}

func TestTreeEndpoint(t *testing.T) {
	r := registry.NewRegistry()
	for _, m := range []string{"m-1", "m-2"} {
		for _, n := range []string{"i1", "i2"} {
			if _, err := r.Register(m, "acct-a", n); err != nil {
				t.Fatalf("Register: %v", err)
			}
		}
	}
	if _, err := r.Register("m-3", "acct-b", "i1"); err != nil {
		t.Fatalf("Register: %v", err)
	}
	if got := len(r.TreeEndpoint("acct-a").Machines); got != 2 {
		t.Fatalf("acct-a machines: got %d, want 2", got)
	}
	if got := len(r.TreeEndpoint("acct-b").Machines); got != 1 {
		t.Fatalf("acct-b machines: got %d, want 1", got)
	}
}
