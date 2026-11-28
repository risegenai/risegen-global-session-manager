package handlers

import (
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
