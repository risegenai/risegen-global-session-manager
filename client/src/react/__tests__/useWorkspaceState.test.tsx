// @vitest-environment jsdom
// Mounts the REAL provider + transport over a fake socket. Counters: 1 live
// message handler while mounted and 0 after unmount; 3 streamed chunks -> 1
// block; 1 permission request -> exactly 1 wire reply (a second click sends 0
// more); 1 prompt frame carrying the typed text; 1 tree machine after the
// `_gen/tree` reply.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { act, StrictMode } from 'react';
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
  /** The ACP frames sent, unwrapped from the mux envelope. */
  frames(): Array<Record<string, unknown>> {
    return this.sent.map((s) => (JSON.parse(s) as { f?: Record<string, unknown> }).f ?? (JSON.parse(s) as Record<string, unknown>));
  }
}

let root: Root | undefined;
let container: HTMLElement | undefined;
let state: WorkspaceState | undefined;

function Probe(): null {
  state = useWorkspaceState({ accountId: 'a1', instanceId: 'i1', workspaceId: 'w1' });
  return null;
}

async function mount(strict = false): Promise<FakeSocket> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const tree = (
    <GenWorkspaceProvider instanceId="i1" url="wss://gsm.test/live" Workspace={() => null}>
      <Probe />
    </GenWorkspaceProvider>
  );
  await act(async () => {
    root?.render(strict ? <StrictMode>{tree}</StrictMode> : tree);
    await Promise.resolve();
  });
  return FakeSocket.last;
}

const chunk = (text: string) => ({
  jsonrpc: '2.0',
  method: 'session/update',
  params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
});

