package relay

import (
	"bytes"
	"encoding/json"
	"testing"
	"time"
)

func TestMuxFrame(t *testing.T) {
	raw := []byte(`{"jsonrpc":"2.0","id":7,"method":"session/prompt","params":{"sessionId":"s-1","prompt":[{"type":"text","text":"hi"}]}}`)
	in := Frame{I: "m1/dev", C: 12, S: 348, F: raw}
	enc, err := EncodeFrame(in)
	if err != nil {
		t.Fatalf("EncodeFrame: %v", err)
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(enc, &obj); err != nil {
		t.Fatalf("encoded frame is not a JSON object: %v", err)
	}
	if len(obj) != 4 {
		t.Fatalf("envelope must have exactly 4 fields, got %d", len(obj))
	}
	for _, k := range []string{"i", "c", "s", "f"} {
		if _, ok := obj[k]; !ok {
			t.Fatalf("envelope missing field %q", k)
		}
	}
	out, err := DecodeFrame(enc)
	if err != nil {
		t.Fatalf("DecodeFrame: %v", err)
	}
	if out.I != in.I || out.C != in.C || out.S != in.S {
		t.Fatalf("header mismatch: got %+v want i=%s c=%d s=%d", out, in.I, in.C, in.S)
	}
	if !bytes.Equal(out.F, in.F) {
		t.Fatalf("f not preserved byte-for-byte:\n got %s\nwant %s", out.F, in.F)
	}
	if _, err := DecodeFrame([]byte(`{"i":"m1/dev","c":1,"s":1}`)); err == nil {
		t.Fatal("decode must reject a frame missing f")
	}
}

func TestPing15s(t *testing.T) {
	if PingInterval != 15*time.Second {
		t.Fatalf("PingInterval = %v, want 15s", PingInterval)
	}
}

func TestDurableResume(t *testing.T) {
	const (
		interruptions = 20
		framesPerLeg  = 7
	)
	h := NewHistory(100)
	const inst = "m1/dev"
	var got []int64 // every seq the consumer has seen, in delivery order
	lastAck := int64(-1)
	for leg := 0; leg < interruptions; leg++ {
		var legSeqs []int64
		for n := 0; n < framesPerLeg; n++ {
			seq, err := h.Append(inst, 3, []byte(`{"jsonrpc":"2.0","method":"session/update"}`))
			if err != nil {
				t.Fatalf("leg %d append %d: %v", leg, n, err)
			}
			legSeqs = append(legSeqs, seq)
		}
		// Consumer acks all but the last frame, then the link drops.
		lastAck = legSeqs[len(legSeqs)-2]
		entries, snapshot, err := h.Replay(inst, 3, lastAck)
		if err != nil {
			t.Fatalf("leg %d replay: %v", leg, err)
		}
		if snapshot {
			t.Fatalf("leg %d: unexpected snapshot_required within window", leg)
		}
		got = append(got, legSeqs[:len(legSeqs)-1]...) // acked in order before the drop
		got = append(got, seqsOf(entries)...)          // replayed after resume
	}
	// Counter: duplicates and gaps across all 20 resumes.
	dups, gaps := 0, 0
	for i := 1; i < len(got); i++ {
		if got[i] == got[i-1] {
			dups++
		} else if got[i] != got[i-1]+1 {
			gaps++
		}
	}
	if dups != 0 || gaps != 0 {
		t.Fatalf("resume counters: duplicates=%d gaps=%d, want 0/0 (frames=%d)", dups, gaps, len(got))
	}
	if len(got) != interruptions*framesPerLeg {
		t.Fatalf("replayed %d frames, want %d", len(got), interruptions*framesPerLeg)
	}
}

func seqsOf(entries []Entry) []int64 {
	out := make([]int64, len(entries))
	for i, e := range entries {
		out[i] = e.S
	}
	return out
}

func TestCreditBackpressure(t *testing.T) {
	const (
		window  = 4
		credits = 4
		sends   = 10
	)
	// Slow consumer: sends 10 frames, acks only up to seq 2.
	slow := NewCredit(window, credits)
	for s := int64(0); s < sends; s++ {
		if err := slow.Send(s); err != nil {
			t.Fatalf("slow send %d: %v", s, err)
		}
	}
	if err := slow.Ack(2); err != nil {
		t.Fatalf("slow ack: %v", err)
	}
	behind, lastSeq, win := slow.Behind()
	if !behind {
		t.Fatal("slow consumer must be flagged behind")
	}
	if lastSeq != sends-1 || win != window {
		t.Fatalf("behind params = {last_seq:%d, window:%d}, want {last_seq:%d, window:%d}", lastSeq, win, sends-1, window)
	}
	notif, err := EncodeFrame(Frame{I: "m1/dev", C: 3, S: 0, F: BehindNotification(lastSeq, win)})
	if err != nil {
		t.Fatalf("encode behind notification: %v", err)
	}
	var m map[string]any
	if err := json.Unmarshal(notif, &m); err != nil {
		t.Fatalf("behind notification not JSON: %v", err)
	}
	f, _ := m["f"].(map[string]any)
	if f["method"] != "_gen/behind" {
		t.Fatalf("behind notification method = %v, want _gen/behind", f["method"])
	}
	p, _ := f["params"].(map[string]any)
	if p["last_seq"] != float64(sends-1) || p["window"] != float64(window) {
		t.Fatalf("behind params = %v, want last_seq=%d window=%d", p, sends-1, window)
	}

	// Caught-up consumer: acks every frame it receives.
	fast := NewCredit(window, credits)
	for s := int64(0); s < sends; s++ {
		if err := fast.Send(s); err != nil {
			t.Fatalf("fast send %d: %v", s, err)
		}
		if err := fast.Ack(s); err != nil {
			t.Fatalf("fast ack %d: %v", s, err)
		}
	}
	if behind, _, _ := fast.Behind(); behind {
		t.Fatal("caught-up consumer must not be flagged behind")
	}
}
