// Package handlers — live mux endpoint (spec 006 T008b, architecture B).
//
// GET /v1/live/mux carries the protocol-agnostic {i,c,s,f} envelope
// (contracts/mux-frame.md). Two roles share the route:
//
//   - role=instance: the gen daemon registers its instance id i under the
//     bearer account; one mux connection per instance.
//   - channel attach (browser): the bearer account must match the instance
//     account; GSM assigns a channel id c per attach and rewrites the
//     browser's c=0 to it. Frames are routed verbatim — GSM never parses f
//     except the relay-level _gen/resume request, which it answers from
//     per-channel history.
package handlers

import (
	"encoding/json"
	"net/http"
	"strings"
	"sync"

	"github.com/gorilla/websocket"

	"github.com/risegenai/risegen-global-session-manager/internal/relay"
)

// muxHistoryWindow is the per-channel replay retention (frames). A resume
// whose anchor fell out of the window answers {snapshot_required:true}.
const muxHistoryWindow = 1024

// muxSessionRef records a session the daemon itself reported on the mux
// channel: the carrying instance and the machine that instance belongs to.
// Session identity never comes from client requests — the daemon is the only
// authority on which sessions it carries. Title/activity/workspace/hostname
// are last-seen metadata from _gen/tree rollups; they enrich the sessions
// list and are empty until a rollup mentions the session.
type muxSessionRef struct {
	instanceID    string
	machineID     string
	machineName   string
	workspace     string
	workspaceName string
	title         string
	activity      string
}

// observeMuxSessionFrame records session ids a mux instance reports in its
// outbound frames: session/new results ({session_id} or {sessionId}),
// session/update notifications, every session inside a _gen/tree rollup —
// and drops ids whose delete result reports deleted:true. Frames are still
// forwarded verbatim; this only watches.
func (r *Router) observeMuxSessionFrame(inst *muxInstance, f json.RawMessage) {
	var rpc struct {
		Method string `json:"method"`
		Params struct {
			SessionID string `json:"sessionId"`
		} `json:"params"`
		Result json.RawMessage `json:"result"`
	}
	if err := json.Unmarshal(f, &rpc); err != nil {
		return
	}

	var track []string
	meta := map[string]muxSessionRef{}
	var drop []string
	machineID, _, _ := strings.Cut(inst.id, "/")
	if rpc.Method == "session/update" && rpc.Params.SessionID != "" {
		track = append(track, rpc.Params.SessionID)
	}
	if len(rpc.Result) > 0 {
		var res struct {
			SessionID  string `json:"session_id"`
			SessionIDC string `json:"sessionId"`
			Deleted    bool   `json:"deleted"`
			Machines   []struct {
				MachineID  string `json:"machine_id"`
				Hostname   string `json:"hostname"`
				Instances  []struct {
					Workspaces []struct {
						WorkspaceID string `json:"workspace_id"`
						Name        string `json:"name"`
						Sessions    []struct {
							SessionID string `json:"session_id"`
							Title     string `json:"title"`
							Activity  string `json:"activity"`
						} `json:"sessions"`
					} `json:"workspaces"`
				} `json:"instances"`
			} `json:"machines"`
		}
		if json.Unmarshal(rpc.Result, &res) == nil {
			sid := res.SessionID
			if sid == "" {
				sid = res.SessionIDC
			}
			if sid != "" {
				if res.Deleted {
					drop = append(drop, sid)
				} else {
					track = append(track, sid)
				}
			}
			for _, m := range res.Machines {
				for _, i := range m.Instances {
					for _, w := range i.Workspaces {
						for _, s := range w.Sessions {
							if s.SessionID == "" {
								continue
							}
							track = append(track, s.SessionID)
							meta[s.SessionID] = muxSessionRef{
								instanceID:    inst.id,
								machineID:     machineID,
								machineName:   m.Hostname,
								workspace:     w.WorkspaceID,
								workspaceName: w.Name,
								title:         s.Title,
								activity:      s.Activity,
							}
						}
					}
				}
			}
		}
	}
	if len(track) == 0 && len(drop) == 0 {
		return
	}
	r.liveMuxMu.Lock()
	for _, id := range track {
		if m, ok := meta[id]; ok {
			r.muxSessions[id] = m
			continue
		}
		if _, ok := r.muxSessions[id]; !ok {
			r.muxSessions[id] = muxSessionRef{instanceID: inst.id, machineID: machineID}
		}
	}
	for _, id := range drop {
		delete(r.muxSessions, id)
	}
	r.liveMuxMu.Unlock()
}

type muxHistFrame struct {
	s   int64
	raw []byte
}

