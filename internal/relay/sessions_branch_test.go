package relay

import "testing"

func TestSessionBranchFork(t *testing.T) {
	s := NewSessionStore()
	orig := s.New("w1", "alpha")

	br, err := s.Branch(orig.SessionID, "b-title")
	if err != nil {
		t.Fatalf("Branch(%s): %v", orig.SessionID, err)
	}
	if br.SessionID == orig.SessionID {
		t.Fatalf("branch id: got %q, want a new id", br.SessionID)
	}
	if br.Title != "b-title" || br.WorkspaceID != "w1" || br.State != "open" {
		t.Fatalf("branch record: got %+v, want title=b-title ws=w1 state=open", br)
	}
	afterBranch := len(s.List("w1", ""))
	if afterBranch != 2 {
		t.Fatalf("afterBranch: got %d, want 2", afterBranch)
	}

	fk, err := s.Fork(orig.SessionID)
	if err != nil {
		t.Fatalf("Fork(%s): %v", orig.SessionID, err)
	}
	if fk.SessionID == orig.SessionID {
		t.Fatalf("fork id: got %q, want a new id", fk.SessionID)
	}
	if fk.Title != orig.Title || fk.WorkspaceID != orig.WorkspaceID || fk.Model != orig.Model || fk.State != "open" {
		t.Fatalf("fork record: got %+v, want title=%q ws=%q model=%q state=open", fk, orig.Title, orig.WorkspaceID, orig.Model)
	}
	afterFork := len(s.List("w1", ""))
	if afterFork != 3 {
		t.Fatalf("afterFork: got %d, want 3", afterFork)
	}

	if _, err := s.Release(br.SessionID); err != nil {
		t.Fatalf("Release(%s): %v", br.SessionID, err)
	}
	released := 0
	for _, rec := range s.List("w1", "") {
		if rec.State == "released" {
			released++
		}
	}
	if released != 1 {
		t.Fatalf("released: got %d, want 1", released)
	}

	if _, err := s.Detach(fk.SessionID); err != nil {
		t.Fatalf("Detach(%s): %v", fk.SessionID, err)
	}
	detached := 0
	stillInW1 := 0
	for _, rec := range s.List("w1", "") {
		if rec.SessionID == fk.SessionID {
			stillInW1++
		}
	}
	if stillInW1 != 0 {
		t.Fatalf("stillInW1 after detach: got %d, want 0", stillInW1)
	}
	det, err := s.Open(fk.SessionID)
	if err != nil {
		t.Fatalf("Open(detached %s): %v", fk.SessionID, err)
	}
	if det.WorkspaceID == "" {
		detached++
	}
	if detached != 1 {
		t.Fatalf("detached: got %d, want 1", detached)
	}
}
