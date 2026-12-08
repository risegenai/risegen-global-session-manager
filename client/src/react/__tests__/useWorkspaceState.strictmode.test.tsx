// @vitest-environment jsdom
// RED-first lifecycle test for the StrictMode remount (brief seam-gsm4,
// ABG #3701): the memoized Rpc must survive mount -> cleanup -> mount,
// or every `_gen/*` reply is dropped and panels stay at defaults.
// Counter: strictmode-remount-settles:1.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { act, StrictMode, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { GenWorkspaceProvider } from '../GenWorkspaceProvider.js';
import { useWorkspaceState, type WorkspaceState } from '../useWorkspaceState.js';
import { Rpc, type RpcTransport } from '../../workspace/rpc.js';
import type { AcpMessage } from '../../GsmMuxTransport.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeSocket {
  static last: FakeSocket;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(public url: string) {
    FakeSocket.last = this;
    queueMicrotask(() => this.onopen?.());
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.onclose?.();
  }
  deliver(frame: Record<string, unknown>, seq = 1): void {
    this.onmessage?.({ data: JSON.stringify({ i: 'i1', c: 0, s: seq, f: frame }) });
  }
  frames(): Array<Record<string, unknown>> {
    return this.sent.map((s) => (JSON.parse(s) as { f?: Record<string, unknown> }).f ?? (JSON.parse(s) as Record<string, unknown>));
  }
}

let root: Root | undefined;
let container: HTMLElement | undefined;
let state: WorkspaceState | undefined;

function Probe(props: { workspaceId?: string; sessionId?: string }): null {
  state = useWorkspaceState({ accountId: 'a1', instanceId: 'i1', ...props });
  return null;
}

async function mount(props: { workspaceId?: string; sessionId?: string } = { workspaceId: 'w1' }): Promise<FakeSocket> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  // StrictMode around the provider: effects run mount -> cleanup -> mount,
  // exactly like the production /workspace page.
  const tree: ReactNode = (
    <StrictMode>
      <GenWorkspaceProvider instanceId="i1" url="wss://gsm.test/live" Workspace={() => null}>
        <Probe {...props} />
      </GenWorkspaceProvider>
    </StrictMode>
  );
  await act(async () => {
    root?.render(tree);
    await Promise.resolve();
  });
  return FakeSocket.last;
}

const reply = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result });

async function deliver(sock: FakeSocket, method: string, result: unknown): Promise<void> {
  const req = sock.frames().find((f) => f.method === method);
  expect(req, `request frame for ${method}`).toBeDefined();
  await act(async () => {
    sock.deliver(reply(req?.id, result), 100);
    await Promise.resolve();
  });
}

beforeEach(() => {
  (globalThis as { WebSocket?: unknown }).WebSocket = FakeSocket;
  state = undefined;
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  container?.remove();
  root = undefined;
  container = undefined;
});

describe('useWorkspaceState under React.StrictMode (strictmode-remount-settles:1)', () => {
  it('settles health and tree replies after the simulated remount', async () => {
    const sock = await mount();

    await deliver(
      sock,
      '_gen/health',
      { health: 'listening', capacity: { sessions: 8, total_sessions: 32, queued_prompts: 16 } },
    );
    await deliver(
      sock,
      '_gen/tree',
      {
        machines: [
          {
            machine_id: 'm1',
            instances: [{ instance_id: 'i1', name: 'local', health: 'listening', workspaces: [] }],
          },
        ],
      },
    );

    expect(state?.instance.health).toBe('listening');
    expect(state?.instance.capacity.sessions).toBe(8);
    expect(state?.navigator.machines).toHaveLength(1);
    expect(state?.navigator.machines[0].machineId).toBe('m1');
  });
});

describe('Rpc attach/detach lifecycle', () => {
  class StubTransport implements RpcTransport {
    handlers: Array<(m: AcpMessage) => void> = [];
    sent: AcpMessage[] = [];
    send(message: AcpMessage): void {
      this.sent.push(message);
    }
    onMessage(handler: (m: AcpMessage) => void): () => void {
      this.handlers.push(handler);
      return () => {
        this.handlers = this.handlers.filter((h) => h !== handler);
      };
    }
    deliver(frame: Record<string, unknown>): void {
      for (const h of [...this.handlers]) h(frame as AcpMessage);
    }
  }

  it('settles a request after dispose() then attach()', async () => {
    const transport = new StubTransport();
    const rpc = new Rpc(transport, 300);
    rpc.dispose();
    expect(transport.handlers).toHaveLength(0);
    rpc.attach();
    expect(transport.handlers).toHaveLength(1);
    const p = rpc.request('_gen/health', { instanceId: 'i1' });
    transport.deliver({ jsonrpc: '2.0', id: 1, result: { health: 'listening' } });
    await expect(p).resolves.toEqual({ health: 'listening' });
  });

  it('attach() twice keeps exactly one handler and settles exactly once', async () => {
    const transport = new StubTransport();
    const rpc = new Rpc(transport, 300);
    rpc.attach();
    rpc.attach();
    expect(transport.handlers).toHaveLength(1);
    const p = rpc.request('_gen/health', { instanceId: 'i1' });
    transport.deliver({ jsonrpc: '2.0', id: 1, result: { health: 'listening' } });
    await expect(p).resolves.toEqual({ health: 'listening' });
    expect(rpc.inFlight).toBe(0);
  });
});