const PERMISSION = {
  jsonrpc: '2.0',
  id: 42,
  method: 'session/request_permission',
  params: {
    toolCall: { title: 'Write file' },
    options: [
      { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
      { optionId: 'no', name: 'Deny', kind: 'reject_once' },
    ],
  },
};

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

describe('useWorkspaceState', () => {
  it('connects and reports the instance as listening (counter: connected true)', async () => {
    const sock = await mount();
    expect(sock).toBeDefined();
    expect(state?.connected).toBe(true);
    const healthReq = sock.frames().find((f) => f.method === '_gen/health');
    expect(healthReq).toBeDefined();
    await act(async () => {
      sock.deliver(
        { jsonrpc: '2.0', id: healthReq?.id, result: { health: 'listening', capacity: { sessions: 1, total_sessions: 2, queued_prompts: 0 } } },
        4,
      );
      await Promise.resolve();
    });
    expect(state?.instance.health).toBe('listening');
    expect(state?.instance.capacity.total_sessions).toBe(2);
  });

  it('coalesces 3 streamed chunks into 1 block (counter: 1 block, text abc)', async () => {
    const sock = await mount();
    await act(async () => {
      sock.deliver(chunk('a'), 1);
      sock.deliver(chunk('b'), 2);
      sock.deliver(chunk('c'), 3);
    });
    expect(state?.transcript.blocks.length).toBe(1);
    expect(state?.transcript.blocks[0].text).toBe('abc');
  });

  it('StrictMode double-mount keeps one handler (counter: text a, a leaked handler yields aa)', async () => {
    const sock = await mount(true);
    await act(async () => {
      sock.deliver(chunk('a'), 1);
    });
    expect(state?.transcript.blocks.length).toBe(1);
    expect(state?.transcript.blocks[0].text).toBe('a');
  });

  it('a permission request produces exactly one reply, a second click none (counter: 1, then 0)', async () => {
    const sock = await mount();
    await act(async () => {
      sock.deliver(PERMISSION, 1);
    });
    expect(state?.decision?.state).toBe('pending');
    // the agent's full option set arrives unreduced, in the agent's order
    expect(state?.decision?.options).toEqual([
      { id: 'yes', kind: 'allow_once', label: 'Allow' },
      { id: 'no', kind: 'reject_once', label: 'Deny' },
    ]);
    const before = sock.frames().length;
    await act(async () => {
      state?.decision?.onSelect?.('yes');
    });
    const replies = sock.frames().slice(before).filter((f) => f.id === 42);
    expect(replies.length).toBe(1);
    expect(replies[0].result).toEqual({ outcome: { outcome: 'selected', optionId: 'yes' } });
    expect(state?.decision?.state).toBe('allowed');
    const mid = sock.frames().length;
    await act(async () => {
      state?.decision?.onSelect?.('no');
    });
    expect(sock.frames().slice(mid).filter((f) => f.id === 42).length).toBe(0);
    expect(state?.decision?.state).toBe('allowed');
  });

  it('a reject selection resolves denied and selects exactly that optionId', async () => {
    const sock = await mount();
    await act(async () => {
      sock.deliver(PERMISSION, 1);
    });
    const before = sock.frames().length;
    await act(async () => {
      state?.decision?.onSelect?.('no');
    });
    const replies = sock.frames().slice(before).filter((f) => f.id === 42);
    expect(replies.length).toBe(1);
    expect(replies[0].result).toEqual({ outcome: { outcome: 'selected', optionId: 'no' } });
    expect(state?.decision?.state).toBe('denied');
  });

  it('sends the typed draft as one prompt frame (counter: 1 session/prompt)', async () => {
    const sock = await mount();
    await act(async () => {
      state?.composer.onValueChange?.('hello gen');
    });
    expect(state?.composer.value).toBe('hello gen');
    const before = sock.frames().length;
    await act(async () => {
      state?.composer.onSend?.('hello gen');
      await Promise.resolve();
    });
    const sent = sock.frames().slice(before);
    const created = sent.filter((f) => f.method === '_gen/sessions/new');
    expect(created.length).toBe(1);
    const newId = created[0].id as number;
    const mid = sock.frames().length;
    await act(async () => {
      sock.deliver({ jsonrpc: '2.0', id: newId, result: { session_id: 's9' } }, 5);
      await Promise.resolve();
    });
    // newSession refetches the tree so the new node appears without a remount.
    const treeCalls = sock.frames().slice(mid).filter((f) => f.method === '_gen/tree');
    expect(treeCalls.length).toBe(1);
    await act(async () => {
      sock.deliver({ jsonrpc: '2.0', id: treeCalls[0].id, result: { machines: [] } }, 6);
      await Promise.resolve();
    });
    const prompts = sock.frames().filter((f) => f.method === 'session/prompt');
    expect(prompts.length).toBe(1);
    expect(prompts[0].params).toEqual({ sessionId: 's9', prompt: [{ type: 'text', text: 'hello gen' }] });
    expect(state?.composer.value).toBe('');
  });

  it('newSession creates a session without a prompt and selects it (counter: 1 _gen/sessions/new, 0 session/prompt)', async () => {
    const sock = await mount();
    const before = sock.frames().length;
    let created: string | undefined;
    const pendingNew = state!.newSession!().then((id) => {
      created = id;
    });
    await act(async () => {
      await Promise.resolve();
    });
    const pending = sock.frames().slice(before).filter((f) => f.method === '_gen/sessions/new');
    expect(pending.length).toBe(1);
    await act(async () => {
      sock.deliver({ jsonrpc: '2.0', id: pending[0].id, result: { session_id: 's9' } }, 5);
      await Promise.resolve();
    });
    // newSession refetches the tree so the new node appears without a remount.
    const treeCalls = sock.frames().slice(before).filter((f) => f.method === '_gen/tree');
    expect(treeCalls.length).toBe(1);
    await act(async () => {
      sock.deliver({ jsonrpc: '2.0', id: treeCalls[0].id, result: { machines: [] } }, 6);
      await pendingNew;
    });
    expect(created).toBe('s9');
    expect(state?.sessionId).toBe('s9');
    expect(state?.navigator.selectedSessionId).toBe('s9');
    expect(sock.frames().filter((f) => f.method === 'session/prompt').length).toBe(0);
  });

  it('navigator footer and search carry the real actions (counter: 1 new, palette opens)', async () => {
    const sock = await mount();
    const before = sock.frames().length;
    await act(async () => {
      state?.navigator.footer?.onNewSession?.();
      await Promise.resolve();
    });
    expect(sock.frames().slice(before).filter((f) => f.method === '_gen/sessions/new').length).toBe(1);
    await act(async () => {
      state?.navigator.search?.onOpen?.();
    });
    expect(state?.palette.open).toBe(true);
  });

  it('navigator.interrupted carries the interrupted feed with resume/dismiss', async () => {
    const sock = await mount();
    const req = sock.frames().find((f) => f.method === '_gen/sessions/interrupted/list');
    expect(req).toBeDefined();
    await act(async () => {
      sock.deliver(
        { jsonrpc: '2.0', id: req?.id, result: { interrupted: [{ session_id: 'x1', title: 'old', seq: 4 }] } },
        9,
      );
      await Promise.resolve();
    });
    expect(state?.navigator.interrupted?.sessions.length).toBe(1);
    expect(state?.navigator.interrupted?.sessions[0].sessionId).toBe('x1');
    expect(state?.navigator.interrupted?.sessions[0].state).toBe('interrupted');
    const before = sock.frames().length;
    await act(async () => {
      state?.navigator.interrupted?.onResume?.('x1');
      await Promise.resolve();
    });
    expect(sock.frames().slice(before).some((f) => f.method === '_gen/sessions/interrupted/resume')).toBe(true);
  });

  it('fills the navigator from the _gen/tree reply (counter: 1 machine, 1 session)', async () => {
    const sock = await mount();
    const tree = sock.frames().find((f) => f.method === '_gen/tree');
    expect(tree).toBeDefined();
    await act(async () => {
      sock.deliver(
        {
          jsonrpc: '2.0',
          id: tree?.id,
          result: {
            machines: [
              {
                machine_id: 'm1',
                instances: [
                  {
                    instance_id: 'i1',
                    name: 'gen',
                    health: 'listening',
                    workspaces: [{ workspace_id: 'w1', name: 'repo', path: '/repo', sessions: [{ session_id: 's1', title: 't', activity: 'idle' }] }],
                  },
                ],
              },
            ],
          },
        },
        7,
      );
      await Promise.resolve();
    });
    expect(state?.navigator.machines.length).toBe(1);
    expect(state?.navigator.machines[0].instances[0].sessions.length).toBe(1);
  });

  it('selecting an existing session sends session/load to bind and replay (counter: 1 session/load)', async () => {
    const sock = await mount();
    const before = sock.frames().length;
    await act(async () => {
      state?.navigator.onSelectSession?.('s7');
      await Promise.resolve();
    });
    const loads = sock.frames().slice(before).filter((f) => f.method === 'session/load');
    expect(loads.length).toBe(1);
    expect(loads[0].params).toEqual({ sessionId: 's7' });
    expect(state?.sessionId).toBe('s7');
  });

  it('newSession targets the workspace chosen in the picker (counter: workspaceId w2)', async () => {
    const sock = await mount();
    const before = sock.frames().length;
    let created: string | undefined;
    const pendingNew = state!.newSession!('w2').then((id) => {
      created = id;
    });
    await act(async () => {
      await Promise.resolve();
    });
    const pending = sock.frames().slice(before).filter((f) => f.method === '_gen/sessions/new');
    expect(pending.length).toBe(1);
    expect(pending[0].params).toEqual({ workspaceId: 'w2' });
    await act(async () => {
      sock.deliver({ jsonrpc: '2.0', id: pending[0].id, result: { session_id: 's5' } }, 5);
      await Promise.resolve();
    });
    const treeCalls = sock.frames().slice(before).filter((f) => f.method === '_gen/tree');
    await act(async () => {
      sock.deliver({ jsonrpc: '2.0', id: treeCalls[0]?.id, result: { machines: [] } }, 6);
      await pendingNew;
    });
    expect(created).toBe('s5');
  });

  it('exposes workspaces, busy and openSession at the top level', async () => {
    const sock = await mount();
    const req = sock.frames().find((f) => f.method === '_gen/workspaces/list');
    expect(req).toBeDefined();
    await act(async () => {
      sock.deliver(
        {
          jsonrpc: '2.0',
          id: req?.id,
          result: {
            workspaces: [
              { workspace_id: 'w1', name: 'repo-a', path: '/a', role: 'primary', trusted: true },
              { workspace_id: 'w2', name: 'repo-b', path: '/b', role: 'secondary', trusted: true },
            ],
          },
        },
        8,
      );
      await Promise.resolve();
    });
    expect(state?.workspaces?.length).toBe(2);
    expect(state?.busy).toBe(false);
    expect(typeof state?.openSession).toBe('function');
    const before = sock.frames().length;
    await act(async () => {
      state?.openSession?.('s3');
      await Promise.resolve();
    });
    expect(sock.frames().slice(before).some((f) => f.method === 'session/load')).toBe(true);
  });

  it('openSession refetches the tree after load so daemon-recorded fields (model) land (counter: 1 session/load then 1 _gen/tree)', async () => {
    const sock = await mount();
    const before = sock.frames().length;
    await act(async () => {
      state?.openSession?.('s3');
      await Promise.resolve();
    });
    const load = sock.frames().slice(before).find((f) => f.method === 'session/load');
    expect(load).toBeDefined();
    const mid = sock.frames().length;
    await act(async () => {
      sock.deliver({ jsonrpc: '2.0', id: load?.id, result: {} }, 9);
      await Promise.resolve();
    });
    const treeCalls = sock.frames().slice(mid).filter((f) => f.method === '_gen/tree');
    expect(treeCalls.length).toBe(1);
    await act(async () => {
      sock.deliver({ jsonrpc: '2.0', id: treeCalls[0].id, result: { machines: [] } }, 10);
      await Promise.resolve();
    });
  });

  it('a sessionId option (deep link) attaches once on connect (counter: 1 session/load)', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const ProbeDeepLink = () => {
      state = useWorkspaceState({ accountId: 'a1', instanceId: 'i1', sessionId: 's-deep' });
      return null;
    };
    await act(async () => {
      root?.render(
        <GenWorkspaceProvider instanceId="i1" url="wss://gsm.test/live" Workspace={() => null}>
          <ProbeDeepLink />
        </GenWorkspaceProvider>,
      );
      await Promise.resolve();
    });
    const sock = FakeSocket.last;
    await act(async () => {
      await Promise.resolve();
    });
    // No load yet: the effect waits for the tree to resolve the session's cwd.
    expect(sock.frames().filter((f) => f.method === 'session/load').length).toBe(0);
    const treeReq = sock.frames().find((f) => f.method === '_gen/tree');
    const wsReq = sock.frames().find((f) => f.method === '_gen/workspaces/list');
    await act(async () => {
      sock.deliver(
        {
          jsonrpc: '2.0',
          id: treeReq?.id,
          result: {
            machines: [
              {
                machine_id: 'm1',
                instances: [
                  {
                    instance_id: 'i1',
                    name: 'gen',
                    workspaces: [{ workspace_id: 'w1', name: 'repo', path: '/repo', sessions: [{ session_id: 's-deep', title: 't', activity: 'idle' }] }],
                    sessions: [{ session_id: 's-deep', workspace_id: 'w1', title: 't', activity: 'idle' }],
                  },
                ],
              },
            ],
          },
        },
        7,
      );
      sock.deliver(
        {
          jsonrpc: '2.0',
          id: wsReq?.id,
          result: { workspaces: [{ workspace_id: 'w1', name: 'repo', path: '/repo', role: 'primary', trusted: true }] },
        },
        8,
      );
      await Promise.resolve();
    });
    const loads = sock.frames().filter((f) => f.method === 'session/load');
    expect(loads.length).toBe(1);
    expect(loads[0].params).toEqual({ sessionId: 's-deep', cwd: '/repo', mcpServers: [] });
    expect(state?.sessionId).toBe('s-deep');
  });

  it('palette onSelect executes the command as a prompt (counter: 1 session/prompt, text /compact)', async () => {
    const sock = await mount();
    const before = sock.frames().length;
    await act(async () => {
      state?.palette.onSelect?.('compact');
      await Promise.resolve();
    });
    const created = sock.frames().slice(before).filter((f) => f.method === '_gen/sessions/new');
    expect(created.length).toBe(1);
    const mid = sock.frames().length;
    await act(async () => {
      sock.deliver({ jsonrpc: '2.0', id: created[0].id, result: { session_id: 's9' } }, 5);
      await Promise.resolve();
    });
    const treeCalls = sock.frames().slice(mid).filter((f) => f.method === '_gen/tree');
    await act(async () => {
      sock.deliver({ jsonrpc: '2.0', id: treeCalls[0]?.id, result: { machines: [] } }, 6);
      await Promise.resolve();
    });
    const prompts = sock.frames().filter((f) => f.method === 'session/prompt');
    expect(prompts.length).toBe(1);
    expect(prompts[0].params).toEqual({ sessionId: 's9', prompt: [{ type: 'text', text: '/compact' }] });
    expect(state?.palette.open).toBe(false);
    expect(state?.composer.value).toBe('');
  });

  it('newSession passes an explicit cwd to _gen/sessions/new (counter: 1 frame, cwd /repo/sub)', async () => {
    const sock = await mount();
    const before = sock.frames().length;
    let created: string | undefined;
    const pendingNew = state!.newSession!('w2', '/repo/sub').then((id) => {
      created = id;
    });
    await act(async () => {
      await Promise.resolve();
    });
    const pending = sock.frames().slice(before).filter((f) => f.method === '_gen/sessions/new');
    expect(pending.length).toBe(1);
    expect(pending[0].params).toEqual({ workspaceId: 'w2', cwd: '/repo/sub' });
    await act(async () => {
      sock.deliver({ jsonrpc: '2.0', id: pending[0].id, result: { session_id: 's5' } }, 5);
      await Promise.resolve();
    });
    const treeCalls = sock.frames().slice(before).filter((f) => f.method === '_gen/tree');
    await act(async () => {
      sock.deliver({ jsonrpc: '2.0', id: treeCalls[0]?.id, result: { machines: [] } }, 6);
      await pendingNew;
    });
    expect(created).toBe('s5');
  });

  it('listWorkspaceDirs maps the _gen/fs/list entries (counter: 2 dirs)', async () => {
    const sock = await mount();
    const before = sock.frames().length;
    let dirs: { name: string; path: string }[] | undefined;
    const pending = state!.listWorkspaceDirs!('/repo').then((d) => {
      dirs = d;
    });
    await act(async () => {
      await Promise.resolve();
    });
    const req = sock.frames().slice(before).find((f) => f.method === '_gen/fs/list');
    expect(req).toBeDefined();
    expect(req?.params).toEqual({ path: '/repo' });
    await act(async () => {
      sock.deliver(
        { jsonrpc: '2.0', id: req?.id, result: { path: '/repo', entries: [{ name: 'a', path: '/repo/a' }, { name: 'b', path: '/repo/b' }] } },
        5,
      );
      await pending;
    });
    expect(dirs).toEqual([
      { name: 'a', path: '/repo/a' },
      { name: 'b', path: '/repo/b' },
    ]);
  });

  it('setWorkspaceDefault sends _gen/workspaces/set-default then refetches the tree and the workspaces list (counter: 1 set-default, params {instanceId, workspaceId, cwd})', async () => {
    const sock = await mount();
    const before = sock.frames().length;
    let done = false;
    const pending = state!.setWorkspaceDefault!('w2', '/repo/sub').then(() => {
      done = true;
    });
    await act(async () => {
      await Promise.resolve();
    });
    const req = sock.frames().slice(before).find((f) => f.method === '_gen/workspaces/set-default');
    expect(req).toBeDefined();
    expect(req?.params).toEqual({ instanceId: 'i1', workspaceId: 'w2', cwd: '/repo/sub' });
    await act(async () => {
      sock.deliver({ jsonrpc: '2.0', id: req?.id, result: {} }, 5);
      await Promise.resolve();
    });
    // The workspace's path lives in both feeds — the hook refetches each so
    // the new default lands without a remount.
    const treeCalls = sock.frames().slice(before).filter((f) => f.method === '_gen/tree');
    const wsCalls = sock.frames().slice(before).filter((f) => f.method === '_gen/workspaces/list');
    expect(treeCalls.length).toBe(1);
    expect(wsCalls.length).toBe(1);
    await act(async () => {
      sock.deliver({ jsonrpc: '2.0', id: treeCalls[0]?.id, result: { machines: [] } }, 6);
      sock.deliver({ jsonrpc: '2.0', id: wsCalls[0]?.id, result: { workspaces: [] } }, 7);
      await pending;
    });
    expect(done).toBe(true);
  });
});