// muxHistory is the durable replay buffer of one channel; it outlives the
// channel connection so a reconnect can resume.
type muxHistory struct {
	mu     sync.Mutex
	frames []muxHistFrame
}

func (h *muxHistory) append(s int64, raw []byte) {
	h.mu.Lock()
	h.frames = append(h.frames, muxHistFrame{s: s, raw: append([]byte(nil), raw...)})
	if len(h.frames) > muxHistoryWindow {
		h.frames = h.frames[len(h.frames)-muxHistoryWindow:]
	}
	h.mu.Unlock()
}

// muxChannel is one attached browser connection on an instance.
type muxChannel struct {
	c      int64
	conn   *websocket.Conn
	sendMu sync.Mutex
	hist   *muxHistory
}

// muxInstance is one registered gen daemon mux connection.
type muxInstance struct {
	id      string
	account string
	conn    *websocket.Conn
	sendMu  sync.Mutex

	mu        sync.Mutex
	nextC     int64
	lastC     int64
	lastHistC int64
	channels  map[int64]*muxChannel
	histories map[int64]*muxHistory
}

// handleLiveMux authenticates the caller (Authorization header or ?token=
// query — browser WebSockets cannot set headers) and dispatches by role.
func (r *Router) handleLiveMux(w http.ResponseWriter, req *http.Request) {
	q := req.URL.Query()
	if req.Header.Get("Authorization") == "" && q.Get("token") != "" {
		req.Header.Set("Authorization", "Bearer "+q.Get("token"))
	}
	account, err := bearerAccountJWT(req, r.JWTSigningKey)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "missing_token"})
		return
	}
	instanceID := q.Get("i")
	if instanceID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "missing_instance"})
		return
	}
	if q.Get("role") == "instance" {
		r.handleMuxInstance(w, req, instanceID, account)
		return
	}
	r.handleMuxAttach(w, req, instanceID, account)
}

// handleMuxInstance registers the daemon connection and pumps its frames to
// the addressed channels, recording each frame in the channel history.
func (r *Router) handleMuxInstance(w http.ResponseWriter, req *http.Request, instanceID, account string) {
	conn, err := liveUpgrader.Upgrade(w, req, nil)
	if err != nil {
		r.Logger.Warn("live mux: instance upgrade failed", "error", err)
		return
	}
	inst := &muxInstance{
		id:        instanceID,
		account:   account,
		conn:      conn,
		nextC:     1,
		channels:  make(map[int64]*muxChannel),
		histories: make(map[int64]*muxHistory),
	}
	r.liveMuxMu.Lock()
	if old, ok := r.liveMuxInstances[instanceID]; ok {
		old.conn.Close()
	}
	r.liveMuxInstances[instanceID] = inst
	r.liveMuxMu.Unlock()
	r.Logger.Info("live mux instance registered", "instance", instanceID, "account", account)

	for {
		mt, raw, err := conn.ReadMessage()
		if err != nil {
			break
		}
		if mt == websocket.BinaryMessage {
			bf, derr := relay.DecodeBinary(raw)
			if derr != nil {
				continue
			}
			inst.mu.Lock()
			ch := inst.channels[int64(bf.ChannelID)]
			inst.mu.Unlock()
			if ch == nil {
				continue
			}
			ch.sendMu.Lock()
			werr := ch.conn.WriteMessage(websocket.BinaryMessage, raw) // VERBATIM
			ch.sendMu.Unlock()
			if werr != nil {
				inst.mu.Lock()
				delete(inst.channels, ch.c)
				inst.mu.Unlock()
				ch.conn.Close()
			}
			continue
		}
		f, derr := relay.DecodeFrame(raw)
		if derr != nil {
			continue
		}
		r.observeMuxSessionFrame(inst, f.F)
		inst.mu.Lock()
		ch := inst.channels[f.C]
		inst.mu.Unlock()
		if ch == nil {
			continue
		}
		// History append and live write share sendMu so a concurrent resume
		// replay (which also holds sendMu) can neither duplicate nor reorder.
		ch.sendMu.Lock()
		ch.hist.append(f.S, raw)
		werr := ch.conn.WriteMessage(websocket.TextMessage, raw)
		ch.sendMu.Unlock()
		inst.mu.Lock()
		inst.lastHistC = ch.c
		inst.mu.Unlock()
		if werr != nil {
			inst.mu.Lock()
			delete(inst.channels, ch.c)
			inst.mu.Unlock()
			ch.conn.Close()
		}
	}

	r.liveMuxMu.Lock()
	if r.liveMuxInstances[instanceID] == inst {
		delete(r.liveMuxInstances, instanceID)
	}
	r.liveMuxMu.Unlock()
	inst.mu.Lock()
	for _, ch := range inst.channels {
		ch.conn.Close()
	}
	inst.channels = make(map[int64]*muxChannel)
	inst.mu.Unlock()
	r.Logger.Info("live mux instance disconnected", "instance", instanceID)
}

