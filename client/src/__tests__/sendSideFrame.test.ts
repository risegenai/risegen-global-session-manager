// T042 RED-first gate: GsmMuxTransport.sendSideFrame (binary side-channel send, ABG #3701).
// Counters: sideframe-send-binary (N=16 binary frames, byte-exact decode, decoded === N),
// sideframe-shared-seq (text/binary interleave shares ONE monotonic seq space),
// mutation proof (flipped payload byte is NOT byte-equal; captured arg is not a string).
import { describe, it, expect } from 'vitest';
import { GsmMuxTransport } from '../GsmMuxTransport.js';
import { decodeSideFrame, SideChannelKind } from '../sidechannels.js';

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  sent: unknown[] = [];
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => this.onopen?.());
  }
  send(data: unknown) { this.sent.push(data); }
  close() { this.onclose?.(); }
  deliver(data: unknown) { this.onmessage?.({ data }); }
}

function makeTransport(): GsmMuxTransport {
  const t = new GsmMuxTransport({ instanceId: 'acct-1/inst-a', url: 'wss://gsm.test/v1/live/sessions/s-1', WebSocket: FakeWebSocket as unknown as typeof WebSocket });
  void t.connect();
  return t;
}

function lastSock(): FakeWebSocket {
  return FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
}

function bytesEq(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

describe('TestSendSideFrame', () => {
  it('sends N=16 binary Audio frames byte-exact (counter: sideframe-send-binary)', async () => {
    const t = makeTransport();
    await Promise.resolve(); // flush microtask so onopen ran
    const N = 16;
    const payloads: Uint8Array[] = Array.from({ length: N }, (_, i) => new Uint8Array([0x01, i, 0x02, i, 0x03, i, 0x04, i]));
    for (let i = 0; i < N; i++) t.sendSideFrame(SideChannelKind.Audio, payloads[i]);
    const sock = lastSock();
    expect(sock.sent.length).toBe(N);
    let decoded = 0;
    for (let i = 0; i < N; i++) {
      const arg = sock.sent[i];
      expect(typeof arg).not.toBe('string'); // binary frame, not JSON text
      expect(arg).toBeInstanceOf(Uint8Array);
      const d = decodeSideFrame(arg as Uint8Array);
      expect(d.kind).toBe(SideChannelKind.Audio);
      expect(d.channel).toBe(0);
      expect(d.seq).toBe(i);
      expect(bytesEq(d.payload, payloads[i])).toBe(true);
      decoded += 1;
    }
    expect(decoded).toBe(N); // independent decoded counter === N
  });

  it('shares ONE monotonic seq space with text send (counter: sideframe-shared-seq)', async () => {
    const t = makeTransport();
    await Promise.resolve();
    t.send({ jsonrpc: '2.0', method: 'ping' }); // text, s=0
    const p = new Uint8Array([9, 8, 7]);
    t.sendSideFrame(SideChannelKind.Audio, p); // binary, s=1
    t.send({ jsonrpc: '2.0', method: 'pong' }); // text, s=2
    const sock = lastSock();
    expect(sock.sent.length).toBe(3);
    const env0 = JSON.parse(sock.sent[0] as string);
    expect(env0.s).toBe(0);
    const d = decodeSideFrame(sock.sent[1] as Uint8Array);
    expect(d.seq).toBe(1);
    expect(bytesEq(d.payload, p)).toBe(true);
    const env2 = JSON.parse(sock.sent[2] as string);
    expect(env2.s).toBe(2);
  });

  it('mutation proof: flipped payload byte is not byte-equal; arg is not a string', async () => {
    const t = makeTransport();
    await Promise.resolve();
    const p = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]); // passing control: 8-byte payload
    t.sendSideFrame(SideChannelKind.Audio, p);
    const sock = lastSock();
    expect(sock.sent.length).toBe(1);
    const captured = sock.sent[0];
    expect(typeof captured).not.toBe('string');
    const d = decodeSideFrame(captured as Uint8Array);
    expect(bytesEq(d.payload, p)).toBe(true); // 8-byte round-trips byte-exact
    const flipped = new Uint8Array(d.payload);
    flipped[flipped.length - 1] ^= 0xff; // flip the last payload byte
    expect(bytesEq(decodeSideFrame(flipped).payload, p)).toBe(false);
  });
});
