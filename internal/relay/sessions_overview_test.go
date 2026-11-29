package relay

import "testing"

func TestSessionOverview(t *testing.T) {
	s := NewSessionStore()
	a := s.New("ws1", "a")
	b := s.New("ws1", "b")
	c := s.New("ws1", "c")

	// Counter: archive the second session.
	if _, err := s.Archive(b.SessionID); err != nil {
		t.Fatalf("overview archive: want nil error got %v", err)
	}

	// Counters: Overview("ws1") totals by state.
	ov := s.Overview("ws1")
	totalChecks := 0
	if ov.Total != 3 {
		t.Fatalf("overview total counter: want 3 got %d", ov.Total)
	}
	totalChecks++
	openChecks := 0
	if ov.Open != 2 {
		t.Fatalf("overview open counter: want 2 got %d", ov.Open)
	}
	openChecks++
	archivedChecks := 0
	if ov.Archived != 1 {
		t.Fatalf("overview archived counter: want 1 got %d", ov.Archived)
	}
	archivedChecks++
	if totalChecks+openChecks+archivedChecks != 3 {
		t.Fatalf("overview state counter: want 3 got %d", totalChecks+openChecks+archivedChecks)
	}

	// Counter: detach the third session, making it standalone.
	if _, err := s.Detach(c.SessionID); err != nil {
		t.Fatalf("overview detach: want nil error got %v", err)
	}
	standaloneChecks := 0
	if got := len(s.Standalone()); got != 1 {
		t.Fatalf("standalone counter: want 1 got %d", got)
	}
	standaloneChecks++
	if standaloneChecks != 1 {
		t.Fatalf("standalone counter: want 1 got %d", standaloneChecks)
	}

	// Counter: Overview("ws1") total drops after detach.
	after := s.Overview("ws1")
	afterTotalChecks := 0
	if after.Total != 2 {
		t.Fatalf("overview after-detach total counter: want 2 got %d", after.Total)
	}
	afterTotalChecks++
	if afterTotalChecks != 1 {
		t.Fatalf("overview after-detach total counter: want 1 got %d", afterTotalChecks)
	}

	// Counter: the detached session is the one we detached.
	if s.Standalone()[0].SessionID != c.SessionID {
		t.Fatalf("standalone identity: want %s got %s", c.SessionID, s.Standalone()[0].SessionID)
	}
	_ = a
}
