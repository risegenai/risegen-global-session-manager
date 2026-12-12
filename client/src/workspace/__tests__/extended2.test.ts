// Counters: agents:2 (two daemon agents flatten to 2 panel-shaped agents;
// undefined → 0); files:1 (one daemon file maps to 1 panel FileNode);
// interrupted-fields (daemon session_id/title/reason/seq rename to the
// panel's sessionId/title/state/seq); notices:0 (nil → empty shape);
// workspaces-defaultCwd:1 (daemon default_cwd carries through as defaultCwd);
// nil-safe:5 (mapAgents/mapArtifacts/mapFiles/mapInterrupted/mapNotices on
// undefined never throw).
import { describe, it, expect } from 'vitest';
import { mapAgents, mapArtifacts, mapFiles, mapInterrupted, mapNotices, mapWorkspaces } from '../extended2.js';

describe('TestExtended2Mappers', () => {
  it('maps two daemon agents to panel-shaped agents (counter: agents:2)', () => {
    const agents = mapAgents({
      agents: [
        { agent_id: 'a1', name: 'scout', state: 'running', role: 'explore' },
        { agent_id: 'a2', name: 'builder', state: 'weird', role: 'build' },
      ],
    });
    expect(agents.length).toBe(2);
    expect(agents[0]).toEqual({ agentId: 'a1', name: 'scout', state: 'running', role: 'explore' });
    expect(agents[1].state).toBe('idle');
    expect(mapAgents(undefined).length).toBe(0);
  });

  it('maps one daemon file to the panel FileNode shape (counter: files:1)', () => {
    const entries = mapFiles({ files: [{ path: 'src/a.ts', name: 'a.ts', kind: 'file', size_bytes: 12 }] });
    expect(entries.length).toBe(1);
    expect(entries[0]).toEqual({ path: 'src/a.ts', name: 'a.ts', kind: 'file', sizeBytes: 12 });
  });

  it('renames daemon interrupted fields to the panel fields (counter: interrupted-fields)', () => {
    const sessions = mapInterrupted({
      interrupted: [{ session_id: 's9', title: 'stuck build', reason: 'timeout', seq: 7 }],
    });
    expect(sessions.length).toBe(1);
    expect(sessions[0]).toEqual({ sessionId: 's9', title: 'stuck build', state: 'interrupted', seq: 7 });
  });

  it('nil input yields the empty notices shape (counter: notices:0)', () => {
    expect(mapNotices(undefined)).toEqual([]);
    expect(mapNotices({ notices: [] })).toEqual([]);
  });

  it('carries the persisted default_cwd binding (counter: defaultCwd /repo/sub)', () => {
    const workspaces = mapWorkspaces({
      workspaces: [
        { workspace_id: 'w1', name: 'repo', path: '/repo', default_cwd: '/repo/sub', trusted: true, role: 'primary' },
        { workspace_id: 'w2', name: 'other', path: '/other', trusted: false, role: 'secondary' },
      ],
    });
    expect(workspaces.length).toBe(2);
    expect(workspaces[0]).toEqual({ workspaceId: 'w1', name: 'repo', path: '/repo', trusted: true, role: 'primary', defaultCwd: '/repo/sub' });
    expect(workspaces[1].defaultCwd).toBeUndefined();
    expect(mapWorkspaces(undefined).length).toBe(0);
  });

  it('nil-safe: undefined input never throws (counter: nil-safe:5)', () => {
    expect(() => mapAgents(undefined)).not.toThrow();
    expect(() => mapArtifacts(undefined)).not.toThrow();
    expect(() => mapFiles(undefined)).not.toThrow();
    expect(() => mapInterrupted(undefined)).not.toThrow();
    expect(() => mapNotices(undefined)).not.toThrow();
  });
});
