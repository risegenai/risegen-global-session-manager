/**
 * Wave-2 inspector/navigator/manage feeds: pure mappers from `_gen/*` daemon
 * payloads to the surfaces-core panel prop shapes (structural, no surfaces
 * import). Every mapper is nil-safe: unknown or absent input yields the
 * panel's empty shape, never a throw.
 */

export interface Agent {
  agentId: string;
  name: string;
  state: 'idle' | 'running' | 'done';
  role: string;
}

export interface Artifact {
  artifactId: string;
  name: string;
  kind: 'file' | 'image' | 'log';
  path: string;
}

export interface FileNode {
  path: string;
  name: string;
  kind: 'file' | 'dir';
  sizeBytes?: number;
}

export interface InterruptedSession {
  sessionId: string;
  title: string;
  state: 'interrupted';
  seq: number;
}

export interface Notice {
  kind: 'briefing' | 'residue' | 'pre_commit';
  message: string;
}

export interface WorkspaceView {
  workspaceId: string;
  name: string;
  path: string;
  trusted: boolean;
  role: 'primary' | 'secondary';
  defaultCwd?: string;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function mapAgents(payload: unknown): Agent[] {
  const raw = (payload as { agents?: unknown } | undefined)?.agents;
  return asArray(raw).map((a) => {
    const item = (a ?? {}) as Record<string, unknown>;
    const state = item.state;
    return {
      agentId: asString(item.agent_id),
      name: asString(item.name),
      state: state === 'running' || state === 'done' ? state : 'idle',
      role: asString(item.role),
    };
  });
}

export function mapArtifacts(payload: unknown): Artifact[] {
  const raw = (payload as { artifacts?: unknown } | undefined)?.artifacts;
  return asArray(raw).map((a) => {
    const item = (a ?? {}) as Record<string, unknown>;
    const kind = item.kind;
    return {
      artifactId: asString(item.artifact_id),
      name: asString(item.name),
      kind: kind === 'image' || kind === 'log' ? kind : 'file',
      path: asString(item.path),
    };
  });
}

export function mapFiles(payload: unknown): FileNode[] {
  const raw = (payload as { files?: unknown } | undefined)?.files;
  return asArray(raw).map((f) => {
    const item = (f ?? {}) as Record<string, unknown>;
    const kind = item.kind;
    const node: FileNode = {
      path: asString(item.path),
      name: asString(item.name),
      kind: kind === 'dir' ? 'dir' : 'file',
    };
    if (typeof item.size_bytes === 'number' && Number.isFinite(item.size_bytes)) {
      node.sizeBytes = item.size_bytes;
    }
    return node;
  });
}

export function mapInterrupted(payload: unknown): InterruptedSession[] {
  const raw = (payload as { interrupted?: unknown } | undefined)?.interrupted;
  return asArray(raw).map((s) => {
    const item = (s ?? {}) as Record<string, unknown>;
    return {
      sessionId: asString(item.session_id),
      title: asString(item.title),
      state: 'interrupted' as const,
      seq: asNumber(item.seq),
    };
  });
}

export function mapNotices(payload: unknown): Notice[] {
  const raw = (payload as { notices?: unknown } | undefined)?.notices;
  return asArray(raw).map((n) => {
    const item = (n ?? {}) as Record<string, unknown>;
    const kind = item.kind;
    return {
      kind: kind === 'residue' || kind === 'pre_commit' ? kind : 'briefing',
      message: asString(item.message),
    };
  });
}

export function mapWorkspaces(payload: unknown): WorkspaceView[] {
  const raw = (payload as { workspaces?: unknown } | undefined)?.workspaces;
  return asArray(raw).map((w) => {
    const item = (w ?? {}) as Record<string, unknown>;
    const view: WorkspaceView = {
      workspaceId: asString(item.workspace_id),
      name: asString(item.name),
      path: asString(item.path),
      trusted: item.trusted === true,
      role: item.role === 'secondary' ? 'secondary' : 'primary',
    };
    const defaultCwd = asString(item.default_cwd);
    if (defaultCwd !== '') view.defaultCwd = defaultCwd;
    return view;
  });
}
