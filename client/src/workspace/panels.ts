/**
 * Pure `_gen/*` result -> panel-prop mapping (contracts/gen-methods.md), shared
 * by every channel. Shapes are declared locally and are structurally identical
 * to the surfaces-core panel props, so the client keeps no presentation import.
 */

export interface TreeSession {
  sessionId: string;
  workspaceId: string;
  title: string;
  state: string;
  model?: string;
}
export interface TreeWorkspace {
  workspaceId: string;
  path: string;
  name: string;
  trusted: boolean;
  role: string;
}
export interface TreeInstance {
  name: string;
  instanceId: string;
  health: "offline" | "listening" | "healthy";
  workspaces: TreeWorkspace[];
  sessions: TreeSession[];
}
export interface TreeMachine {
  machineId: string;
  hostname?: string;
  instances: TreeInstance[];
}
export interface ChangeFile {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  additions: number;
  deletions: number;
}
export interface DiffView {
  diff: string;
  language: string;
}
export interface MachineView {
  machine_id: string;
  hostname: string;
  os: string;
  health: string;
  device_credential: { id: string; status: "active" | "renewing" | "revoked" | "expired"; expires_at: string };
}
export type InstanceHealth = "listening" | "healthy" | "degraded" | "offline";
export interface InstanceCapacity {
  sessions: number;
  total_sessions: number;
  queued_prompts: number;
}

type Row = Record<string, unknown>;
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.map((r) => (r ?? {}) as Row) : []);
const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const num = (v: unknown): number => (typeof v === "number" ? v : 0);

const TREE_HEALTH = new Set(["offline", "listening", "healthy"]);
const FILE_STATUS = new Set(["added", "modified", "deleted", "renamed"]);
const CRED_STATUS = new Set(["active", "renewing", "revoked", "expired"]);
const INSTANCE_HEALTH = new Set(["listening", "healthy", "degraded", "offline"]);

/**
 * `_gen/tree` nests sessions under each workspace; the Navigator takes them as
 * a sibling list carrying workspaceId, so the roll-up is flattened here once.
 */
export function mapTree(result: unknown): TreeMachine[] {
  return rows((result as Row)?.machines).map((m) => {
    const machine: TreeMachine = {
      machineId: str(m.machine_id),
      instances: rows(m.instances).map((i) => {
        const workspaces = rows(i.workspaces);
        const health = str(i.health, "offline");
        return {
          name: str(i.name),
          instanceId: str(i.instance_id),
          health: (TREE_HEALTH.has(health) ? health : "offline") as TreeInstance["health"],
          workspaces: workspaces.map((w) => ({
            workspaceId: str(w.workspace_id),
            path: str(w.path),
            name: str(w.name),
            trusted: w.trusted === true,
            role: str(w.role, "primary"),
          })),
          sessions: workspaces.flatMap((w) =>
            rows(w.sessions).map((s) => {
              const session: TreeSession = {
                sessionId: str(s.session_id),
                workspaceId: str(w.workspace_id),
                title: str(s.title),
                state: str(s.activity, "idle"),
              };
              if (typeof s.model === "string" && s.model !== "") session.model = s.model;
              return session;
            }),
          ),
        };
      }),
    };
    if (typeof m.hostname === "string" && m.hostname !== "") machine.hostname = m.hostname;
    return machine;
  });
}

export function mapMachines(result: unknown): MachineView[] {
  return rows((result as Row)?.machines).map((m) => {
    const cred = (m.device_credential ?? {}) as Row;
    const status = str(cred.status, "expired");
    return {
      machine_id: str(m.machine_id),
      hostname: str(m.hostname),
      os: str(m.os),
      health: str(m.health, "offline"),
      device_credential: {
        id: str(cred.id),
        status: (CRED_STATUS.has(status) ? status : "expired") as MachineView["device_credential"]["status"],
        expires_at: str(cred.expires_at),
      },
    };
  });
}

export function mapChanges(result: unknown): ChangeFile[] {
  return rows((result as Row)?.files).map((f) => {
    const status = str(f.status, "modified");
    return {
      path: str(f.path),
      status: (FILE_STATUS.has(status) ? status : "modified") as ChangeFile["status"],
      additions: num(f.additions),
      deletions: num(f.deletions),
    };
  });
}

export function mapDiff(result: unknown): DiffView {
  const r = (result ?? {}) as Row;
  return { diff: str(r.diff), language: str(r.language, "text") };
}

export function mapHealth(result: unknown): { health: InstanceHealth; capacity: InstanceCapacity } {
  const r = (result ?? {}) as Row;
  const health = str(r.health, "offline");
  const cap = (r.capacity ?? {}) as Row;
  return {
    health: (INSTANCE_HEALTH.has(health) ? health : "offline") as InstanceHealth,
    capacity: {
      sessions: num(cap.sessions),
      total_sessions: num(cap.total_sessions),
      queued_prompts: num(cap.queued_prompts),
    },
  };
}
