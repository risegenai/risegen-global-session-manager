/**
 * The one live workspace state for every channel (architecture §9): subscribes
 * to the transport ONCE, correlates `_gen/*` replies, and hands the channels
 * ready-made panel props. The presentation package stays pure; the channels
 * stop re-implementing the mapping.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AcpMessage } from '../GsmMuxTransport.js';
import { appendUpdate, commandsFrom, planFrom, type PaletteCommand, type PlanItem, type TranscriptBlock } from '../workspace/feed.js';
import { mapChanges, mapDiff, mapHealth, mapMachines, mapTree, type ChangeFile, type DiffView, type InstanceCapacity, type InstanceHealth, type MachineView, type TreeMachine } from '../workspace/panels.js';
import { decisionReply, permissionFrom, resolveDecision, type DecisionAction, type PendingPermission } from '../workspace/permission.js';
import { Rpc } from '../workspace/rpc.js';
import { useGenWorkspace } from './GenWorkspaceProvider.js';

export interface UseWorkspaceStateOptions {
  accountId: string;
  instanceId: string;
  instanceName?: string;
  workspaceId?: string;
  sessionId?: string;
}

export type DiffMode = 'unified' | 'split';

const EMPTY_CAPACITY: InstanceCapacity = { sessions: 0, total_sessions: 0, queued_prompts: 0 };

export function useWorkspaceState(opts: UseWorkspaceStateOptions) {
  const { transport, connected } = useGenWorkspace();
  const { accountId, instanceId, workspaceId } = opts;

  const [blocks, setBlocks] = useState<TranscriptBlock[]>([]);
  const [plan, setPlan] = useState<PlanItem[]>([]);
  const [commands, setCommands] = useState<PaletteCommand[]>([]);
  const [tree, setTree] = useState<TreeMachine[]>([]);
  const [machines, setMachines] = useState<MachineView[]>([]);
  const [files, setFiles] = useState<ChangeFile[]>([]);
  const [diff, setDiff] = useState<DiffView | undefined>(undefined);
  const [mode, setMode] = useState<DiffMode>('unified');
  const [health, setHealth] = useState<InstanceHealth>('offline');
  const [capacity, setCapacity] = useState<InstanceCapacity>(EMPTY_CAPACITY);
  const [permission, setPermission] = useState<PendingPermission | undefined>(undefined);
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sessionId, setSessionId] = useState(opts.sessionId ?? '');
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;
  const permissionRef = useRef(permission);
  permissionRef.current = permission;

  const rpc = useMemo(() => new Rpc(transport), [transport]);
  useEffect(() => () => rpc.dispose(), [rpc]);

  // One subscription per transport. The remover is what keeps a re-run from
  // appending every streamed block a second time (SC-004: 0 duplicates).
  useEffect(() => {
    return transport.onMessage((m: AcpMessage) => {
      setBlocks((prev) => appendUpdate(prev, m));
      setPlan((prev) => planFrom(prev, m));
      setCommands((prev) => commandsFrom(prev, m));
      const incoming = permissionFrom(m);
      if (incoming) setPermission(incoming);
    });
  }, [transport]);

  const call = useCallback(
    async (method: string, params: Record<string, unknown>): Promise<unknown> => {
      try {
        return await rpc.request(method, params);
      } catch {
        return undefined;
      }
    },
    [rpc],
  );

  useEffect(() => {
    if (!connected) return;
    let live = true;
    // Each panel settles on its own reply: one slow or withheld capability
    // must not blank the others (FR-023/037).
    void call('_gen/tree', { accountId }).then((t) => {
      if (live) setTree(mapTree(t));
    });
    void call('_gen/machines/list', { accountId }).then((m) => {
      if (live) setMachines(mapMachines(m));
    });
    void call('_gen/health', { instanceId }).then((h) => {
      if (!live) return;
      const mapped = mapHealth(h);
      setHealth(mapped.health);
      setCapacity(mapped.capacity);
    });
    return () => {
      live = false;
    };
  }, [connected, accountId, instanceId, call]);

  const target = sessionId || workspaceId;
  useEffect(() => {
    if (!connected || !target) return;
    let live = true;
    void call('_gen/changes/list', sessionId ? { sessionId } : { workspaceId }).then((r) => {
      if (live) setFiles(mapChanges(r));
    });
    return () => {
      live = false;
    };
  }, [connected, target, sessionId, workspaceId, call]);

  const selectFile = useCallback(
    (path: string) => {
      void call('_gen/changes/diff', { workspaceId, path, mode }).then((r) => setDiff(mapDiff(r)));
    },
    [call, workspaceId, mode],
  );

  const send = useCallback(
    (text: string) => {
      const body = text.trim();
      if (!body) return;
      setDraft('');
      setBusy(true);
      void (async () => {
        let id = sessionRef.current;
        if (!id) {
          const created = (await call('_gen/sessions/new', { workspaceId })) as { session_id?: string } | undefined;
          id = created?.session_id ?? '';
          if (!id) {
            setBusy(false);
            return;
          }
          setSessionId(id);
        }
        await call('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: body }] });
        setBusy(false);
      })();
    },
    [call, workspaceId],
  );

  const cancel = useCallback(() => {
    setBusy(false);
    if (sessionRef.current) void call('session/cancel', { sessionId: sessionRef.current });
  }, [call]);

  const decide = useCallback(
    (action: DecisionAction) => {
      const next = resolveDecision(permissionRef.current, action);
      if (!next || next === permissionRef.current) return;
      permissionRef.current = next;
      setPermission(next);
      const reply = decisionReply(next);
      if (reply) transport.send(reply);
    },
    [transport],
  );

  return {
    connected,
    sessionId,
    navigator: { machines: tree, onSelectSession: (id: string) => setSessionId(id) },
    transcript: { blocks },
    changes: { files, diff, mode, onSelectFile: selectFile, onModeChange: setMode },
    plan: { items: plan },
    machines: { machines },
    palette: {
      commands,
      open: paletteOpen,
      query,
      onQuery: setQuery,
      onSelect: (id: string) => {
        setPaletteOpen(false);
        setDraft(`/${id} `);
      },
    },
    instance: {
      instanceId,
      name: opts.instanceName ?? instanceId,
      health: connected ? health : 'offline',
      capacity,
      onRestart: () => void call('_gen/instance/restart', { instanceId }),
    },
    composer: { value: draft, disabled: busy, onValueChange: setDraft, onSend: send, onCancel: cancel },
    decision: permission
      ? {
          permissionId: permission.permissionId,
          state: permission.state,
          title: permission.title,
          onAllow: () => decide('allow'),
          onDeny: () => decide('deny'),
          onCancel: () => decide('cancel'),
        }
      : undefined,
    setPaletteOpen,
  };
}

export type WorkspaceState = ReturnType<typeof useWorkspaceState>;
