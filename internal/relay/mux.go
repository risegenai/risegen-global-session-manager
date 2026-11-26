// Package relay implements the protocol-agnostic gen relay: the multiplexed
// WSS frame envelope, durable per-channel history with resume, and
// credit-based backpressure (spec 006, contracts/mux-frame.md).
package relay

import (
	"encoding/json"
	"fmt"
	"time"
)

// PingInterval is the WSS ping cadence; a missed pong triggers reconnect+resume.
const PingInterval = 15 * time.Second

// Frame is the text-frame envelope. F carries the ACP JSON-RPC message
// verbatim; the relay never parses or rewrites it.
type Frame struct {
	I string          `json:"i"` // instance_id "<machine_id>/<instance_name>"
	C int64           `json:"c"` // channel_id, GSM-assigned per attach
	S int64           `json:"s"` // seq, monotonic per (I,C); resume anchor
	F json.RawMessage `json:"f"` // ACP JSON-RPC 2.0 message, verbatim
}

// EncodeFrame serialises the envelope to exactly {"i","c","s","f"}.
func EncodeFrame(f Frame) ([]byte, error) {
	if f.I == "" {
		return nil, fmt.Errorf("relay: frame missing i")
	}
	if f.C < 0 || f.S < 0 {
		return nil, fmt.Errorf("relay: frame c/s must be >= 0, got c=%d s=%d", f.C, f.S)
	}
	if !isObject(f.F) {
		return nil, fmt.Errorf("relay: frame f must be a JSON object")
	}
	return json.Marshal(f)
}

// DecodeFrame parses an envelope and rejects any missing i/c/s/f field.
func DecodeFrame(b []byte) (Frame, error) {
	var probe struct {
		I *string         `json:"i"`
		C *int64          `json:"c"`
		S *int64          `json:"s"`
		F *json.RawMessage `json:"f"`
	}
	if err := json.Unmarshal(b, &probe); err != nil {
		return Frame{}, fmt.Errorf("relay: decode frame: %w", err)
	}
	if probe.I == nil || probe.C == nil || probe.S == nil || probe.F == nil {
		return Frame{}, fmt.Errorf("relay: frame missing required field (i/c/s/f)")
	}
	if !isObject(*probe.F) {
		return Frame{}, fmt.Errorf("relay: frame f must be a JSON object")
	}
	return Frame{I: *probe.I, C: *probe.C, S: *probe.S, F: *probe.F}, nil
}

func isObject(raw json.RawMessage) bool {
	if len(raw) == 0 {
		return false
	}
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		return false
	}
	_, ok := v.(map[string]any)
	return ok
}
