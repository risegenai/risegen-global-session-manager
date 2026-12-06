// Counters: goals:2 (two daemon goals flatten to 2 panel-shaped goals;
// undefined → 0); context-fields (used/max rename to usedTokens/maxTokens);
// snapshots:1 (one daemon snapshot maps to 1 panel snapshot);
// nil-safe:4 (queue/attachments/mentions/rewind on undefined each return
// the panel's empty shape and never throw).
import { describe, it, expect } from 'vitest';
import { mapGoals, mapContext, mapQueue, mapRewind, mapAttachments, mapMentions } from '../extended.js';

describe('TestExtendedMappers', () => {
  it('maps two daemon goals to panel-shaped goals (counter: goals:2)', () => {
    const goals = mapGoals({
      goals: [
        { goal_id: 'g1', text: 'ship it', status: 'active' },
        { goal_id: 'g2', text: 'later', status: 'weird' },
      ],
    });
    expect(goals.length).toBe(2);
    expect(goals[0]).toEqual({ goalId: 'g1', text: 'ship it', status: 'active' });
    expect(goals[1].status).toBe('blocked');
    expect(mapGoals(undefined).length).toBe(0);
  });

  it('renames context used/max to the panel fields (counter: context-fields)', () => {
    expect(mapContext({ used: 5, max: 100 })).toEqual({ usedTokens: 5, maxTokens: 100 });
    expect(mapContext(undefined)).toEqual({ usedTokens: 0, maxTokens: 0 });
  });

  it('maps one daemon snapshot to the panel snapshot shape (counter: snapshots:1)', () => {
    const snapshots = mapRewind({ snapshots: [{ snapshot_id: 's1', seq: 3, label: 'before edit' }] });
    expect(snapshots.length).toBe(1);
    expect(snapshots[0]).toEqual({ snapshotId: 's1', seq: 3, label: 'before edit' });
  });

  it('nil-safe: undefined input yields each panel empty shape (counter: nil-safe:4)', () => {
    expect(mapQueue(undefined)).toEqual([]);
    expect(mapAttachments(undefined)).toEqual([]);
    expect(mapMentions(undefined)).toEqual([]);
    expect(mapRewind(undefined)).toEqual([]);
  });
});
