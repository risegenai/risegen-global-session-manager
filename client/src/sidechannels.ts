// Binary side-channel frames (contracts/mux-frame.md):
// [1-byte kind][LEB128 channel][LEB128 seq][payload]. Binary shares the seq
// space with text frames; NOT deflated.

export enum SideChannelKind {
  Audio = 0x01,
  Terminal = 0x02,
  File = 0x03,
  Upload = 0x04,
}

export interface SideFrame {
  kind: SideChannelKind;
  channel: number;
  seq: number;
  payload: Uint8Array;
}

export function encodeLEB128(value: number): number[] {
  const out: number[] = [];
  let v = value >>> 0;
  for (;;) {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    out.push(byte);
    if (v === 0) break;
  }
  return out;
}

export function decodeLEB128(bytes: Uint8Array, offset: number): [number, number] {
  let result = 0;
  let shift = 0;
  let i = offset;
  for (;;) {
    const byte = bytes[i];
    result |= (byte & 0x7f) << shift;
    i += 1;
    if ((byte & 0x80) === 0) break;
    shift += 7;
    if (shift > 35) throw new Error('leb128: value too large');
  }
  return [result >>> 0, i];
}

export function encodeSideFrame(kind: SideChannelKind, channel: number, seq: number, payload: Uint8Array): Uint8Array {
  const head = [kind, ...encodeLEB128(channel), ...encodeLEB128(seq)];
  const out = new Uint8Array(head.length + payload.length);
  out.set(head, 0);
  out.set(payload, head.length);
  return out;
}

export function decodeSideFrame(bytes: Uint8Array): SideFrame {
  if (bytes.length < 3) throw new Error('side frame too short');
  const kind = bytes[0] as SideChannelKind;
  if (!(kind in SideChannelKind)) throw new Error(`unknown side channel kind 0x${kind.toString(16)}`);
  const [channel, p1] = decodeLEB128(bytes, 1);
  const [seq, p2] = decodeLEB128(bytes, p1);
  return { kind, channel, seq, payload: bytes.slice(p2) };
}
