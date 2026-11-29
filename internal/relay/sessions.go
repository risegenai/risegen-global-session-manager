package relay

import (
	"fmt"
	"sort"
	"strings"
	"sync"
)

// SessionRecord is the relay-side session lifecycle state (gen-methods B).
type SessionRecord struct {
	SessionID     string
	WorkspaceID   string
	Title         string
	Model         string
	ApprovalMode  string
	LastSeq       uint64
	TranscriptRef string
	State         string
}

// SessionStore holds session records keyed by session_id, grouped by workspace (gen-methods B).
type SessionStore struct {
	mu          sync.Mutex
	m           map[string]*SessionRecord
	byWorkspace map[string][]string
	nextSeq     uint64
}

func NewSessionStore() *SessionStore {
	return &SessionStore{m: make(map[string]*SessionRecord), byWorkspace: make(map[string][]string)}
}

// New creates a session in workspaceID (gen-methods B: _gen/sessions/new).
func (s *SessionStore) New(workspaceID, title string) *SessionRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.nextSeq++
	rec := &SessionRecord{
		SessionID:     fmt.Sprintf("s-%d", s.nextSeq),
		WorkspaceID:   workspaceID,
		Title:         title,
		Model:         "default",
		ApprovalMode:  "default",
		LastSeq:       s.nextSeq,
		TranscriptRef: fmt.Sprintf("transcripts/%s.jsonl", workspaceID),
		State:         "open",
	}
	s.m[rec.SessionID] = rec
	s.byWorkspace[workspaceID] = append(s.byWorkspace[workspaceID], rec.SessionID)
	return rec
}

// Open returns a copy of the record (gen-methods B: _gen/sessions/open).
func (s *SessionStore) Open(sessionID string) (*SessionRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.m[sessionID]
	if !ok {
		return nil, fmt.Errorf("relay: unknown session_id %q", sessionID)
	}
	out := *rec
	return &out, nil
}

// Resume reports the last retained seq and whether a snapshot is required when from is beyond the retained window (gen-methods B: _gen/sessions/resume).
func (s *SessionStore) Resume(sessionID string, from uint64) (lastSeq uint64, snapshotRequired bool, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.m[sessionID]
	if !ok {
		return 0, false, fmt.Errorf("relay: unknown session_id %q", sessionID)
	}
	return rec.LastSeq, from < rec.LastSeq, nil
}

// List returns sessions matching the query substring on Title, grouped by workspace (gen-methods B: _gen/sessions/list).
func (s *SessionStore) List(workspaceID, query string) []*SessionRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	var ids []string
	if workspaceID != "" {
		ids = s.byWorkspace[workspaceID]
	} else {
		for _, list := range s.byWorkspace {
			ids = append(ids, list...)
		}
	}
	sort.Strings(ids)
	out := make([]*SessionRecord, 0, len(ids))
	for _, id := range ids {
		rec := s.m[id]
		if query != "" && !strings.Contains(rec.Title, query) {
			continue
		}
		out = append(out, rec)
	}
	return out
}

// Rename sets the session title and returns a copy (gen-methods B: _gen/sessions/rename).
func (s *SessionStore) Rename(sessionID, title string) (*SessionRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.m[sessionID]
	if !ok {
		return nil, fmt.Errorf("relay: unknown session_id %q", sessionID)
	}
	rec.Title = title
	out := *rec
	return &out, nil
}

// Archive marks the session archived and returns a copy (gen-methods B: _gen/sessions/archive).
func (s *SessionStore) Archive(sessionID string) (*SessionRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.m[sessionID]
	if !ok {
		return nil, fmt.Errorf("relay: unknown session_id %q", sessionID)
	}
	rec.State = "archived"
	out := *rec
	return &out, nil
}

// Unarchive reopens the session and returns a copy (gen-methods B: _gen/sessions/unarchive).
func (s *SessionStore) Unarchive(sessionID string) (*SessionRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.m[sessionID]
	if !ok {
		return nil, fmt.Errorf("relay: unknown session_id %q", sessionID)
	}
	rec.State = "open"
	out := *rec
	return &out, nil
}

