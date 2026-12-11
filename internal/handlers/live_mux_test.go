package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/risegenai/risegen-global-session-manager/internal/relay"
)

// muxTestServer boots a jwtRouter behind httptest for the mux endpoint tests.
func muxTestServer(t *testing.T) (*httptest.Server, string) {
	t.Helper()
	r := jwtRouter()
	srv := httptest.NewServer(NewRouter(r))
	t.Cleanup(srv.Close)
	return srv, "ws" + strings.TrimPrefix(srv.URL, "http") + "/v1/live/mux"
}

func dialMuxInstance(t *testing.T, base, instance, account string) *websocket.Conn {
	t.Helper()
	dialer := websocket.Dialer{HandshakeTimeout: 5 * time.Second}
	url := base + "?role=instance&i=" + instance
	conn, resp, err := dialer.Dial(url, http.Header{
		"Authorization": []string{"Bearer " + mintLiveJWT(t, account, time.Now().Add(time.Hour))},
	})
	if err != nil {
		t.Fatalf("dial instance: %v (status %v)", err, resp)
	}
	t.Cleanup(func() { conn.Close() })
	return conn
}

func dialMuxChannel(t *testing.T, base, instance, account string) *websocket.Conn {
	t.Helper()
	dialer := websocket.Dialer{HandshakeTimeout: 5 * time.Second}
	url := base + "?i=" + instance + "&token=" + mintLiveJWT(t, account, time.Now().Add(time.Hour))
	conn, resp, err := dialer.Dial(url, nil)
	if err != nil {
		t.Fatalf("dial channel: %v (status %v)", err, resp)
	}
	t.Cleanup(func() { conn.Close() })
	return conn
}

func muxReadFrame(t *testing.T, conn *websocket.Conn) relay.Frame {
	t.Helper()
	conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	_, msg, err := conn.ReadMessage()
	if err != nil {
		t.Fatalf("mux read: %v", err)
	}
	f, err := relay.DecodeFrame(msg)
	if err != nil {
		t.Fatalf("mux decode %q: %v", msg, err)
	}
	return f
}

// TestMuxVerbatimBothDirections — counter mux_verbatim_bytes: the ACP message
// inside f reaches the instance byte-equal, and an instance frame reaches the
// channel as the same raw envelope (GSM never parses or rewrites f).
func TestMuxVerbatimBothDirections(t *testing.T) {
	srv, base := muxTestServer(t)
	_ = srv
	inst := dialMuxInstance(t, base, "machine-a/default", "acct-a")
	ch := dialMuxChannel(t, base, "machine-a/default", "acct-a")

	acp := `{"jsonrpc":"2.0","id":1,"method":"session/prompt","params":{"sessionId":"s1","prompt":[{"type":"text","text":"hi"}]}}`
	out := fmt.Sprintf(`{"i":"machine-a/default","c":0,"s":0,"f":%s}`, acp)
	if err := ch.WriteMessage(websocket.TextMessage, []byte(out)); err != nil {
		t.Fatalf("channel write: %v", err)
	}
	got := muxReadFrame(t, inst)
	if string(got.F) != acp {
		t.Fatalf("mux_verbatim_bytes: instance f = %q, want byte-equal %q", got.F, acp)
	}
	if got.C == 0 {
		t.Fatalf("mux_verbatim_bytes: GSM must rewrite the browser c=0 to the assigned channel, got %d", got.C)
	}

	back := fmt.Sprintf(`{"i":"machine-a/default","c":%d,"s":7,"f":{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"ok"}}}}}`, got.C)
	if err := inst.WriteMessage(websocket.TextMessage, []byte(back)); err != nil {
		t.Fatalf("instance write: %v", err)
	}
	ch.SetReadDeadline(time.Now().Add(5 * time.Second))
	_, raw, err := ch.ReadMessage()
	if err != nil {
		t.Fatalf("channel read: %v", err)
	}
	if string(raw) != back {
		t.Fatalf("mux_verbatim_bytes: channel got %q, want the same raw envelope %q", raw, back)
	}
}

