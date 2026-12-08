/**
 * Wave-2 conversation feeds: pure mappers from `_gen/*` daemon payloads to the
 * surfaces-core conversation panel prop shapes (structural, no surfaces
 * import). Every mapper is nil-safe: unknown or absent input yields the
 * panel's empty shape, never a throw.
 */

export interface Goal {
  goalId: string;
  text: string;
  status: 'active' | 'complete' | 'blocked';
}

export interface ContextUsage {
  usedTokens: number;
  maxTokens: number;
}

export interface Snapshot {
  snapshotId: string;
  seq: number;
  label: string;
}

export interface Attachment {
  attachmentId: string;
  name: string;
  kind: 'file' | 'image';
  sizeBytes: number;
}

export interface Mention {
  kind: 'file' | 'agent' | 'session';
  id: string;
  label: string;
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

export function mapGoals(payload: unknown): Goal[] {
  const raw = (payload as { goals?: unknown } | undefined)?.goals;
  return asArray(raw).map((g) => {
    const item = (g ?? {}) as Record<string, unknown>;
    const status = item.status;
    return {
      goalId: asString(item.goal_id),
      text: asString(item.text),
      status: status === 'active' || status === 'complete' ? status : 'blocked',
    };
  });
}

export function mapContext(payload: unknown): ContextUsage {
  const item = (payload ?? {}) as Record<string, unknown>;
  return { usedTokens: asNumber(item.used), maxTokens: asNumber(item.max) };
}

export function mapQueue(payload: unknown): string[] {
  const raw = (payload as { prompts?: unknown } | undefined)?.prompts;
  return asArray(raw).filter((p): p is string => typeof p === 'string');
}

export function mapRewind(payload: unknown): Snapshot[] {
  const raw = (payload as { snapshots?: unknown } | undefined)?.snapshots;
  return asArray(raw).map((s) => {
    const item = (s ?? {}) as Record<string, unknown>;
    return { snapshotId: asString(item.snapshot_id), seq: asNumber(item.seq), label: asString(item.label) };
  });
}

export function mapAttachments(payload: unknown): Attachment[] {
  const raw = (payload as { attachments?: unknown } | undefined)?.attachments;
  return asArray(raw).map((a) => {
    const item = (a ?? {}) as Record<string, unknown>;
    const kind = item.kind;
    return {
      attachmentId: asString(item.attachment_id),
      name: asString(item.name),
      kind: kind === 'image' ? 'image' : 'file',
      sizeBytes: asNumber(item.size_bytes),
    };
  });
}

export function mapMentions(payload: unknown): Mention[] {
  const raw = (payload as { mentions?: unknown } | undefined)?.mentions;
  return asArray(raw).map((m) => {
    const item = (m ?? {}) as Record<string, unknown>;
    const kind = item.kind;
    return {
      kind: kind === 'agent' || kind === 'session' ? kind : 'file',
      id: asString(item.id),
      label: asString(item.label),
    };
  });
}
