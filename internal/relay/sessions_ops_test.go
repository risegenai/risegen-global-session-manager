package relay

import "testing"

func TestSessionBulkOps(t *testing.T) {
	s := NewSessionStore()
	a := s.New("w1", "alpha")
	b := s.New("w1", "beta")
	c := s.New("w1", "gamma")
	d := s.New("w1", "delta")

	for _, id := range []string{a.SessionID, b.SessionID, c.SessionID} {
		if _, err := s.Archive(id); err != nil {
			t.Fatalf("Archive(%s): %v", id, err)
		}
	}
	total := len(s.List("w1", ""))
	if total != 4 {
		t.Fatalf("total after archive: got %d, want 4", total)
	}
	archived := 0
	for _, rec := range s.List("w1", "") {
		if rec.State == "archived" {
			archived++
		}
	}
	if archived != 3 {
		t.Fatalf("archived: got %d, want 3", archived)
	}

	if _, err := s.Rename(d.SessionID, "delta-renamed"); err != nil {
		t.Fatalf("Rename(%s): %v", d.SessionID, err)
	}
	renamed := 0
	for _, rec := range s.List("w1", "") {
		if rec.Title == "delta-renamed" {
			renamed++
		}
	}
	if renamed != 1 {
		t.Fatalf("renamed: got %d, want 1", renamed)
	}

	if err := s.Delete(c.SessionID); err != nil {
		t.Fatalf("Delete(%s): %v", c.SessionID, err)
	}
	remaining := len(s.List("w1", ""))
	if remaining != 3 {
		t.Fatalf("remaining after delete: got %d, want 3", remaining)
	}
	if _, err := s.Open(c.SessionID); err == nil {
		t.Fatalf("Open(deleted %s): got nil, want error", c.SessionID)
	}

	if _, err := s.Unarchive(a.SessionID); err != nil {
		t.Fatalf("Unarchive(%s): %v", a.SessionID, err)
	}
	got, err := s.Open(a.SessionID)
	if err != nil {
		t.Fatalf("Open(%s): %v", a.SessionID, err)
	}
	if got.State != "open" {
		t.Fatalf("state after unarchive: got %q, want %q", got.State, "open")
	}
}