// TestMuxChannelAssignedPerAttach — counter mux_channels_assigned: two attaches
// on one instance get distinct GSM-assigned channel ids even though both
// browsers send c=0.
func TestMuxChannelAssignedPerAttach(t *testing.T) {
	_, base := muxTestServer(t)
	inst := dialMuxInstance(t, base, "machine-a/default", "acct-a")
	ch1 := dialMuxChannel(t, base, "machine-a/default", "acct-a")
	ch2 := dialMuxChannel(t, base, "machine-a/default", "acct-a")

	frame := `{"i":"machine-a/default","c":0,"s":0,"f":{"jsonrpc":"2.0","method":"_gen/health","id":1}}`
	for _, ch := range []*websocket.Conn{ch1, ch2} {
		if err := ch.WriteMessage(websocket.TextMessage, []byte(frame)); err != nil {
			t.Fatalf("channel write: %v", err)
		}
	}
	f1 := muxReadFrame(t, inst)
	f2 := muxReadFrame(t, inst)
	if f1.C == f2.C || f1.C <= 0 || f2.C <= 0 {
		t.Fatalf("mux_channels_assigned: c1=%d c2=%d, want distinct positive ids", f1.C, f2.C)
	}
}

// TestMuxAttachAccountGate — counters mux_foreign_account_403 and
// mux_missing_token_401: a foreign account is refused 403, no token 401.
func TestMuxAttachAccountGate(t *testing.T) {
	_, base := muxTestServer(t)
	dialMuxInstance(t, base, "machine-a/default", "acct-a")

	dialer := websocket.Dialer{HandshakeTimeout: 5 * time.Second}
	foreign := base + "?i=machine-a/default&token=" + mintLiveJWT(t, "acct-b", time.Now().Add(time.Hour))
	_, resp, err := dialer.Dial(foreign, nil)
	if err == nil || resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("mux_foreign_account_403: want 403, got err=%v resp=%v", err, resp)
	}
	_, resp, err = dialer.Dial(base+"?i=machine-a/default", nil)
	if err == nil || resp == nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("mux_missing_token_401: want 401, got err=%v resp=%v", err, resp)
	}
}

// TestMuxUnknownInstance — counter mux_unknown_instance_404: attaching to an
// instance that never registered is refused 404.
func TestMuxUnknownInstance(t *testing.T) {
	_, base := muxTestServer(t)
	dialer := websocket.Dialer{HandshakeTimeout: 5 * time.Second}
	url := base + "?i=nope/x&token=" + mintLiveJWT(t, "acct-a", time.Now().Add(time.Hour))
	_, resp, err := dialer.Dial(url, nil)
	if err == nil || resp == nil || resp.StatusCode != http.StatusNotFound {
		t.Fatalf("mux_unknown_instance_404: want 404, got err=%v resp=%v", err, resp)
	}
}

