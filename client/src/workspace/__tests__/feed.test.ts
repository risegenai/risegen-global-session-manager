// Counters: 3 chunks -> 1 coalesced block of 3 chars; a non-update yields 0
// blocks (control: a real chunk yields 1); a plan update replaces 2 items with
// 1; an available-commands update replaces 1 command with 2.
import { describe, it, expect } from 'vitest';
import type { AcpMessage } from '../../GsmMuxTransport.js';
import { appendUpdate, planFrom, commandsFrom, type TranscriptBlock, type PlanItem, type PaletteCommand } from '../feed.js';

function update(sessionUpdate: string, extra: Record<string, unknown> = {}): AcpMessage {
  return { jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate, ...extra } } };
}
const chunk = (text: string, kind = 'agent_message_chunk') => update(kind, { content: { type: 'text', text } });

describe('feed', () => {
  it('coalesces 3 chunks into 1 block (counter: 1 block, text abc)', () => {
    let blocks: TranscriptBlock[] = [];
    for (const t of ['a', 'b', 'c']) blocks = appendUpdate(blocks, chunk(t));
    expect(blocks.length).toBe(1);
    expect(blocks[0].kind).toBe('agent_message');
    expect(blocks[0].text).toBe('abc');
  });

  it('a different kind starts a new block (counter: 2 blocks)', () => {
    let blocks = appendUpdate([], chunk('a'));
    blocks = appendUpdate(blocks, chunk('t', 'agent_thought_chunk'));
    expect(blocks.length).toBe(2);
    expect(blocks.map((b) => b.kind)).toEqual(['agent_message', 'agent_thought']);
  });

  it('ignores a non-update method (counter: 0 blocks; control: 1 for a real chunk)', () => {
    const other: AcpMessage = { jsonrpc: '2.0', method: 'session/prompt', params: {} };
    expect(appendUpdate([], other).length).toBe(0);
    expect(appendUpdate([], chunk('x')).length).toBe(1);
  });

  it('records a tool call as its own block (counter: 2 blocks, second kind tool_call)', () => {
    let blocks = appendUpdate([], chunk('a'));
    blocks = appendUpdate(blocks, update('tool_call', { toolCallId: 't1' }));
    expect(blocks.length).toBe(2);
    expect(blocks[1].kind).toBe('tool_call');
  });

  it('a tool_call_update MERGES into its tool_call block (counter: 1 block, status completed)', () => {
    let blocks = appendUpdate(
      [],
      update('tool_call', { toolCallId: 't1', status: 'in_progress', title: 'Read file' }),
    );
    blocks = appendUpdate(
      blocks,
      update('tool_call_update', {
        toolCallId: 't1',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'out' } }],
      }),
    );
    expect(blocks.length).toBe(1);
    expect(blocks[0].kind).toBe('tool_call');
    const data = blocks[0].data as Record<string, unknown>;
    expect(data.status).toBe('completed');
    expect(data.title).toBe('Read file');
    expect(data.toolCallId).toBe('t1');
  });

  it('a tool_call_update with no matching call appends tool_result (counter: 2 blocks)', () => {
    let blocks = appendUpdate([], update('tool_call', { toolCallId: 't1' }));
    blocks = appendUpdate(blocks, update('tool_call_update', { toolCallId: 't2', status: 'completed' }));
    expect(blocks.length).toBe(2);
    expect(blocks[1].kind).toBe('tool_result');
  });

  it('a plan update REPLACES the list (counter: 2 items -> 1)', () => {
    const before: PlanItem[] = [
      { id: 'p_0', text: 'old one', status: 'pending' },
      { id: 'p_1', text: 'old two', status: 'pending' },
    ];
    const after = planFrom(before, update('plan', { entries: [{ content: 'new', status: 'completed' }] }));
    expect(after.length).toBe(1);
    expect(after[0]).toEqual({ id: 'p_0', text: 'new', status: 'completed' });
  });

  it('a non-plan update leaves the plan untouched (counter: 2 items kept)', () => {
    const before: PlanItem[] = [
      { id: 'p_0', text: 'a', status: 'pending' },
      { id: 'p_1', text: 'b', status: 'pending' },
    ];
    expect(planFrom(before, chunk('x'))).toBe(before);
    expect(planFrom(before, chunk('x')).length).toBe(2);
  });

  it('an unknown plan status falls back to pending (counter: 1 pending)', () => {
    const after = planFrom([], update('plan', { entries: [{ text: 'a', status: 'bogus' }] }));
    expect(after.length).toBe(1);
    expect(after[0].status).toBe('pending');
  });

  it('available commands REPLACE the palette (counter: 1 command -> 2)', () => {
    const before: PaletteCommand[] = [{ id: 'old', name: 'old' }];
    const after = commandsFrom(
      before,
      update('available_commands_update', { availableCommands: [{ name: 'a' }, { name: 'b', description: 'B' }] }),
    );
    expect(after.length).toBe(2);
    expect(after.map((c) => c.name)).toEqual(['a', 'b']);
    expect(after[1].description).toBe('B');
    expect(commandsFrom(before, chunk('x'))).toBe(before);
  });
});


describe("arrival stamps (layout.md §4.1 meta time)", () => {
  it("stamps `at` when a chunk block opens and never moves it as text streams", () => {
    const before = Date.now();
    let blocks = appendUpdate([], update("user_message_chunk", { content: "refactor" }));
    const opened = blocks[0].at;
    expect(opened).toBeGreaterThanOrEqual(before);
    blocks = appendUpdate(blocks, update("user_message_chunk", { content: " the relay" }));
    expect(blocks).toHaveLength(1);
    expect(blocks[0].at).toBe(opened);
    expect(blocks[0].text).toBe("refactor the relay");
  });

  it("stamps event blocks and keeps the stamp when a tool_call_update merges", () => {
    let blocks = appendUpdate([], update("tool_call", { toolCallId: "t1", title: "Read" }));
    const opened = blocks[0].at;
    expect(typeof opened).toBe("number");
    blocks = appendUpdate(blocks, update("tool_call_update", { toolCallId: "t1", status: "completed" }));
    expect(blocks).toHaveLength(1);
    expect(blocks[0].at).toBe(opened);
  });
});
