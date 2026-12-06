// GsmMuxTransport: canonical GSM live transport (ABG #3701, contracts/mux-frame.md).
// Implements the upstream DaemonTransport shape (sdk-typescript daemon/DaemonTransport.ts)
// over the GSM mux WebSocket: TEXT envelope EXACTLY {i,c,s,f} with f = ACP JSON-RPC 2.0
// carried VERBATIM; binary side channels share the seq space. Pure transport, no React.

import { ResumeState } from './resume.js';
import { decodeSideFrame, encodeSideFrame, SideChannelKind, type SideFrame } from './sidechannels.js';

export type AcpMessage = Record<string, unknown>;

// Upstream DaemonTransport shape (sdk-typescript daemon/DaemonTransport.ts),
// matched structurally; the const is the runtime marker for instanceof checks.
export interface DaemonTransport {
  readonly type: string;
  readonly supportsReplay: boolean;
  readonly connected: boolean;
  fetch(url: string, init: RequestInit): Promise<Response>;
  subscribeEvents(sessionId: string, opts: { lastEventId?: number }): AsyncGenerator<AcpMessage>;
  dispose(): void;
}
export const DaemonTransport: unique symbol = Symbol('gsm-live-client.DaemonTransport');

export interface MuxEnvelope {
  i: string;
  c: number;
  s: number;
  f: AcpMessage;
}

export interface GsmMuxTransportOptions {
  instanceId: string;
  url: string;
  WebSocket?: typeof WebSocket;
  pingIntervalMs?: number;
  resume?: ResumeState;
}

// R-7: every mount route the upstream providers (DaemonWorkspaceProvider,
// DaemonSessionProvider) call on mount. The transport carries each verbatim.
export const MOUNT_ROUTES = [
  'session/new', 'session/load', 'session/prompt', 'session/cancel', 'session/update',
  'fs/read_text_file', 'fs/write_text_file', 'terminal/create', 'terminal/output',
  'terminal/kill', '_gen/resume', '_gen/behind',
] as const;

export type MountRoute = (typeof MOUNT_ROUTES)[number];

export class GsmMuxTransport {
  static [DaemonTransport] = true;
  readonly type = 'acp-ws' as const;
  readonly supportsReplay = true;
  readonly restFetch: typeof globalThis.fetch | undefined = undefined;
  readonly resume: ResumeState;
  lastSeq = 0;
  connected = false;
  private ws: WebSocket | null = null;
  private seq = 0;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private messageHandlers: Array<(m: AcpMessage) => void> = [];
  private sideHandlers: Array<(f: SideFrame) => void> = [];
  private closeHandlers: Array<() => void> = [];
  private openHandlers: Array<() => void> = [];

  constructor(private readonly opts: GsmMuxTransportOptions) {
    this.resume = opts.resume ?? new ResumeState();
  }

  connect(): void {
    const WS = this.opts.WebSocket ?? WebSocket;
    this.ws = new WS(this.opts.url);
    this.ws.onopen = () => {
      this.connected = true;
      this.startPing();
      for (const h of this.openHandlers) h();
    };
    this.ws.onmessage = (ev: MessageEvent) => {
      void this.handleMessage(ev.data);
    };
    this.ws.onclose = () => {
      this.connected = false;
      this.stopPing();
      for (const h of this.closeHandlers) h();
    };
    this.ws.onerror = () => undefined;
  }

  send(message: AcpMessage): void {
    if (!this.ws) throw new Error('GsmMuxTransport: not connected');
    const s = this.seq;
    this.seq += 1;
    const env: MuxEnvelope = { i: this.opts.instanceId, c: 0, s, f: message };
    this.ws.send(JSON.stringify(env));
  }

  // Binary side-channel send. Shares the seq space with text send(). channel defaults
  // to 0; the GSM attach path rewrites 0 -> the assigned channel (same rule as text c:0).
  sendSideFrame(kind: SideChannelKind, payload: Uint8Array, channel = 0): void {
    if (!this.ws) throw new Error('GsmMuxTransport: not connected');
    const s = this.seq;
    this.seq += 1;
    const frame = encodeSideFrame(kind, channel, s, payload);
    this.ws.send(frame); // Uint8Array => BINARY frame, not JSON text
  }

  // Returns the remover: a consumer that re-subscribes (React effect re-run,
  // reconnect) must be able to drop its previous handler, or every streamed
  // block is appended once per live handler (SC-004 requires 0 duplicates).
  onMessage(handler: (m: AcpMessage) => void): () => void {
    this.messageHandlers.push(handler);
    return () => {
      const i = this.messageHandlers.indexOf(handler);
      if (i >= 0) this.messageHandlers.splice(i, 1);
    };
  }

  onSideFrame(handler: (f: SideFrame) => void): () => void {
    this.sideHandlers.push(handler);
    return () => {
      const i = this.sideHandlers.indexOf(handler);
      if (i >= 0) this.sideHandlers.splice(i, 1);
    };
  }

  onClosed(handler: () => void): () => void {
    this.closeHandlers.push(handler);
    return () => {
      const i = this.closeHandlers.indexOf(handler);
      if (i >= 0) this.closeHandlers.splice(i, 1);
    };
  }

  onOpen(handler: () => void): () => void {
    this.openHandlers.push(handler);
    return () => {
      const i = this.openHandlers.indexOf(handler);
      if (i >= 0) this.openHandlers.splice(i, 1);
    };
  }

  private async handleMessage(data: unknown): Promise<void> {
    if (typeof data !== 'string') {
      const buf = data instanceof ArrayBuffer ? data : await (data as Blob).arrayBuffer();
      for (const h of this.sideHandlers) h(decodeSideFrame(new Uint8Array(buf)));
      return;
    }
    const env = JSON.parse(data) as MuxEnvelope;
    if (env.s > this.lastSeq) this.lastSeq = env.s;
    this.resume.lastSeq = this.lastSeq;
    for (const h of this.messageHandlers) h(env.f);
  }

  private startPing(): void {
    const ms = this.opts.pingIntervalMs ?? 15000;
    this.pingTimer = setInterval(() => {
      this.ws?.send(JSON.stringify({ jsonrpc: '2.0', method: 'ping' }));
    }, ms);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  // --- DaemonTransport surface (upstream shape) ---

  fetch(url: string, init: RequestInit): Promise<Response> {
    return globalThis.fetch(url, init);
  }

  async *subscribeEvents(_sessionId: string, opts: { lastEventId?: number }): AsyncGenerator<AcpMessage> {
    const from = opts.lastEventId ?? this.lastSeq;
    const queue: AcpMessage[] = [];
    let wake: (() => void) | null = null;
    const handler = (m: AcpMessage) => {
      queue.push(m);
      wake?.();
    };
    const off = this.onMessage(handler);
    this.send(JSON.parse(this.resume.buildResume(from)) as AcpMessage);
    try {
      for (;;) {
        while (queue.length > 0) yield queue.shift() as AcpMessage;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    } finally {
      off();
    }
  }

  dispose(): void {
    this.stopPing();
    this.ws?.close();
    this.ws = null;
    this.connected = false;
  }
}