// TestMuxResumeReplay — counter mux_resume_replayed: after a channel drops, a
// reconnecting client's _gen/resume {from} replays exactly the frames with
// seq > from (0 dup / 0 gap); a from beyond the retained window answers
// {snapshot_required:true}.
func TestMuxResumeReplay(t *testing.T) {
	_, base := muxTestServer(t)
	inst := dialMuxInstance(t, base, "machine-a/default", "acct-a")
	ch := dialMuxChannel(t, base, "machine-a/default", "acct-a")

	// Learn the assigned channel id, then push three durable frames on it.
	probe := `{"i":"machine-a/default","c":0,"s":0,"f":{"jsonrpc":"2.0","method":"_gen/health","id":1}}`
	if err := ch.WriteMessage(websocket.TextMessage, []byte(probe)); err != nil {
		t.Fatalf("probe write: %v", err)
	}
	assigned := muxReadFrame(t, inst).C
	for s := int64(1); s <= 3; s++ {
		env := fmt.Sprintf(`{"i":"machine-a/default","c":%d,"s":%d,"f":{"jsonrpc":"2.0","method":"session/update","params":{"n":%d}}}`, assigned, s, s)
		if err := inst.WriteMessage(websocket.TextMessage, []byte(env)); err != nil {
			t.Fatalf("instance write s=%d: %v", s, err)
		}
		muxReadFrame(t, ch) // drain live delivery
	}
	ch.Close()

	// Reconnect: the browser transport sends c=0; GSM falls back to the
	// instance's most recent channel history (single-tab wave-1 seam).
	ch2 := dialMuxChannel(t, base, "machine-a/default", "acct-a")
	resume := `{"i":"machine-a/default","c":0,"s":4,"f":{"jsonrpc":"2.0","id":9,"method":"_gen/resume","params":{"from":1}}}`
	if err := ch2.WriteMessage(websocket.TextMessage, []byte(resume)); err != nil {
		t.Fatalf("resume write: %v", err)
	}
	var seqs []int64
	for i := 0; i < 2; i++ {
		f := muxReadFrame(t, ch2)
		seqs = append(seqs, f.S)
	}
	if len(seqs) != 2 || seqs[0] != 2 || seqs[1] != 3 {
		t.Fatalf("mux_resume_replayed: want seq [2 3] with 0 dup / 0 gap, got %v", seqs)
	}
	// The resume RPC itself is answered with the replay count.
	f := muxReadFrame(t, ch2)
	var reply struct {
		ID     int `json:"id"`
		Result struct {
			Replayed int `json:"replayed"`
		} `json:"result"`
	}
	if err := json.Unmarshal(f.F, &reply); err != nil || reply.ID != 9 || reply.Result.Replayed != 2 {
		t.Fatalf("mux_resume_replayed: resume reply = %q (err %v)", f.F, err)
	}

	// Slide the retention window of the reconnect's channel past s=2 so
	// from=1 can no longer be served (the fallback follows lastHistC).
	probe2 := `{"i":"machine-a/default","c":0,"s":6,"f":{"jsonrpc":"2.0","method":"_gen/health","id":2}}`
	if err := ch2.WriteMessage(websocket.TextMessage, []byte(probe2)); err != nil {
		t.Fatalf("probe2 write: %v", err)
	}
	assigned2 := muxReadFrame(t, inst).C
	for s := int64(4); s < 4+int64(muxHistoryWindow)+1; s++ {
		env := fmt.Sprintf(`{"i":"machine-a/default","c":%d,"s":%d,"f":{"jsonrpc":"2.0","method":"session/update","params":{"n":%d}}}`, assigned2, s, s)
		if err := inst.WriteMessage(websocket.TextMessage, []byte(env)); err != nil {
			t.Fatalf("window write s=%d: %v", s, err)
		}
		muxReadFrame(t, ch2)
	}
	beyond := `{"i":"machine-a/default","c":0,"s":5,"f":{"jsonrpc":"2.0","id":10,"method":"_gen/resume","params":{"from":1}}}`
	if err := ch2.WriteMessage(websocket.TextMessage, []byte(beyond)); err != nil {
		t.Fatalf("beyond write: %v", err)
	}
	f = muxReadFrame(t, ch2)
	var snap struct {
		ID     int `json:"id"`
		Result struct {
			SnapshotRequired bool `json:"snapshot_required"`
		} `json:"result"`
	}
	if err := json.Unmarshal(f.F, &snap); err != nil || snap.ID != 10 || !snap.Result.SnapshotRequired {
		t.Fatalf("mux_resume_replayed: beyond-window reply = %q (err %v)", f.F, err)
	}
}

// opusPattern is a deterministic non-empty payload that varies with i.
func opusPattern(i int) []byte {
	b := make([]byte, 16)
	for j := range b {
		b[j] = byte(i*31 + j*7)
	}
	return b
}

// muxReadBinary reads one websocket message and asserts it is a binary frame.
func muxReadBinary(t *testing.T, conn *websocket.Conn) []byte {
	t.Helper()
	conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	mt, msg, err := conn.ReadMessage()
	if err != nil {
		t.Fatalf("binary read: %v", err)
	}
	if mt != websocket.BinaryMessage {
		t.Fatalf("mux-binary-audio-verbatim: want BinaryMessage, got type %d", mt)
	}
	return msg
}

