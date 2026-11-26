package relay

import (
	"encoding/json"
	"fmt"
	"sync"
)

// Credit tracks per-channel credit-based backpressure: the relay never
// grows an unbounded queue; a consumer that falls behind is told via a
// _gen/behind notification and resynchronised through the resume path.
type Credit struct {
	mu     sync.Mutex
	window int
	credit int
	sent   int64 // frames sent so far (next seq == sent)
	acked  int64 // highest seq acknowledged, -1 before the first ack
}

// NewCredit returns a tracker with the given replay window and initial credit.
func NewCredit(window, credit int) *Credit {
	if window <= 0 {
		window = 1
	}
	if credit <= 0 {
		credit = 1
	}
	return &Credit{window: window, credit: credit, acked: -1}
}

// Send records one frame sent on the channel; seq must be the next in order.
func (cr *Credit) Send(seq int64) error {
	cr.mu.Lock()
	defer cr.mu.Unlock()
	if seq != cr.sent {
		return fmt.Errorf("relay: credit send out of order: got seq %d, want %d", seq, cr.sent)
	}
	cr.sent++
	return nil
}

// Ack records the consumer acknowledging all frames up to and including seq.
func (cr *Credit) Ack(seq int64) error {
	cr.mu.Lock()
	defer cr.mu.Unlock()
	if seq < cr.acked || seq >= cr.sent {
		return fmt.Errorf("relay: credit ack %d out of range [acked=%d, sent=%d)", seq, cr.acked, cr.sent)
	}
	cr.acked = seq
	return nil
}

// Behind reports whether the consumer is behind: more than credit frames are
// outstanding, or the outstanding run exceeds the replay window. It returns
// the params for the _gen/behind notification: last_seq (latest sent) and window.
func (cr *Credit) Behind() (bool, int64, int) {
	cr.mu.Lock()
	defer cr.mu.Unlock()
	outstanding := cr.sent - cr.acked - 1
	if outstanding > int64(cr.credit) || outstanding > int64(cr.window) {
		return true, cr.sent - 1, cr.window
	}
	return false, cr.sent - 1, cr.window
}

// BehindNotification builds the _gen/behind JSON-RPC notification payload.
func BehindNotification(lastSeq int64, window int) json.RawMessage {
	b, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"method":  "_gen/behind",
		"params":  map[string]any{"last_seq": lastSeq, "window": window},
	})
	return b
}
