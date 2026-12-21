/**
 * ACP `session/request_permission` is an inbound JSON-RPC REQUEST: the channel
 * must reply to its id with `{outcome:{outcome:"selected",optionId}}` or
 * `{outcome:{outcome:"cancelled"}}`. FR-039 / SC-010: a cancel resolves the
 * pending permission as cancelled and never as allowed, and a resolved decision
 * is terminal — a later allow must not resurrect it.
 */
import type { AcpMessage } from "../GsmMuxTransport.js";

export type DecisionState = "pending" | "allowed" | "denied" | "cancelled";
export type DecisionAction = "allow" | "deny" | "cancel";

/** One option the agent offered on the wire (`optionId`/`name`/`kind`). */
export interface PermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

export interface PendingPermission {
  requestId: unknown;
  permissionId: string;
  title?: string;
  allowOptionId?: string;
  denyOptionId?: string;
  /** The agent's full option set, in the agent's order — never reduced. */
  options: PermissionOption[];
  /** Set when resolution is option-driven (the selected optionId). */
  selectedOptionId?: string;
  state: DecisionState;
}

export function permissionFrom(message: AcpMessage): PendingPermission | undefined {
  if (message.method !== "session/request_permission") return undefined;
  if (!("id" in message)) return undefined;
  const params = (message.params ?? {}) as Record<string, unknown>;
  const options = Array.isArray(params.options) ? params.options : [];
  let allowOptionId: string | undefined;
  let denyOptionId: string | undefined;
  const parsed: PermissionOption[] = [];
  for (const o of options) {
    const opt = (o ?? {}) as Record<string, unknown>;
    const kind = typeof opt.kind === "string" ? opt.kind : "";
    const id = typeof opt.optionId === "string" ? opt.optionId : undefined;
    if (!id) continue;
    const name = typeof opt.name === "string" && opt.name.length > 0 ? opt.name : id;
    parsed.push({ optionId: id, name, kind });
    if (kind.startsWith("allow") && !allowOptionId) allowOptionId = id;
    if (kind.startsWith("reject") && !denyOptionId) denyOptionId = id;
  }
  const toolCall = (params.toolCall ?? {}) as Record<string, unknown>;
  const title = typeof toolCall.title === "string" ? toolCall.title : undefined;
  return {
    requestId: message.id,
    permissionId: String(message.id),
    title,
    allowOptionId,
    denyOptionId,
    options: parsed,
    state: "pending",
  };
}

/** A resolved decision is terminal; only a pending one transitions. */
export function resolveDecision(
  current: PendingPermission | undefined,
  action: DecisionAction,
): PendingPermission | undefined {
  if (!current || current.state !== "pending") return current;
  const state: DecisionState =
    action === "allow" ? "allowed" : action === "deny" ? "denied" : "cancelled";
  return { ...current, state };
}

/**
 * Option-driven resolution (layout.md §8 — the agent's options in the agent's
 * order): selecting an option resolves allowed for `allow_*` kinds, denied
 * otherwise, and the wire reply selects exactly that optionId. Terminal the
 * same way — only a pending decision transitions.
 */
export function resolveDecisionByOption(
  current: PendingPermission | undefined,
  optionId: string,
): PendingPermission | undefined {
  if (!current || current.state !== "pending") return current;
  const option = current.options.find((o) => o.optionId === optionId);
  if (!option) return current;
  const state: DecisionState = option.kind.startsWith("allow") ? "allowed" : "denied";
  return { ...current, state, selectedOptionId: optionId };
}

/** The wire reply for a resolved decision, or undefined while still pending. */
export function decisionReply(p: PendingPermission | undefined): AcpMessage | undefined {
  if (!p || p.state === "pending") return undefined;
  const optionId =
    p.selectedOptionId ?? (p.state === "allowed" ? p.allowOptionId : p.denyOptionId);
  const outcome =
    p.state === "cancelled" || !optionId
      ? { outcome: "cancelled" }
      : { outcome: "selected", optionId };
  return { jsonrpc: "2.0", id: p.requestId, result: { outcome } };
}