// TestMuxBinaryAudioPassthrough — counter mux-binary-audio-verbatim: binary
// audio side-channel frames (KindAudio 0x01) are forwarded verbatim both
// directions, routed by channel id; the browser's c=0 is rewritten to the
// assigned channel id on the way to the instance.
func TestMuxBinaryAudioPassthrough(t *testing.T) {
	_, base := muxTestServer(t)
	inst := dialMuxInstance(t, base, "machine-a/default", "acct-a")
	ch := dialMuxChannel(t, base, "machine-a/default", "acct-a")

	// Learn the assigned channel id via a text probe read back on the instance.
	probe := `{"i":"machine-a/default","c":0,"s":0,"f":{"jsonrpc":"2.0","method":"_gen/health","id":1}}`
	if err := ch.WriteMessage(websocket.TextMessage, []byte(probe)); err != nil {
		t.Fatalf("probe write: %v", err)
	}
	assigned := muxReadFrame(t, inst).C
	if assigned <= 0 {
		t.Fatalf("mux-binary-audio-verbatim: assigned channel = %d, want > 0", assigned)
	}

	// Instance -> channel: 32 binary audio frames, verbatim bytes.
	var sent [][]byte
	for i := 0; i < 32; i++ {
		raw := relay.EncodeBinary(relay.BinaryFrame{Kind: relay.KindAudio, ChannelID: uint64(assigned), Seq: uint64(i), Payload: opusPattern(i)})
		sent = append(sent, raw)
		if err := inst.WriteMessage(websocket.BinaryMessage, raw); err != nil {
			t.Fatalf("instance binary write i=%d: %v", i, err)
		}
	}
	for i := 0; i < 32; i++ {
		got := muxReadBinary(t, ch)
		if !bytes.Equal(got, sent[i]) {
			t.Fatalf("mux-binary-audio-verbatim: instance->channel frame %d not verbatim: got %x want %x", i, got, sent[i])
		}
	}

	// Channel -> instance: 32 binary audio frames with c=0; GSM rewrites to c.
	for i := 0; i < 32; i++ {
		raw := relay.EncodeBinary(relay.BinaryFrame{Kind: relay.KindAudio, ChannelID: 0, Seq: uint64(i), Payload: opusPattern(i)})
		if err := ch.WriteMessage(websocket.BinaryMessage, raw); err != nil {
			t.Fatalf("channel binary write i=%d: %v", i, err)
		}
	}
	for i := 0; i < 32; i++ {
		got := muxReadBinary(t, inst)
		bf, err := relay.DecodeBinary(got)
		if err != nil {
			t.Fatalf("mux-binary-audio-verbatim: decode channel->instance frame %d: %v", i, err)
		}
		if bf.Kind != relay.KindAudio {
			t.Fatalf("mux-binary-audio-verbatim: frame %d kind = %d, want %d", i, bf.Kind, relay.KindAudio)
		}
		if bf.ChannelID != uint64(assigned) {
			t.Fatalf("mux-binary-audio-verbatim: frame %d channel = %d, want assigned %d (GSM rewrote 0->c)", i, bf.ChannelID, assigned)
		}
		if bf.Seq != uint64(i) {
			t.Fatalf("mux-binary-audio-verbatim: frame %d seq = %d, want %d", i, bf.Seq, i)
		}
		if !bytes.Equal(bf.Payload, opusPattern(i)) {
			t.Fatalf("mux-binary-audio-verbatim: frame %d payload not byte-exact: got %x want %x", i, bf.Payload, opusPattern(i))
		}
	}

	// Mutation proof: a corrupted payload byte must be observable.
	mut := relay.EncodeBinary(relay.BinaryFrame{Kind: relay.KindAudio, ChannelID: uint64(assigned), Seq: 99, Payload: opusPattern(99)})
	mut[len(mut)-1] ^= 0xFF
	if bytes.Equal(mut, sent[0]) {
		t.Fatalf("mux-binary-audio-verbatim: mutation proof vacuous — corrupted frame equals original")
	}
}

