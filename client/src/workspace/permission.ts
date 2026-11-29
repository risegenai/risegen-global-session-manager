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

export interface PendingPermission {
  requestId: unknown;
  permissionId: string;
  title?: string;
  allowOptionId?: string;
  denyOptionId?: string;
  state: DecisionState;
}

export function permissionFrom(message: AcpMessage): PendingPermission | undefined {
  if (message.method !== "session/request_permission") return undefined;
  if (!("id" in message)) return undefined;
  const params = (message.params ?? {}) as Record<string, unknown>;
  const options = Array.isArray(params.options) ? params.options : [];
  let allowOptionId: string | undefined;
  let denyOptionId: string | undefined;
  for (const o of options) {
    const opt = (o ?? {}) as Record<string, unknown>;
    const kind = typeof opt.kind === "string" ? opt.kind : "";
    const id = typeof opt.optionId === "string" ? opt.optionId : undefined;
    if (!id) continue;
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

/** The wire reply for a resolved decision, or undefined while still pending. */
export function decisionReply(p: PendingPermission | undefined): AcpMessage | undefined {
  if (!p || p.state === "pending") return undefined;
  const optionId = p.state === "allowed" ? p.allowOptionId : p.denyOptionId;
  const outcome =
    p.state === "cancelled" || !optionId
      ? { outcome: "cancelled" }
      : { outcome: "selected", optionId };
  return { jsonrpc: "2.0", id: p.requestId, result: { outcome } };
}