// Delete removes the session from the store and its workspace index (gen-methods B: _gen/sessions/delete).
func (s *SessionStore) Delete(sessionID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.m[sessionID]
	if !ok {
		return fmt.Errorf("relay: unknown session_id %q", sessionID)
	}
	delete(s.m, sessionID)
	ids := s.byWorkspace[rec.WorkspaceID]
	kept := ids[:0]
	for _, id := range ids {
		if id != sessionID {
			kept = append(kept, id)
		}
	}
	s.byWorkspace[rec.WorkspaceID] = kept
	return nil
}

// Branch creates a new open session in the same workspace with the given title (gen-methods B: _gen/sessions/branch).
func (s *SessionStore) Branch(sessionID, title string) (*SessionRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.m[sessionID]
	if !ok {
		return nil, fmt.Errorf("relay: unknown session_id %q", sessionID)
	}
	s.nextSeq++
	br := &SessionRecord{
		SessionID:     fmt.Sprintf("s-%d", s.nextSeq),
		WorkspaceID:   rec.WorkspaceID,
		Title:         title,
		Model:         rec.Model,
		ApprovalMode:  rec.ApprovalMode,
		LastSeq:       s.nextSeq,
		TranscriptRef: rec.TranscriptRef,
		State:         "open",
	}
	s.m[br.SessionID] = br
	s.byWorkspace[br.WorkspaceID] = append(s.byWorkspace[br.WorkspaceID], br.SessionID)
	out := *br
	return &out, nil
}

// Fork copies the session (title, workspace, model) into a new open session (gen-methods B: _gen/sessions/fork).
func (s *SessionStore) Fork(sessionID string) (*SessionRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.m[sessionID]
	if !ok {
		return nil, fmt.Errorf("relay: unknown session_id %q", sessionID)
	}
	s.nextSeq++
	fk := &SessionRecord{
		SessionID:     fmt.Sprintf("s-%d", s.nextSeq),
		WorkspaceID:   rec.WorkspaceID,
		Title:         rec.Title,
		Model:         rec.Model,
		ApprovalMode:  rec.ApprovalMode,
		LastSeq:       s.nextSeq,
		TranscriptRef: rec.TranscriptRef,
		State:         "open",
	}
	s.m[fk.SessionID] = fk
	s.byWorkspace[fk.WorkspaceID] = append(s.byWorkspace[fk.WorkspaceID], fk.SessionID)
	out := *fk
	return &out, nil
}

// Release marks the session released and returns a copy (gen-methods B: _gen/sessions/release).
func (s *SessionStore) Release(sessionID string) (*SessionRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.m[sessionID]
	if !ok {
		return nil, fmt.Errorf("relay: unknown session_id %q", sessionID)
	}
	rec.State = "released"
	out := *rec
	return &out, nil
}

// Detach removes the session from its workspace index and makes it standalone (gen-methods B: _gen/sessions/detach).
func (s *SessionStore) Detach(sessionID string) (*SessionRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok := s.m[sessionID]
	if !ok {
		return nil, fmt.Errorf("relay: unknown session_id %q", sessionID)
	}
	ids := s.byWorkspace[rec.WorkspaceID]
	kept := ids[:0]
	for _, id := range ids {
		if id != sessionID {
			kept = append(kept, id)
		}
	}
	s.byWorkspace[rec.WorkspaceID] = kept
	rec.WorkspaceID = ""
	out := *rec
	return &out, nil
}

// OverviewResult aggregates session counts for a workspace (gen-methods B: _gen/sessions/overview).
type OverviewResult struct {
	Total    int `json:"total"`
	Open     int `json:"open"`
	Archived int `json:"archived"`
}

// Overview counts sessions in workspaceID by state (gen-methods B: _gen/sessions/overview).
func (s *SessionStore) Overview(workspaceID string) OverviewResult {
	s.mu.Lock()
	defer s.mu.Unlock()
	var r OverviewResult
	for _, id := range s.byWorkspace[workspaceID] {
		rec := s.m[id]
		r.Total++
		switch rec.State {
		case "open":
			r.Open++
		case "archived":
			r.Archived++
		}
	}
	return r
}

// Standalone returns copies of detached sessions (WorkspaceID == "") (gen-methods B: _gen/sessions/standalone).
func (s *SessionStore) Standalone() []*SessionRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]*SessionRecord, 0)
	for _, rec := range s.m {
		if rec.WorkspaceID == "" {
			c := *rec
			out = append(out, &c)
		}
	}
	return out
}
