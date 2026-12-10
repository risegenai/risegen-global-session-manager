// Package handlers — live session list (T048).
//
// GET /v1/live/sessions?machine=… lists the caller's live sessions: only
// sessions carried by daemons registered under the bearer token's account.
package handlers

import (
	"net/http"
	"sort"
)

// liveSessionEntry is one row of the sessions list response.
type liveSessionEntry struct {
	SessionID string `json:"session_id"`
	MachineID string `json:"machine_id"`
}

// handleLiveSessionsList lists the live sessions owned by the bearer token's
// account. An optional ?machine= filter restricts the list to one machine.
func (r *Router) handleLiveSessionsList(w http.ResponseWriter, req *http.Request) {
	tokenAccount, err := bearerAccountJWT(req, r.JWTSigningKey)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "missing_token"})
		return
	}

	machine := req.URL.Query().Get("machine")

	r.liveMu.Lock()
	sessions := make([]liveSessionEntry, 0, len(r.liveSessions))
	for sessionID, daemon := range r.liveSessions {
		if daemon.account != tokenAccount {
			continue
		}
		if machine != "" && daemon.machineID != machine {
			continue
		}
		sessions = append(sessions, liveSessionEntry{
			SessionID: sessionID,
			MachineID: daemon.machineID,
		})
	}
	known := make(map[string]bool, len(r.liveSessions))
	for sessionID := range r.liveSessions {
		known[sessionID] = true
	}
	r.liveMu.Unlock()

	// Sessions carried on the mux channel (spec 006) merge into the same list:
	// the daemon is authoritative, a session shows only while its instance is
	// registered under the caller's account.
	r.liveMuxMu.Lock()
	for sessionID, ref := range r.muxSessions {
		if known[sessionID] {
			continue
		}
		inst, ok := r.liveMuxInstances[ref.instanceID]
		if !ok || inst.account != tokenAccount {
			continue
		}
		if machine != "" && ref.machineID != machine {
			continue
		}
		sessions = append(sessions, liveSessionEntry{
			SessionID: sessionID,
			MachineID: ref.machineID,
		})
	}
	r.liveMuxMu.Unlock()

	sort.Slice(sessions, func(i, j int) bool { return sessions[i].SessionID < sessions[j].SessionID })

	writeJSON(w, http.StatusOK, map[string]any{"sessions": sessions})
}
