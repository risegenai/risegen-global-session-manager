// @vitest-environment jsdom
// ABG #3701: a channel that mounts WITHOUT a workspaceId must still reach
// `_gen/sessions/new` with a real workspace. Counters: exactly 1 sessions/new
// frame and its workspaceId equals the primary (or first) registered
// workspace; an explicit prop wins over the fallback (1 frame, prop value).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { GenWorkspaceProvider } from '../GenWorkspaceProvider.js';
import { useWorkspaceState, type WorkspaceState } from '../useWorkspaceState.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeSocket {
  static last: FakeSocket;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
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
let propWorkspaceId: string | undefined;

function Probe(): null {
  state = useWorkspaceState({ accountId: 'a1', instanceId: 'i1', workspaceId: propWorkspaceId });
  return null;
}

async function mount(): Promise<FakeSocket> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <GenWorkspaceProvider instanceId="i1" url="wss://gsm.test/live" Workspace={() => null}>
        <Probe />
      </GenWorkspaceProvider>,
    );
    await Promise.resolve();
  });
  return FakeSocket.last;
}

async function deliverWorkspaces(sock: FakeSocket, entries: Array<{ workspace_id: string; role?: string }>): Promise<void> {
  const req = sock.frames().find((f) => f.method === '_gen/workspaces/list');
  expect(req).toBeDefined();
  await act(async () => {
    sock.deliver(
      { jsonrpc: '2.0', id: req?.id, result: { workspaces: entries.map((e) => ({ ...e, name: e.workspace_id, path: '/' + e.workspace_id })) } },
      9,
    );
    await Promise.resolve();
  });
}

async function sendPrompt(sock: FakeSocket, text: string): Promise<Array<Record<string, unknown>>> {
  const before = sock.frames().length;
  await act(async () => {
    state?.composer.onSend?.(text);
    await Promise.resolve();
  });
  return sock.frames().slice(before).filter((f) => f.method === '_gen/sessions/new');
}

beforeEach(() => {
  (globalThis as { WebSocket?: unknown }).WebSocket = FakeSocket;
  state = undefined;
  propWorkspaceId = undefined;
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  container?.remove();
  root = undefined;
  container = undefined;
});

describe('useWorkspaceState workspace fallback', () => {
  it('no prop + primary workspace: sessions/new carries the primary id (counter: 1 frame, ws-primary)', async () => {
    const sock = await mount();
    await deliverWorkspaces(sock, [
      { workspace_id: 'ws-secondary', role: 'secondary' },
      { workspace_id: 'ws-primary', role: 'primary' },
    ]);
    const created = await sendPrompt(sock, 'ping');
    expect(created.length).toBe(1);
    expect((created[0].params as { workspaceId?: string }).workspaceId).toBe('ws-primary');
  });

  it('no prop + no primary: sessions/new carries the first id (counter: 1 frame, ws-first)', async () => {
    const sock = await mount();
    await deliverWorkspaces(sock, [
      { workspace_id: 'ws-first', role: 'secondary' },
      { workspace_id: 'ws-other', role: 'secondary' },
    ]);
    const created = await sendPrompt(sock, 'ping');
    expect(created.length).toBe(1);
    expect((created[0].params as { workspaceId?: string }).workspaceId).toBe('ws-first');
  });

  it('explicit prop wins over the primary fallback (counter: 1 frame, ws-explicit)', async () => {
    propWorkspaceId = 'ws-explicit';
    const sock = await mount();
    await deliverWorkspaces(sock, [{ workspace_id: 'ws-primary', role: 'primary' }]);
    const created = await sendPrompt(sock, 'ping');
    expect(created.length).toBe(1);
    expect((created[0].params as { workspaceId?: string }).workspaceId).toBe('ws-explicit');
  });
});