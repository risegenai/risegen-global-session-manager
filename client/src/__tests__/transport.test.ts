// T013 RED-first gate: @lakenbeach/gsm-live-client (mux-frame contract, ABG #3701).
import { describe, it, expect } from 'vitest';
import { GsmMuxTransport, DaemonTransport, type AcpMessage } from '../GsmMuxTransport.js';
import { encodeSideFrame, decodeSideFrame, SideChannelKind } from '../sidechannels.js';
import { ResumeState } from '../resume.js';

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  sent: string[] = [];
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => this.onopen?.());
  }
  send(data: string) { this.sent.push(data); }
  close() { this.onclose?.(); }
  deliver(data: string) { this.onmessage?.({ data }); }
}
// R-7: every mount route the upstream providers call on mount must be carried.
const MOUNT_ROUTES = ['session/new', 'session/load', 'session/prompt', 'session/cancel', 'session/update', 'fs/read_text_file', 'fs/write_text_file', 'terminal/create', 'terminal/output', 'terminal/kill', '_gen/resume', '_gen/behind'];

function makeTransport(): GsmMuxTransport {
  const t = new GsmMuxTransport({ instanceId: 'acct-1/inst-a', url: 'wss://gsm.test/v1/live/sessions/s-1', WebSocket: FakeWebSocket as unknown as typeof WebSocket });
  void t.connect();
  return t;
}

describe('TestGsmMuxTransport', () => {
  it('round-trips 1000 ACP frames with f byte-identical and exact envelope keys', async () => {
    const t = makeTransport();
    expect(DaemonTransport in GsmMuxTransport).toBe(true);
    const received: AcpMessage[] = [];
    t.onMessage((m) => received.push(m));
    const N = 1000;
    const originals = Array.from({ length: N }, (_, k) => JSON.stringify({ jsonrpc: '2.0', id: k, method: MOUNT_ROUTES[k % MOUNT_ROUTES.length], params: { k } }));
    for (const raw of originals) t.send(JSON.parse(raw) as AcpMessage);
    const sock = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    expect(sock.sent.length).toBe(N);
    for (let k = 0; k < N; k++) {
      const env = JSON.parse(sock.sent[k]);
      expect(Object.keys(env).sort()).toEqual(['c', 'f', 'i', 's']);
      expect([env.i, env.c, env.s]).toEqual(['acct-1/inst-a', 0, k]);
      expect(JSON.stringify(env.f)).toBe(originals[k]);
    }
    for (const raw of originals) sock.deliver(JSON.stringify({ i: 'acct-1/inst-a', c: 0, s: 9999, f: JSON.parse(raw) }));
    expect(received.length).toBe(N);
    for (let k = 0; k < N; k++) expect(JSON.stringify(received[k])).toBe(originals[k]);
    expect(t.lastSeq).toBe(9999);
  });
});

describe('TestResume', () => {
  it('survives 20 interruptions with 0 dup / 0 gap; beyond window -> snapshot_required', () => {
    const rs = new ResumeState();
    const seen: number[] = [];
    let last = 0;
    for (let n = 0; n < 20; n++) {
      const msg = JSON.parse(rs.buildResume(last));
      expect(msg.method).toBe('_gen/resume');
      expect(msg.params.from).toBe(last);
      const replay = Array.from({ length: 5 }, (_, j) => ({ s: last + 1 + j }));
      const res = rs.applyReplay(replay);
      expect(res.duplicates).toBe(0);
      expect(res.gaps).toBe(0);
      seen.push(...replay.map((r) => r.s));
      last = rs.lastSeq;
    }
    expect(seen.length).toBe(100);
    expect(new Set(seen).size).toBe(100);
    expect(rs.applyReplay([{ s: 1000000 }]).snapshotRequired).toBe(true);
  });
});

describe('TestSideChannel', () => {
  it('round-trips all 4 kinds byte-identical; LEB128 multi-byte channel/seq', () => {
    const kinds = [SideChannelKind.Audio, SideChannelKind.Terminal, SideChannelKind.File, SideChannelKind.Upload];
    for (const kind of kinds) {
      const payload = new Uint8Array([0, 1, 2, 250, 255]);
      const enc = encodeSideFrame(kind, 300, 70000, payload);
      const dec = decodeSideFrame(enc);
      expect([dec.kind, dec.channel, dec.seq, dec.payload]).toEqual([kind, 300, 70000, payload]);
      expect(enc.slice(0, 7)).toEqual(new Uint8Array([kind, 0xac, 0x02, 0xf0, 0xa2, 0x04, 0]));
    }
  });
});
