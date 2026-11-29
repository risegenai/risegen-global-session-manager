package relay

import (
	"bytes"
	"testing"
)

func TestTerminalFrame(t *testing.T) {
	// Counter: round-trip 3 terminal frames.
	roundTrips := 0
	frames := []BinaryFrame{
		{Kind: KindTerminal, ChannelID: 7, Seq: 1, Payload: []byte("a")},
		{Kind: KindTerminal, ChannelID: 9, Seq: 2, Payload: []byte("bb")},
		{Kind: KindTerminal, ChannelID: 11, Seq: 3, Payload: []byte("ccc")},
	}
	for _, f := range frames {
		got, err := DecodeBinary(EncodeBinary(f))
		if err != nil {
			t.Fatalf("terminal round-trip: encode/decode failed: %v", err)
		}
		if got.Kind != f.Kind || got.ChannelID != f.ChannelID || got.Seq != f.Seq || !bytes.Equal(got.Payload, f.Payload) {
			t.Fatalf("terminal round-trip: got %+v want %+v", got, f)
		}
		roundTrips++
	}
	if roundTrips != 3 {
		t.Fatalf("terminal counter: want 3 got %d", roundTrips)
	}

	// Counter: KindTerminal constant is 0x02.
	kindChecks := 0
	if KindTerminal != 0x02 {
		t.Fatalf("terminal kind: want 0x02 got 0x%02x", KindTerminal)
	}
	kindChecks++
	if kindChecks != 1 {
		t.Fatalf("terminal counter: want 1 got %d", kindChecks)
	}

	// Counter: truncated frame (1 byte) must error.
	truncErrs := 0
	if _, err := DecodeBinary([]byte{0x02}); err == nil {
		t.Fatalf("terminal truncated: want error, got nil")
	}
	truncErrs++
	if truncErrs != 1 {
		t.Fatalf("terminal counter: want 1 got %d", truncErrs)
	}
}
