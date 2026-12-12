// @vitest-environment jsdom
// RED-first contract test for the `extended` assembly: every slot must match
// the surfaces-core panel prop contract (brief seam-gsm3, measured table).
// Counters (one per test): notices-shape:1, mentions-shape:1,
// attachments-items:1, queue-prompts:1, goals-shape:1, rewind-snapshots:1,
// agents-shape:1, artifacts-shape:1, files-entries:1, splitview-panes:1,
// session-state:1, session-withheld:1, interrupted-treesession:1,
// rich-withheld:1, manage-conform:1, manage-withheld:1.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { act, type ReactNode } from 'react';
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
  const tree: ReactNode = (
    <GenWorkspaceProvider instanceId="i1" url="wss://gsm.test/live" Workspace={() => null}>
      <Probe {...props} />
    </GenWorkspaceProvider>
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

describe('useWorkspaceState extended assembly (surfaces-core contracts)', () => {
  it('notices-shape:1 — extended.notices is { notices: Notice[] } with kind/message intact', async () => {
    const sock = await mount();
    await deliver(sock, '_gen/guard/notices', {
      notices: [
        { kind: 'residue', message: 'leftover files' },
        { kind: 'pre_commit', message: 'check gate' },
      ],
    });
    const notices = state?.extended.notices as { notices?: Array<{ kind: string; message: string }> } | undefined;
    expect(Array.isArray(notices?.notices)).toBe(true);
    expect(notices?.notices).toEqual([
      { kind: 'residue', message: 'leftover files' },
      { kind: 'pre_commit', message: 'check gate' },
    ]);
  });

  it('mentions-panel:0 — completion candidates never reach the conversation mentions panel', async () => {
    const sock = await mount({ workspaceId: 'w1', sessionId: 's1' });
    await deliver(sock, '_gen/mentions/list', { mentions: [{ id: 'm1', label: 'marcus' }] });
    expect(state?.extended.mentions).toBeUndefined();
  });

  it('context-panel:2 — extended.context only when the daemon reports a real budget', async () => {
    const sock = await mount({ workspaceId: 'w1', sessionId: 's1' });
    await deliver(sock, '_gen/context', { used: 0, max: 0 });
    expect(state?.extended.context).toBeUndefined();
  });

  it('context-panel:1 — a real budget reaches extended.context', async () => {
    const sock = await mount({ workspaceId: 'w1', sessionId: 's1' });
    await deliver(sock, '_gen/context', { used: 120, max: 1000 });
    expect(state?.extended.context).toEqual({ usedTokens: 120, maxTokens: 1000 });
  });

  it('attachments-items:1 — extended.attachments is { items: Attachment[] }', async () => {
    const sock = await mount({ workspaceId: 'w1', sessionId: 's1' });
    await deliver(sock, '_gen/attachments/list', { attachments: [{ attachment_id: 'a1', name: 'plan.md', size_bytes: 12 }] });
    const attachments = state?.extended.attachments as { items?: Array<{ attachmentId: string; name: string; kind: string; sizeBytes: number }> } | undefined;
    expect(Array.isArray(attachments?.items)).toBe(true);
    expect(attachments?.items).toEqual([{ attachmentId: 'a1', name: 'plan.md', kind: 'file', sizeBytes: 12 }]);
  });

  it('queue-prompts:1 — extended.queue is { prompts: string[] }', async () => {
    const sock = await mount({ workspaceId: 'w1', sessionId: 's1' });
    await deliver(sock, '_gen/prompts/queue', { prompts: ['next step', 'then test'] });
    const queue = state?.extended.queue as { prompts?: string[] } | undefined;
    expect(Array.isArray(queue?.prompts)).toBe(true);
    expect(queue?.prompts).toEqual(['next step', 'then test']);
  });

  it('goals-shape:1 — extended.goals is { goals: Goal[] }', async () => {
    const sock = await mount({ workspaceId: 'w1', sessionId: 's1' });
    await deliver(sock, '_gen/goals/list', { goals: [{ goal_id: 'g1', text: 'ship it', status: 'active' }] });
    const goals = state?.extended.goals as { goals?: Array<{ goalId: string; text: string; status: string }> } | undefined;
    expect(Array.isArray(goals?.goals)).toBe(true);
    expect(goals?.goals).toEqual([{ goalId: 'g1', text: 'ship it', status: 'active' }]);
  });

  it('rewind-snapshots:1 — extended.rewind is { snapshots: Snapshot[] }', async () => {
    const sock = await mount({ workspaceId: 'w1', sessionId: 's1' });
    await deliver(sock, '_gen/rewind/list', { snapshots: [{ snapshot_id: 'r1', seq: 1, label: 'before edit' }] });
    const rewind = state?.extended.rewind as { snapshots?: Array<{ snapshotId: string; seq: number; label: string }> } | undefined;
    expect(Array.isArray(rewind?.snapshots)).toBe(true);
    expect(rewind?.snapshots).toEqual([{ snapshotId: 'r1', seq: 1, label: 'before edit' }]);
  });

  it('agents-shape:1 — extended.agents is { agents: Agent[] }', async () => {
    const sock = await mount({ workspaceId: 'w1', sessionId: 's1' });
    await deliver(sock, '_gen/subagents/list', { agents: [{ agent_id: 'ag1', name: 'scout', state: 'running', role: 'search' }] });
    const agents = state?.extended.agents as { agents?: Array<{ agentId: string; name: string; state: string; role: string }> } | undefined;
    expect(Array.isArray(agents?.agents)).toBe(true);
    expect(agents?.agents).toEqual([{ agentId: 'ag1', name: 'scout', state: 'running', role: 'search' }]);
  });

  it('artifacts-shape:1 — extended.artifacts is { artifacts: Artifact[] }', async () => {
    const sock = await mount({ workspaceId: 'w1', sessionId: 's1' });
    await deliver(sock, '_gen/artifacts/list', { artifacts: [{ artifact_id: 'ar1', name: 'out.png', kind: 'image', path: '/o/out.png' }] });
    const artifacts = state?.extended.artifacts as { artifacts?: Array<{ artifactId: string; name: string; kind: string; path: string }> } | undefined;
    expect(Array.isArray(artifacts?.artifacts)).toBe(true);
    expect(artifacts?.artifacts).toEqual([{ artifactId: 'ar1', name: 'out.png', kind: 'image', path: '/o/out.png' }]);
  });

  it('files-entries:1 — extended.files is { entries: FileNode[] }', async () => {
    const sock = await mount();
    await deliver(sock, '_gen/files/list', { files: [{ path: '/repo/a.ts', name: 'a.ts', kind: 'file', size_bytes: 12 }] });
    const files = state?.extended.files as { entries?: Array<{ path: string; name: string; kind: string; sizeBytes?: number }> } | undefined;
    expect(Array.isArray(files?.entries)).toBe(true);
    expect(files?.entries).toEqual([{ path: '/repo/a.ts', name: 'a.ts', kind: 'file', sizeBytes: 12 }]);
  });

  it('splitview-panes:0 — a single session never emits a split view (no raw-id pane)', async () => {
    await mount({ workspaceId: 'w1', sessionId: 's1' });
    expect(state?.extended.splitView).toBeUndefined();
  });

  it('session-state:1 — extended.session.state is the tree entry state, title falls back to the id prefix', async () => {
    const sock = await mount({ workspaceId: 'w1', sessionId: 's1' });
    await deliver(sock, '_gen/tree', {
      machines: [
        {
          machine_id: 'm1',
          instances: [
            {
              instance_id: 'i1',
              name: 'gen',
              health: 'listening',
              workspaces: [
                { workspace_id: 'w1', name: 'repo', path: '/repo', sessions: [{ session_id: 's1', title: 'my session', activity: 'running' }] },
              ],
            },
          ],
        },
      ],
    });
    expect(state?.extended.session).toEqual({ sessionId: 's1', title: 'my session', state: 'running' });
  });

  it('session-fallback:1 — an untitled session labels "<workspace> · <last8>" and carries the model', async () => {
    const sock = await mount({ workspaceId: 'w1', sessionId: 's1abcdefgh' });
    await deliver(sock, '_gen/tree', {
      machines: [
        {
          machine_id: 'm1',
          instances: [
            {
              instance_id: 'i1',
              name: 'gen',
              health: 'listening',
              workspaces: [
                { workspace_id: 'w1', name: 'repo', path: '/repo', sessions: [{ session_id: 's1abcdefgh', title: '', activity: 'idle', model: 'sonnet' }] },
              ],
            },
          ],
        },
      ],
    });
    await deliver(sock, '_gen/workspaces/list', {
      workspaces: [{ workspace_id: 'w1', name: 'repo', path: '/repo', role: 'primary', trusted: true }],
    });
    expect(state?.extended.session).toEqual({ sessionId: 's1abcdefgh', title: 'repo · abcdefgh', state: 'idle', model: 'sonnet' });
  });

  it('session-withheld:1 — no matching tree entry means extended.session is undefined', async () => {
    const sock = await mount({ workspaceId: 'w1', sessionId: 's1' });
    await deliver(sock, '_gen/tree', {
      machines: [
        {
          machine_id: 'm1',
          instances: [
            {
              instance_id: 'i1',
              name: 'gen',
              health: 'listening',
              workspaces: [
                { workspace_id: 'w1', name: 'repo', path: '/repo', sessions: [{ session_id: 'other', title: 't', activity: 'idle' }] },
              ],
            },
          ],
        },
      ],
    });
    expect(state?.extended.session).toBeUndefined();
  });

  it('interrupted-treesession:1 — every item carries sessionId/workspaceId/title/state==="interrupted"', async () => {
    const sock = await mount();
    await deliver(sock, '_gen/sessions/interrupted/list', {
      interrupted: [
        { session_id: 'si1', title: 'stuck run', seq: 3 },
        { session_id: 'si2', title: 'stuck run 2', seq: 4 },
      ],
    });
    const interrupted = state?.extended.interrupted as
      | { sessions?: Array<{ sessionId: string; workspaceId: string; title: string; state: string }>; onResume?: unknown; onDismiss?: unknown }
      | undefined;
    expect(Array.isArray(interrupted?.sessions)).toBe(true);
    expect(interrupted?.sessions?.length).toBe(2);
    for (const item of interrupted?.sessions ?? []) {
      expect(item.sessionId).toBeTypeOf('string');
      expect(item.workspaceId).toBe('w1');
      expect(item.title).toBeTypeOf('string');
      expect(item.state).toBe('interrupted');
    }
    expect(interrupted?.sessions).toEqual([
      { sessionId: 'si1', title: 'stuck run', state: 'interrupted', seq: 3, workspaceId: 'w1' },
      { sessionId: 'si2', title: 'stuck run 2', state: 'interrupted', seq: 4, workspaceId: 'w1' },
    ]);
    expect(typeof interrupted?.onResume).toBe('function');
    expect(typeof interrupted?.onDismiss).toBe('function');
  });

  it('rich-withheld:1 — extended.rich is undefined (Transcript renders via the wave-1 prop)', async () => {
    const sock = await mount({ workspaceId: 'w1', sessionId: 's1' });
    expect('rich' in (state?.extended ?? {})).toBe(false);
  });

  it('manage-conform:1 — manage is a SINGLE card with exactly the data keys and the four callbacks', async () => {
    const sock = await mount();
    await deliver(sock, '_gen/workspaces/list', {
      workspaces: [
        { workspace_id: 'w1', name: 'repo', path: '/repo', trusted: true, role: 'primary' },
        { workspace_id: 'w2', name: 'other', path: '/other', trusted: false, role: 'secondary' },
      ],
    });
    const manage = state?.extended.manage as
      | {
          workspaceId?: string;
          name?: string;
          path?: string;
          trusted?: boolean;
          role?: string;
          onTrust?: unknown;
          onRename?: unknown;
          onRemove?: unknown;
          onSetRole?: unknown;
        }
      | undefined;
    expect(manage).toBeDefined();
    expect(manage?.workspaceId).toBe('w1');
    expect(manage?.name).toBe('repo');
    expect(manage?.path).toBe('/repo');
    expect(manage?.trusted).toBe(true);
    expect(manage?.role).toBe('primary');
    expect(Object.keys(manage ?? {}).sort()).toEqual(['name', 'onRemove', 'onRename', 'onSetRole', 'onTrust', 'path', 'role', 'trusted', 'workspaceId']);
    expect(typeof manage?.onTrust).toBe('function');
    expect(typeof manage?.onRename).toBe('function');
    expect(typeof manage?.onRemove).toBe('function');
    expect(typeof manage?.onSetRole).toBe('function');
  });

  it('manage-withheld:1 — an empty workspaces list means extended.manage is undefined', async () => {
    const sock = await mount();
    await deliver(sock, '_gen/workspaces/list', { workspaces: [] });
    expect(state?.extended.manage).toBeUndefined();
  });
});
