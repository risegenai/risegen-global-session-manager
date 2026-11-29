package relay

import "fmt"

// Binary frame kinds for the relay side-channel (spec 006, mirroring the
// gen-prodops frame contract).
const (
	KindAudio    byte = 0x01
	KindTerminal byte = 0x02
	KindFile     byte = 0x03
	KindUpload   byte = 0x04
)

// BinaryFrame is the binary side-channel envelope: kind byte, varint
// channelID, varint seq, then payload bytes verbatim.
type BinaryFrame struct {
	Kind      byte
	ChannelID uint64
	Seq       uint64
	Payload   []byte
}

// EncodeBinary serialises f to kind, varint channelID, varint seq, payload.
func EncodeBinary(f BinaryFrame) []byte {
	b := []byte{f.Kind}
	b = appendVarint(b, f.ChannelID)
	b = appendVarint(b, f.Seq)
	return append(b, f.Payload...)
}

// DecodeBinary parses a binary frame and rejects a truncated frame.
func DecodeBinary(b []byte) (BinaryFrame, error) {
	if len(b) == 0 {
		return BinaryFrame{}, fmt.Errorf("relay: binary frame empty")
	}
	kind := b[0]
	rest := b[1:]
	ch, n, err := readVarint(rest)
	if err != nil {
		return BinaryFrame{}, fmt.Errorf("relay: binary frame truncated channelID: %w", err)
	}
	rest = rest[n:]
	seq, n, err := readVarint(rest)
	if err != nil {
		return BinaryFrame{}, fmt.Errorf("relay: binary frame truncated seq: %w", err)
	}
	rest = rest[n:]
	return BinaryFrame{Kind: kind, ChannelID: ch, Seq: seq, Payload: rest}, nil
}

func appendVarint(b []byte, v uint64) []byte {
	for v >= 0x80 {
		b = append(b, byte(v)|0x80)
		v >>= 7
	}
	return append(b, byte(v))
}

func readVarint(b []byte) (uint64, int, error) {
	var v uint64
	var shift uint
	for i, c := range b {
		if i >= 10 {
			return 0, 0, fmt.Errorf("varint too long")
		}
		v |= uint64(c&0x7f) << shift
		if c < 0x80 {
			return v, i + 1, nil
		}
		shift += 7
	}
	return 0, 0, fmt.Errorf("varint truncated")
}