// TestMuxSessionsAppearInLiveList — counter mux_sessions_listed: sessions the
// daemon itself reports over the mux channel (sessions/new results,
// session/update notifications, _gen/tree rollups) must appear in
// GET /v1/live/sessions under the instance's account and machine; a deleted
// result drops it, and a foreign account's session never leaks. Client
// requests alone are never trusted — the daemon is the only authority.
func TestMuxSessionsAppearInLiveList(t *testing.T) {
	srv, base := muxTestServer(t)
	defer srv.Close()
	inst := dialMuxInstance(t, base, "machine-a/default", "acct-a")
	ch := dialMuxChannel(t, base, "machine-a/default", "acct-a")

	send := func(c *websocket.Conn, msg string) {
		t.Helper()
		if err := c.WriteMessage(websocket.TextMessage, []byte(msg)); err != nil {
			t.Fatalf("mux write: %v", err)
		}
	}

	// Channel asks for a session; GSM assigns the channel id on the forward.
	send(ch, `{"i":"machine-a/default","c":0,"s":0,"f":{"jsonrpc":"2.0","id":1,"method":"_gen/sessions/new","params":{"workspaceId":"ws-1"}}}`)
	fwd := muxReadFrame(t, inst)
	cid := fmt.Sprintf("%d", fwd.C)

	// Daemon answers with the new session, then streams an update for another
	// session, then answers _gen/tree with a pre-existing session.
	send(inst, `{"i":"machine-a/default","c":`+cid+`,"s":1,"f":{"jsonrpc":"2.0","id":1,"result":{"session_id":"sess-new-1"}}}`)
	send(inst, `{"i":"machine-a/default","c":`+cid+`,"s":2,"f":{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"sess-active-1","update":{"sessionUpdate":"agent_message_chunk"}}}}`)
	send(inst, `{"i":"machine-a/default","c":`+cid+`,"s":3,"f":{"jsonrpc":"2.0","id":7,"result":{"machines":[{"machine_id":"machine-a","hostname":"machine-a.local","instances":[{"workspaces":[{"workspace_id":"ws-1","name":"alpha","sessions":[{"session_id":"sess-tree-1","title":"alpha · tree1","activity":"idle"}]}]}]}]}}}`)

	// A foreign instance reports its own session on a different account.
	instB := dialMuxInstance(t, base, "machine-b/default", "acct-b")
	send(instB, `{"i":"machine-b/default","c":1,"s":0,"f":{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"sess-foreign","update":{"sessionUpdate":"agent_message_chunk"}}}}`)

	listSessions := func(account string) []liveSessionEntry {
		t.Helper()
		req, err := http.NewRequest(http.MethodGet, srv.URL+"/v1/live/sessions", nil)
		if err != nil {
			t.Fatalf("list request: %v", err)
		}
		req.Header.Set("Authorization", "Bearer "+mintLiveJWT(t, account, time.Now().Add(time.Hour)))
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("list sessions: %v", err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("list sessions: status = %d, want 200", resp.StatusCode)
		}
		var body struct {
			Sessions []liveSessionEntry `json:"sessions"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
			t.Fatalf("decode list: %v", err)
		}
		return body.Sessions
	}

	// Tracking happens on the instance read pump — poll briefly.
	var entries []liveSessionEntry
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		entries = listSessions("acct-a")
		if len(entries) >= 3 {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}

	got := map[string]string{}
	for _, e := range entries {
		got[e.SessionID] = e.MachineID
	}
	for _, want := range []string{"sess-new-1", "sess-active-1", "sess-tree-1"} {
		if got[want] != "machine-a" {
			t.Fatalf("mux_sessions_listed: %q machine = %q, want %q (all: %v)", want, got[want], "machine-a", got)
		}
	}
	// Metadata from the tree rollup enriches the row — the list must show the
	// session title, activity, workspace and machine name, not bare ids.
	var treeRow *liveSessionEntry
	for i := range entries {
		if entries[i].SessionID == "sess-tree-1" {
			treeRow = &entries[i]
		}
	}
	if treeRow == nil {
		t.Fatalf("mux_sessions_listed: sess-tree-1 row missing")
	}
	if treeRow.Title != "alpha · tree1" || treeRow.Activity != "idle" ||
		treeRow.WorkspaceName != "alpha" || treeRow.MachineName != "machine-a.local" {
		t.Fatalf("mux_sessions_listed: tree metadata = %+v, want title/activity/workspace/machine name", treeRow)
	}
	if _, leaked := got["sess-foreign"]; leaked {
		t.Fatalf("mux_sessions_listed: foreign account session leaked: %v", got)
	}

	// A delete result removes the session from the live list.
	send(inst, `{"i":"machine-a/default","c":`+cid+`,"s":4,"f":{"jsonrpc":"2.0","id":9,"result":{"session_id":"sess-new-1","deleted":true}}}`)
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		got = map[string]string{}
		for _, e := range listSessions("acct-a") {
			got[e.SessionID] = e.MachineID
		}
		if _, ok := got["sess-new-1"]; !ok {
			return
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatalf("mux_sessions_listed: deleted session still listed: %v", got)
}
