package relay

import (
	"encoding/json"
	"fmt"
	"sync"
)

// Entry is one durable history record: a frame at seq S.
type Entry struct {
	S int64
	F json.RawMessage
}

// History is the append-only durable log keyed (instance, channel).
// Per channel, seq is monotonic from 0; the log keeps a bounded replay
// window, and replay returns seq > from in order (0 dup / 0 gap).
type History struct {
	mu     sync.Mutex
	window int
	chans  map[string]*channelLog
}

type channelLog struct {
	next    int64
	entries []Entry
}

// NewHistory returns a History retaining the most recent window frames per channel.
func NewHistory(window int) *History {
	if window <= 0 {
		window = 1
	}
	return &History{window: window, chans: map[string]*channelLog{}}
}

func chanKey(i string, c int64) string { return fmt.Sprintf("%s\x00%d", i, c) }

// Append records f on (i, c) and returns the assigned seq.
func (h *History) Append(i string, c int64, f json.RawMessage) (int64, error) {
	if !isObject(f) {
		return 0, fmt.Errorf("relay: history frame f must be a JSON object")
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	log := h.chans[chanKey(i, c)]
	if log == nil {
		log = &channelLog{}
		h.chans[chanKey(i, c)] = log
	}
	seq := log.next
	log.next++
	log.entries = append(log.entries, Entry{S: seq, F: append(json.RawMessage(nil), f...)})
	if len(log.entries) > h.window {
		log.entries = log.entries[len(log.entries)-h.window:]
	}
	return seq, nil
}

// Replay returns all entries on (i, c) with seq > from, in order.
// snapshot is true when from predates the oldest retained seq (beyond window).
func (h *History) Replay(i string, c int64, from int64) ([]Entry, bool, error) {
	if from < 0 {
		return nil, false, fmt.Errorf("relay: replay from must be >= 0, got %d", from)
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	log := h.chans[chanKey(i, c)]
	if log == nil {
		return nil, false, nil
	}
	oldest := log.entries[0].S
	if from < oldest-1 {
		return nil, true, nil
	}
	var out []Entry
	for _, e := range log.entries {
		if e.S > from {
			out = append(out, Entry{S: e.S, F: append(json.RawMessage(nil), e.F...)})
		}
	}
	return out, false, nil
}