// handleMuxAttach upgrades a browser channel onto a registered instance.
// Foreign accounts are refused 403, unknown instances 404. GSM assigns c.
func (r *Router) handleMuxAttach(w http.ResponseWriter, req *http.Request, instanceID, account string) {
	r.liveMuxMu.Lock()
	inst := r.liveMuxInstances[instanceID]
	r.liveMuxMu.Unlock()
	if inst == nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "instance_not_live"})
		return
	}
	if inst.account != account {
		r.Logger.Warn("live mux attach refused: foreign account", "instance", instanceID)
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "instance_not_yours"})
		return
	}
	conn, err := liveUpgrader.Upgrade(w, req, nil)
	if err != nil {
		r.Logger.Warn("live mux: attach upgrade failed", "error", err)
		return
	}
	defer conn.Close()

	inst.mu.Lock()
	c := inst.nextC
	inst.nextC++
	hist := &muxHistory{}
	inst.histories[c] = hist
	ch := &muxChannel{c: c, conn: conn, hist: hist}
	inst.channels[c] = ch
	inst.lastC = c
	inst.mu.Unlock()
	defer func() {
		inst.mu.Lock()
		delete(inst.channels, c)
		inst.mu.Unlock()
	}()

	for {
		mt, raw, err := conn.ReadMessage()
		if err != nil {
			return
		}
		if mt == websocket.BinaryMessage {
			bf, derr := relay.DecodeBinary(raw)
			if derr != nil {
				continue
			}
			out := relay.EncodeBinary(relay.BinaryFrame{Kind: bf.Kind, ChannelID: uint64(ch.c), Seq: bf.Seq, Payload: bf.Payload})
			inst.sendMu.Lock()
			werr := inst.conn.WriteMessage(websocket.BinaryMessage, out)
			inst.sendMu.Unlock()
			if werr != nil {
				return
			}
			continue
		}
		f, derr := relay.DecodeFrame(raw)
		if derr != nil {
			continue
		}
		var rpc struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params struct {
				From int64 `json:"from"`
			} `json:"params"`
		}
		if json.Unmarshal(f.F, &rpc) == nil && rpc.Method == "_gen/resume" && len(rpc.ID) > 0 {
			if !r.muxResume(inst, ch, f.C, rpc.ID, rpc.Params.From) {
				return
			}
			continue
		}
		out, eerr := relay.EncodeFrame(relay.Frame{I: inst.id, C: ch.c, S: f.S, F: f.F})
		if eerr != nil {
			continue
		}
		inst.sendMu.Lock()
		werr := inst.conn.WriteMessage(websocket.TextMessage, out)
		inst.sendMu.Unlock()
		if werr != nil {
			return
		}
	}
}

// muxResume answers a relay-level _gen/resume from channel history: frames
// with seq > from replay verbatim, then a JSON-RPC result {replayed:n}; an
// anchor below the retained window answers {snapshot_required:true}. The
// browser transport always sends c=0, so a c with no history falls back to
// the instance's most recent channel (single-tab wave-1 seam). Returns false
// when the client connection died.
func (r *Router) muxResume(inst *muxInstance, ch *muxChannel, wantC int64, id json.RawMessage, from int64) bool {
	inst.mu.Lock()
	hist := inst.histories[wantC]
	if hist == nil {
		hist = inst.histories[inst.lastHistC]
	}
	inst.mu.Unlock()

	var frames []muxHistFrame
	if hist != nil {
		hist.mu.Lock()
		frames = append(frames, hist.frames...)
		hist.mu.Unlock()
	}

	ch.sendMu.Lock()
	defer ch.sendMu.Unlock()

	snapshot := len(frames) > 0 && from >= 0 && from+1 < frames[0].s
	replayed := 0
	anchor := from
	if !snapshot {
		for _, fr := range frames {
			if fr.s <= from {
				continue
			}
			if err := ch.conn.WriteMessage(websocket.TextMessage, fr.raw); err != nil {
				return false
			}
			replayed++
			anchor = fr.s
		}
	}
	result := map[string]any{"replayed": replayed}
	if snapshot {
		result = map[string]any{"snapshot_required": true}
	}
	reply, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": jsonNumber(id), "result": result})
	env, err := relay.EncodeFrame(relay.Frame{I: inst.id, C: ch.c, S: anchor, F: reply})
	if err != nil {
		return false
	}
	return ch.conn.WriteMessage(websocket.TextMessage, env) == nil
}
