/**
 * JSON-RPC request/reply correlation over the mux. GsmMuxTransport is a
 * verbatim frame pipe with no correlation, so every `_gen/*` call needs its
 * reply matched by id here — once, for all channels.
 */
import type { AcpMessage } from '../GsmMuxTransport.js';

export interface RpcTransport {
  send(message: AcpMessage): void;
  onMessage(handler: (m: AcpMessage) => void): () => void;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

export class Rpc {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private off: (() => void) | null = null;

  constructor(
    private readonly transport: RpcTransport,
    private readonly timeoutMs = 15000,
  ) {
    this.attach();
  }

  /** Re-subscribe after a detach (StrictMode remount reuses the memoized Rpc). */
  attach(): void {
    if (this.off) return;
    this.off = this.transport.onMessage((m) => this.settle(m));
  }

  /** Unsubscribe and reject pending; the instance stays reusable via attach(). */
  detach(): void {
    this.off?.();
    this.off = null;
    for (const [, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(new Error('rpc disposed'));
    }
    this.pending.clear();
  }

  dispose(): void {
    this.detach();
  }

  get inFlight(): number {
    return this.pending.size;
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer =
        this.timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              reject(new Error(`${method}: no reply within ${this.timeoutMs}ms`));
            }, this.timeoutMs)
          : null;
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.transport.send({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        this.pending.delete(id);
        if (timer) clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private settle(message: AcpMessage): void {
    const id = message.id;
    if (typeof id !== 'number') return;
    const entry = this.pending.get(id);
    if (!entry) return;
    if (!('result' in message) && !('error' in message)) return;
    this.pending.delete(id);
    if (entry.timer) clearTimeout(entry.timer);
    if ('error' in message) {
      const err = message.error as { message?: unknown } | undefined;
      entry.reject(new Error(typeof err?.message === 'string' ? err.message : 'rpc error'));
      return;
    }
    entry.resolve(message.result);
  }
}
