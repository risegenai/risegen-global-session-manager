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
import { mapAttachments, mapContext, mapGoals, mapMentions, mapQueue, mapRewind, type Attachment, type ContextUsage, type Goal, type Mention, type Snapshot } from '../workspace/extended.js';
import { mapAgents, mapArtifacts, mapFiles, mapInterrupted, mapNotices, mapWorkspaces, type Agent, type Artifact, type FileNode, type InterruptedSession, type Notice, type WorkspaceView } from '../workspace/extended2.js';
import { decisionReply, permissionFrom, resolveDecisionByOption, type PendingPermission } from '../workspace/permission.js';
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
  const [goals, setGoals] = useState<Goal[]>([]);
  const [context, setContext] = useState<ContextUsage>({ usedTokens: 0, maxTokens: 0 });
  const [queue, setQueue] = useState<string[]>([]);
  const [rewind, setRewind] = useState<Snapshot[]>([]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [mentions, setMentions] = useState<Mention[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [fileNodes, setFileNodes] = useState<FileNode[]>([]);
  const [interrupted, setInterrupted] = useState<InterruptedSession[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceView[]>([]);
  // Explicit prop wins; otherwise fall back to the primary/first registered workspace.
  const resolvedWorkspaceId =
    workspaceId ??
    workspaces.find((w) => w.role === 'primary')?.workspaceId ??
    workspaces[0]?.workspaceId;
  const [sessionId, setSessionId] = useState(opts.sessionId ?? '');
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;
  const permissionRef = useRef(permission);
  permissionRef.current = permission;

  const rpc = useMemo(() => new Rpc(transport), [transport]);
  useEffect(() => {
    rpc.attach();
    return () => rpc.detach();
  }, [rpc]);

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

  const refreshTree = useCallback(() => {
    return call('_gen/tree', { accountId }).then((t) => {
      setTree(mapTree(t));
    });
  }, [call, accountId]);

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

  // A session arriving as an option (deep link) still needs the attach:
  // session/load binds the channel at the daemon and replays the persisted
  // transcript. Fires once — sessions opened later go through openSession.
  // The engine validates cwd, so the workspace path rides along when known.
  const initialLoadRef = useRef(false);
  const sessionCwd = useCallback(
    (id: string): string | undefined => {
      const instances = tree.flatMap((m) => m.instances);
      const wsId = instances.flatMap((i) => i.sessions).find((s) => s.sessionId === id)?.workspaceId;
      return instances.flatMap((i) => i.workspaces).find((w) => w.workspaceId === wsId)?.path;
    },
    [tree],
  );
  useEffect(() => {
    if (!connected || initialLoadRef.current || !opts.sessionId) return;
    const cwd = sessionCwd(opts.sessionId);
    if (!cwd && tree.length === 0) return; // wait for the tree to resolve the workspace
    initialLoadRef.current = true;
    // Without a resolved cwd the engine rejects the replay — the request
    // still binds the channel at the daemon, so updates keep flowing.
    void call('session/load', cwd ? { sessionId: opts.sessionId, cwd, mcpServers: [] } : { sessionId: opts.sessionId });
  }, [connected, call, opts.sessionId, sessionCwd, tree]);

  const target = sessionId || resolvedWorkspaceId;
  useEffect(() => {
    if (!connected || !target) return;
    let live = true;
    void call('_gen/changes/list', sessionId ? { sessionId } : { workspaceId: resolvedWorkspaceId }).then((r) => {
      if (live) setFiles(mapChanges(r));
    });
    return () => {
      live = false;
    };
  }, [connected, target, sessionId, resolvedWorkspaceId, call]);

  // Wave-2 conversation feeds: session-scoped, each settles on its own reply
  // (FR-023/037) so one slow capability never blanks the others.
  useEffect(() => {
    if (!connected || !sessionId) return;
    let live = true;
    void call('_gen/goals/list', { sessionId }).then((r) => {
      if (live) setGoals(mapGoals(r));
    });
    void call('_gen/context', { sessionId }).then((r) => {
      if (live) setContext(mapContext(r));
    });
    void call('_gen/prompts/queue', { sessionId }).then((r) => {
      if (live) setQueue(mapQueue(r));
    });
    void call('_gen/rewind/list', { sessionId }).then((r) => {
      if (live) setRewind(mapRewind(r));
    });
    void call('_gen/attachments/list', { sessionId }).then((r) => {
      if (live) setAttachments(mapAttachments(r));
    });
    void call('_gen/mentions/list', { query: '' }).then((r) => {
      if (live) setMentions(mapMentions(r));
    });
    return () => {
      live = false;
    };
  }, [connected, sessionId, call]);

  // Wave-2 inspector/navigator/manage feeds: each settles on its own reply
  // (FR-023/037) so one slow capability never blanks the others.
  useEffect(() => {
    if (!connected) return;
    let live = true;
    if (sessionId) {
      void call('_gen/subagents/list', { sessionId }).then((r) => {
        if (live) setAgents(mapAgents(r));
      });
      void call('_gen/artifacts/list', { sessionId }).then((r) => {
        if (live) setArtifacts(mapArtifacts(r));
      });
    }
    if (resolvedWorkspaceId) {
      void call('_gen/files/list', { workspaceId: resolvedWorkspaceId }).then((r) => {
        if (live) setFileNodes(mapFiles(r));
      });
    }
    void call('_gen/sessions/interrupted/list', {}).then((r) => {
      if (live) setInterrupted(mapInterrupted(r));
    });
    void call('_gen/guard/notices', {}).then((r) => {
      if (live) setNotices(mapNotices(r));
    });
    void call('_gen/workspaces/list', { instanceId }).then((r) => {
      if (live) setWorkspaces(mapWorkspaces(r));
    });
    return () => {
      live = false;
    };
  }, [connected, sessionId, resolvedWorkspaceId, instanceId, call]);

  const selectFile = useCallback(
    (path: string) => {
      void call('_gen/changes/diff', { workspaceId: resolvedWorkspaceId, path, mode }).then((r) => setDiff(mapDiff(r)));
    },
    [call, resolvedWorkspaceId, mode],
  );

  const newSession = useCallback(async (targetWorkspaceId?: string, cwd?: string): Promise<string | undefined> => {
    const created = (await call('_gen/sessions/new', {
      workspaceId: targetWorkspaceId ?? resolvedWorkspaceId,
      ...(cwd ? { cwd } : {}),
    })) as { session_id?: string } | undefined;
    const id = created?.session_id ?? '';
    if (!id) return undefined;
    setSessionId(id);
    // The daemon's tree is the listing's source of truth — refetch so the new
    // node appears in the navigator without a remount.
    await refreshTree();
    return id;
  }, [call, resolvedWorkspaceId, refreshTree]);

  // Attaching to an existing session: the daemon binds the channel to the
  // session on any request naming it, so session/load both binds and replays
  // the persisted transcript (an "already open" reply still leaves the
  // channel bound — live updates keep flowing).
  const openSession = useCallback(
    (id: string) => {
      setSessionId(id);
      setBlocks([]);
      setPlan([]);
      const cwd = sessionCwd(id);
      void call('session/load', cwd ? { sessionId: id, cwd, mcpServers: [] } : { sessionId: id }).then(() =>
        refreshTree(),
      );
    },
    [call, sessionCwd, refreshTree],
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
          id = (await newSession()) ?? '';
          if (!id) {
            setBusy(false);
            return;
          }
        }
        await call('session/prompt', { sessionId: id, prompt: [{ type: 'text', text: body }] });
        setBusy(false);
      })();
    },
    [call, newSession],
  );

  const cancel = useCallback(() => {
    setBusy(false);
    if (sessionRef.current) void call('session/cancel', { sessionId: sessionRef.current });
  }, [call]);

  // Option-driven resolution (layout.md §8): the card's onSelect echoes the
  // chosen optionId and the wire reply selects exactly it — never reduced to
  // a boolean allow/deny.
  const decideByOption = useCallback(
    (optionId: string) => {
      const next = resolveDecisionByOption(permissionRef.current, optionId);
      if (!next || next === permissionRef.current) return;
      permissionRef.current = next;
      setPermission(next);
      const reply = decisionReply(next);
      if (reply) transport.send(reply);
    },
    [transport],
  );

  // Wave-2 dispatchers: each rides the same `call` and refreshes its own feed.
  const onRestore = useCallback(
    (snapshotId: string) => {
      void call('_gen/rewind/restore', { snapshotId });
    },
    [call],
  );

  const refreshInterrupted = useCallback(() => {
    void call('_gen/sessions/interrupted/list', {}).then((r) => setInterrupted(mapInterrupted(r)));
  }, [call]);

  const onResume = useCallback(
    (id: string) => {
      void call('_gen/sessions/interrupted/resume', { sessionId: id }).then(() => refreshInterrupted());
    },
    [call, refreshInterrupted],
  );

  const onDismiss = useCallback(
    (id: string) => {
      void call('_gen/sessions/interrupted/dismiss', { sessionId: id }).then(() => refreshInterrupted());
    },
    [call, refreshInterrupted],
  );

  const onGuardOverride = useCallback(
    (reason: string) => {
      void call('_gen/guard/override', { reason });
    },
    [call],
  );

  const onQueue = useCallback(
    (text: string) => {
      void call('_gen/prompts/queue', { sessionId: sessionRef.current, text });
    },
    [call],
  );

  const onSetGoal = useCallback(
    (goalId: string, text: string, status: Goal['status']) => {
      void call('_gen/goals/set', { sessionId: sessionRef.current, goalId, text, status });
    },
    [call],
  );

  const listWorkspaceDirs = useCallback(
    async (absPath: string): Promise<{ name: string; path: string }[]> => {
      const reply = (await call('_gen/fs/list', { path: absPath })) as { entries?: { name: string; path: string }[] } | undefined;
      return Array.isArray(reply?.entries) ? reply.entries : [];
    },
    [call],
  );

  const refreshWorkspaces = useCallback(() => {
    void call('_gen/workspaces/list', { instanceId }).then((r) => setWorkspaces(mapWorkspaces(r)));
  }, [call, instanceId]);

  const onTrust = useCallback(
    (id: string) => {
      void call('_gen/workspaces/trust', { workspaceId: id }).then(() => refreshWorkspaces());
    },
    [call, refreshWorkspaces],
  );

  const onRole = useCallback(
    (id: string, role: 'primary' | 'secondary') => {
      void call('_gen/workspaces/role', { workspaceId: id, role }).then(() => refreshWorkspaces());
    },
    [call, refreshWorkspaces],
  );

  const onRenameWorkspace = useCallback(
    (id: string, name: string) => {
      void call('_gen/workspaces/rename', { workspaceId: id, name }).then(() => refreshWorkspaces());
    },
    [call, refreshWorkspaces],
  );

  const onRemove = useCallback(
    (id: string) => {
      void call('_gen/workspaces/remove', { workspaceId: id }).then(() => refreshWorkspaces());
    },
    [call, refreshWorkspaces],
  );

  // Editable workspace default folder: the daemon records `cwd` as the
  // workspace's default and both feeds that carry the path are refetched so
  // the change lands without a remount.
  const setWorkspaceDefault = useCallback(
    async (targetWorkspaceId: string, cwd: string): Promise<void> => {
      await call('_gen/workspaces/set-default', { instanceId, workspaceId: targetWorkspaceId, cwd });
      refreshWorkspaces();
      await refreshTree();
    },
    [call, instanceId, refreshWorkspaces, refreshTree],
  );

  return {
    connected,
    sessionId,
    navigator: {
      machines: tree,
      onSelectSession: openSession,
      selectedSessionId: sessionId || undefined,
      search: { onOpen: () => setPaletteOpen(true) },
      footer: { onNewSession: (targetWorkspaceId?: string) => void newSession(targetWorkspaceId) },
      interrupted: {
        sessions: interrupted.map((item) => ({
          sessionId: item.sessionId,
          workspaceId: workspaceId ?? '',
          title: item.title,
          state: item.state,
        })),
        onResume,
        onDismiss,
      },
    },
    newSession,
    openSession,
    listWorkspaceDirs,
    setWorkspaceDefault,
    busy,
    workspaces,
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
        send(`/${id}`);
      },
    },
    instance: {
      instanceId,
      name: opts.instanceName ?? instanceId.split('/').pop() ?? instanceId,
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
          kind: permission.kind,
          detail: permission.detail,
          options: permission.options.map((o) => ({ id: o.optionId, kind: o.kind, label: o.name })),
          onSelect: (optionId: string) => decideByOption(optionId),
        }
      : undefined,
    extended: {
      // The Mentions panel renders references used by the conversation;
      // _gen/mentions/list returns completion candidates — never the panel.
      mentions: undefined as { mentions: Mention[] } | undefined,
      attachments: { items: attachments },
      queue: { prompts: queue },
      goals: { goals },
      context: context.maxTokens > 0 ? context : undefined,
      rewind: { snapshots: rewind },
      agents: { agents },
      artifacts: { artifacts },
      files: { entries: fileNodes },
      session: (() => {
        if (!sessionId) return undefined;
        const instances = tree.flatMap((m) => m.instances);
        const entry = instances.flatMap((i) => i.sessions).find((s) => s.sessionId === sessionId);
        if (!entry) return undefined;
        // An untitled session labels as "<workspace> · <id last8>" — never
        // bare hex. The name comes from the registered workspaces first, the
        // tree's own workspace nodes second.
        const ws =
          workspaces.find((w) => w.workspaceId === entry.workspaceId) ??
          instances.flatMap((i) => i.workspaces).find((w) => w.workspaceId === entry.workspaceId);
        const wsName = ws?.name || ws?.path.split('/').filter(Boolean).pop() || '';
        return {
          sessionId,
          title: entry.title || (wsName ? `${wsName} · ${sessionId.slice(-8)}` : sessionId.slice(-8)),
          state: entry.state,
          model: entry.model,
        };
      })(),
      interrupted: { sessions: interrupted.map((item) => ({ ...item, workspaceId: resolvedWorkspaceId ?? '' })), onResume, onDismiss },
      notices: { notices },
      manage: (() => {
        const selected = workspaces.find((w) => w.workspaceId === resolvedWorkspaceId) ?? workspaces.find((w) => w.role === 'primary') ?? workspaces[0];
        if (!selected) return undefined;
        return {
          workspaceId: selected.workspaceId,
          name: selected.name,
          path: selected.path,
          trusted: selected.trusted,
          role: selected.role,
          onTrust,
          onRemove,
          onSetRole: onRole,
          onRename: (id: string) => {
            const name = window.prompt('Rename workspace', selected.name);
            if (name && name !== selected.name) onRenameWorkspace(id, name);
          },
        };
      })(),
      splitView: undefined as { viewport: 'desktop' | 'phone'; panes: string[] } | undefined,
    },
    setPaletteOpen,
  };
}

export type WorkspaceState = ReturnType<typeof useWorkspaceState>;
