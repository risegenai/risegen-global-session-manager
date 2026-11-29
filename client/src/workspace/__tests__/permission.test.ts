// Counters: 0 pending permissions for a non-request (control: 1 for a real
// request); 1 allow + 1 deny optionId extracted; a resolved decision is
// terminal — allow after cancel still yields 1 cancelled and 0 selected
// outcomes; a cancel always emits outcome "cancelled", never "selected".
import { describe, it, expect } from 'vitest';
import type { AcpMessage } from '../../GsmMuxTransport.js';
import { permissionFrom, resolveDecision, decisionReply } from '../permission.js';

const REQUEST: AcpMessage = {
  jsonrpc: '2.0',
  id: 7,
  method: 'session/request_permission',
  params: {
    toolCall: { title: 'Write file' },
    options: [
      { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
      { optionId: 'no', name: 'Deny', kind: 'reject_once' },
    ],
  },
};

describe('permission', () => {
  it('extracts one allow and one deny option (counter: 1 + 1, title carried)', () => {
    const p = permissionFrom(REQUEST);
    expect(p?.state).toBe('pending');
    expect(p?.allowOptionId).toBe('yes');
    expect(p?.denyOptionId).toBe('no');
    expect(p?.title).toBe('Write file');
    expect(p?.requestId).toBe(7);
  });

  it('ignores anything that is not an inbound request (counter: 0; control: 1)', () => {
    expect(permissionFrom({ jsonrpc: '2.0', method: 'session/update', params: {} })).toBeUndefined();
    const notification: AcpMessage = { jsonrpc: '2.0', method: 'session/request_permission', params: {} };
    expect(permissionFrom(notification)).toBeUndefined();
    expect(permissionFrom(REQUEST)).toBeDefined();
  });

  it('allow replies selected with the allow optionId (counter: 1 selected)', () => {
    const reply = decisionReply(resolveDecision(permissionFrom(REQUEST), 'allow'));
    expect(reply?.id).toBe(7);
    expect(reply?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'yes' } });
  });

  it('deny replies selected with the reject optionId (counter: 1 selected, optionId no)', () => {
    const reply = decisionReply(resolveDecision(permissionFrom(REQUEST), 'deny'));
    expect(reply?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'no' } });
  });

  it('cancel never selects an option (counter: 0 selected, 1 cancelled)', () => {
    const reply = decisionReply(resolveDecision(permissionFrom(REQUEST), 'cancel'));
    expect(JSON.stringify(reply)).not.toContain('selected');
    expect(reply?.result).toEqual({ outcome: { outcome: 'cancelled' } });
  });

  it('a resolved decision is terminal (counter: allow-after-cancel stays cancelled)', () => {
    const cancelled = resolveDecision(permissionFrom(REQUEST), 'cancel');
    const resurrected = resolveDecision(cancelled, 'allow');
    expect(resurrected?.state).toBe('cancelled');
    expect(decisionReply(resurrected)?.result).toEqual({ outcome: { outcome: 'cancelled' } });
  });

  it('a pending decision has no wire reply (counter: undefined)', () => {
    expect(decisionReply(permissionFrom(REQUEST))).toBeUndefined();
    expect(decisionReply(undefined)).toBeUndefined();
  });

  it('an allow with no matching option cancels rather than inventing one (counter: 1 cancelled)', () => {
    const noOptions: AcpMessage = { jsonrpc: '2.0', id: 9, method: 'session/request_permission', params: { options: [] } };
    const reply = decisionReply(resolveDecision(permissionFrom(noOptions), 'allow'));
    expect(reply?.result).toEqual({ outcome: { outcome: 'cancelled' } });
  });
});
