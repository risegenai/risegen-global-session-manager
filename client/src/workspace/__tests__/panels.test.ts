// Counters: 2 workspaces holding 1 + 2 sessions flatten to 3 sibling sessions,
// each carrying its own workspaceId; a machine carries its hostname and a
// session its model; an unknown health degrades to offline (control: a known
// health is preserved); a credential payload carries exactly 3 keys and never
// the device secret.
import { describe, it, expect } from 'vitest';
import { mapTree, mapMachines, mapChanges, mapDiff, mapHealth } from '../panels.js';

const TREE = {
  machines: [
    {
      machine_id: 'm1',
      hostname: 'host',
      health: 'healthy',
      instances: [
        {
          instance_id: 'i1',
          name: 'gen',
          health: 'listening',
          workspaces: [
            {
              workspace_id: 'w1',
              name: 'one',
              path: '/one',
              trusted: true,
              role: 'primary',
              sessions: [{ session_id: 's1', title: 'first', activity: 'busy', model: 'sonnet' }],
            },
            {
              workspace_id: 'w2',
              name: 'two',
              path: '/two',
              trusted: false,
              sessions: [
                { session_id: 's2', title: 'second', activity: 'idle' },
                { session_id: 's3', title: 'third' },
              ],
            },
          ],
        },
      ],
    },
  ],
};

describe('panels', () => {
  it('flattens nested sessions to siblings (counter: 2 workspaces, 3 sessions)', () => {
    const machines = mapTree(TREE);
    expect(machines.length).toBe(1);
    const inst = machines[0].instances[0];
    expect(inst.workspaces.length).toBe(2);
    expect(inst.sessions.length).toBe(3);
    expect(inst.sessions.map((s) => s.workspaceId)).toEqual(['w1', 'w2', 'w2']);
    expect(inst.sessions[0].state).toBe('busy');
    expect(inst.sessions[2].state).toBe('idle');
    expect(inst.workspaces[1].trusted).toBe(false);
    expect(inst.workspaces[1].role).toBe('primary');
  });

  it('carries the machine hostname and the session model (counter: hostname host, model sonnet)', () => {
    const machines = mapTree(TREE);
    expect(machines[0].hostname).toBe('host');
    expect(machines[0].instances[0].sessions[0].model).toBe('sonnet');
    expect(machines[0].instances[0].sessions[1].model).toBeUndefined();
  });

  it('an unknown instance health degrades to offline (control: listening preserved)', () => {
    expect(mapTree(TREE)[0].instances[0].health).toBe('listening');
    const bogus = { machines: [{ instances: [{ instance_id: 'i', health: 'weird' }] }] };
    expect(mapTree(bogus)[0].instances[0].health).toBe('offline');
  });

  it('an absent or malformed tree yields nothing (counter: 0 machines)', () => {
    expect(mapTree(undefined).length).toBe(0);
    expect(mapTree({ machines: 'nope' }).length).toBe(0);
  });

  it('maps the credential to exactly 3 keys and never the secret (counter: 3 keys, 0 secret)', () => {
    const machines = mapMachines({
      machines: [
        {
          machine_id: 'm1',
          hostname: 'host',
          os: 'linux',
          health: 'healthy',
          device_credential: { id: 'c1', status: 'active', expires_at: '2026-12-01', secret: 'rg_dev_LEAK' },
        },
      ],
    });
    expect(machines.length).toBe(1);
    expect(Object.keys(machines[0].device_credential).sort()).toEqual(['expires_at', 'id', 'status']);
    expect(JSON.stringify(machines)).not.toContain('rg_dev_LEAK');
    expect(machines[0].device_credential.status).toBe('active');
  });

  it('an unknown credential status becomes expired (counter: 1 expired)', () => {
    const machines = mapMachines({ machines: [{ device_credential: { status: 'weird' } }] });
    expect(machines[0].device_credential.status).toBe('expired');
  });

  it('maps changed files with counts (counter: 2 files, 5 additions)', () => {
    const files = mapChanges({
      files: [
        { path: 'a.ts', status: 'added', additions: 3, deletions: 0 },
        { path: 'b.ts', status: 'bogus', additions: 2, deletions: 1 },
      ],
    });
    expect(files.length).toBe(2);
    expect(files.reduce((n, f) => n + f.additions, 0)).toBe(5);
    expect(files[1].status).toBe('modified');
  });

  it('maps a diff and defaults the language (counter: 1 text fallback)', () => {
    expect(mapDiff({ diff: '@@', language: 'ts' })).toEqual({ diff: '@@', language: 'ts' });
    expect(mapDiff({ diff: '@@' }).language).toBe('text');
  });

  it('maps health and capacity (counter: 3 capacity slots, healthy preserved)', () => {
    const h = mapHealth({ health: 'healthy', capacity: { sessions: 1, total_sessions: 4, queued_prompts: 2 } });
    expect(h.health).toBe('healthy');
    expect(h.capacity).toEqual({ sessions: 1, total_sessions: 4, queued_prompts: 2 });
    expect(mapHealth({ health: 'weird' }).health).toBe('offline');
    expect(mapHealth(undefined).capacity.sessions).toBe(0);
  });
});
