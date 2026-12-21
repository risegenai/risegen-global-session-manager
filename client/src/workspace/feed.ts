/**
 * Pure ACP `session/update` -> presentation-state mapping, shared by every
 * channel. Lives in the transport-bearing client (architecture §9): the
 * presentation package must never import a parser, and the channels must not
 * each re-implement the mapping.
 *
 * The shapes below are structurally identical to the surfaces-core panel props
 * but declared locally, so the client keeps no dependency on the presentation.
 */
import type { AcpMessage } from "../GsmMuxTransport.js";

export type BlockKind =
  | "agent_message"
  | "agent_thought"
  | "user_message"
  | "tool_call"
  | "tool_result"
  | "plan"
  | "available_commands"
  | "current_mode"
  | "config_option";

export interface TranscriptBlock {
  id: string;
  kind: BlockKind;
  text?: string;
  data?: unknown;
  /** Epoch milliseconds the entry belongs to — the arrival stamp, since the
      wire carries no timestamp (layout.md §4.1 meta time). Set once when the
      block opens; a merge (tool_call_update, streaming chunks) never moves it. */
  at?: number;
}

export interface PlanItem {
  id: string;
  text: string;
  status: "pending" | "in_progress" | "completed";
}

export interface PaletteCommand {
  id: string;
  name: string;
  description?: string;
  category?: string;
}

const CHUNK_KINDS: Record<string, BlockKind> = {
  user_message_chunk: "user_message",
  agent_message_chunk: "agent_message",
  agent_thought_chunk: "agent_thought",
};

const EVENT_KINDS: Record<string, BlockKind> = {
  tool_call: "tool_call",
  tool_call_update: "tool_result",
  plan: "plan",
  available_commands_update: "available_commands",
  current_mode_update: "current_mode",
  config_option_update: "config_option",
};

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (content && typeof content === "object" && "text" in content) {
    const t = (content as { text?: unknown }).text;
    if (typeof t === "string") return t;
  }
  return "";
}

/** The `update` object of a `session/update`, or undefined for anything else. */
export function updateOf(message: AcpMessage): Record<string, unknown> | undefined {
  if (message.method !== "session/update") return undefined;
  const params = message.params as { update?: Record<string, unknown> } | undefined;
  return params?.update;
}

export function appendUpdate(blocks: TranscriptBlock[], message: AcpMessage): TranscriptBlock[] {
  const update = updateOf(message);
  if (!update) return blocks;
  const tag = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";

  const chunkKind = CHUNK_KINDS[tag];
  if (chunkKind) {
    const text = textOf(update.content);
    const last = blocks[blocks.length - 1];
    if (last && last.kind === chunkKind) {
      return [...blocks.slice(0, -1), { ...last, text: (last.text ?? "") + text }];
    }
    return [...blocks, { id: `b_${blocks.length}`, kind: chunkKind, text, at: Date.now() }];
  }

  const eventKind = EVENT_KINDS[tag];
  if (!eventKind) return blocks;

  // A tool_call_update carries the SAME toolCallId as the tool_call that
  // opened it: merge it into that block in place (update wins on shared
  // keys like status/content/title/locations) instead of appending a
  // separate tool_result entry.
  if (tag === "tool_call_update") {
    const toolCallId = update.toolCallId;
    const idx = blocks.findIndex((b) => {
      if (b.kind !== "tool_call") return false;
      const d = b.data as Record<string, unknown> | undefined;
      return d != null && toolCallId !== undefined && d.toolCallId === toolCallId;
    });
    if (idx !== -1) {
      const block = blocks[idx];
      const merged = { ...(block.data as Record<string, unknown>), ...update };
      return [...blocks.slice(0, idx), { ...block, data: merged }, ...blocks.slice(idx + 1)];
    }
  }

  return [...blocks, { id: `b_${blocks.length}`, kind: eventKind, data: update, at: Date.now() }];
}

const PLAN_STATUS: Record<string, PlanItem["status"]> = {
  pending: "pending",
  in_progress: "in_progress",
  completed: "completed",
};

/** A plan update replaces the whole to-do list; anything else leaves it alone. */
export function planFrom(items: PlanItem[], message: AcpMessage): PlanItem[] {
  const update = updateOf(message);
  if (!update || update.sessionUpdate !== "plan") return items;
  const entries = Array.isArray(update.entries) ? update.entries : [];
  return entries.map((e, i) => {
    const entry = (e ?? {}) as Record<string, unknown>;
    const status = typeof entry.status === "string" ? PLAN_STATUS[entry.status] : undefined;
    return {
      id: `p_${i}`,
      text: textOf(entry.content ?? entry.text),
      status: status ?? "pending",
    };
  });
}

/** `available_commands_update` replaces the palette; anything else leaves it. */
export function commandsFrom(commands: PaletteCommand[], message: AcpMessage): PaletteCommand[] {
  const update = updateOf(message);
  if (!update || update.sessionUpdate !== "available_commands_update") return commands;
  const available = Array.isArray(update.availableCommands) ? update.availableCommands : [];
  return available.map((c, i) => {
    const cmd = (c ?? {}) as Record<string, unknown>;
    const name = typeof cmd.name === "string" ? cmd.name : `command_${i}`;
    const description = typeof cmd.description === "string" ? cmd.description : undefined;
    return { id: name, name, description };
  });
}
