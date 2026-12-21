// Counters: 0 pending permissions for a non-request (control: 1 for a real
// request); 1 allow + 1 deny optionId extracted; a resolved decision is
// terminal — allow after cancel still yields 1 cancelled and 0 selected
// outcomes; a cancel always emits outcome "cancelled", never "selected".
import { describe, it, expect } from 'vitest';
import type { AcpMessage } from '../../GsmMuxTransport.js';
import { permissionFrom, resolveDecision, resolveDecisionByOption, decisionReply } from '../permission.js';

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

describe('resolveDecisionByOption (layout.md §8)', () => {
  it('carries the full option set unreduced from the wire (counter: 2 options, order kept)', () => {
    const p = permissionFrom(REQUEST);
    expect(p?.options).toEqual([
      { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
      { optionId: 'no', name: 'Deny', kind: 'reject_once' },
    ]);
  });

  it('selecting an allow kind resolves allowed and selects exactly that optionId', () => {
    const reply = decisionReply(resolveDecisionByOption(permissionFrom(REQUEST), 'yes'));
    expect(reply?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'yes' } });
  });

  it('selecting a reject kind resolves denied and still selects the optionId', () => {
    const resolved = resolveDecisionByOption(permissionFrom(REQUEST), 'no');
    expect(resolved?.state).toBe('denied');
    const reply = decisionReply(resolved);
    expect(reply?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'no' } });
  });

  it('an unknown optionId never resolves (counter: still pending, no reply)', () => {
    const resolved = resolveDecisionByOption(permissionFrom(REQUEST), 'not-an-option');
    expect(resolved?.state).toBe('pending');
    expect(decisionReply(resolved)).toBeUndefined();
  });

  it('terminal: a second selection after resolution does not transition', () => {
    const once = resolveDecisionByOption(permissionFrom(REQUEST), 'yes');
    const twice = resolveDecisionByOption(once, 'no');
    expect(twice?.state).toBe('allowed');
    expect(twice?.selectedOptionId).toBe('yes');
  });

  it('allow_always and reject_always kinds map by prefix (allowed/denied)', () => {
    const multi: AcpMessage = {
      jsonrpc: '2.0',
      id: 9,
      method: 'session/request_permission',
      params: {
        toolCall: { title: 'Shell' },
        options: [
          { optionId: 'a1', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'a2', name: 'Always allow', kind: 'allow_always' },
          { optionId: 'r1', name: 'Reject', kind: 'reject_once' },
          { optionId: 'r2', name: 'Always reject', kind: 'reject_always' },
        ],
      },
    };
    expect(resolveDecisionByOption(permissionFrom(multi), 'a2')?.state).toBe('allowed');
    expect(resolveDecisionByOption(permissionFrom(multi), 'r2')?.state).toBe('denied');
  });

  it('extracts the tool kind for the card head badge', () => {
    const msg: AcpMessage = {
      jsonrpc: '2.0',
      id: 21,
      method: 'session/request_permission',
      params: {
        toolCall: { title: 'Edit client.go', kind: 'edit' },
        options: [{ optionId: 'y', name: 'Allow once', kind: 'allow_once' }],
      },
    };
    expect(permissionFrom(msg)?.kind).toBe('edit');
  });

  it('renders edit rawInput as unified-style detail lines, never JSON', () => {
    const msg: AcpMessage = {
      jsonrpc: '2.0',
      id: 22,
      method: 'session/request_permission',
      params: {
        toolCall: {
          title: 'Edit client.go',
          kind: 'edit',
          rawInput: { old_string: 'conn, _, err := websocket.Dial(ctx, u, nil)', new_string: 'opts := &websocket.DialOptions{}\nconn, _, err := websocket.Dial(ctx, u, opts)' },
        },
        options: [{ optionId: 'y', name: 'Allow once', kind: 'allow_once' }],
      },
    };
    const detail = permissionFrom(msg)?.detail ?? '';
    expect(detail).toContain('-conn, _, err := websocket.Dial(ctx, u, nil)');
    expect(detail).toContain('+opts := &websocket.DialOptions{}');
    expect(detail).not.toMatch(/^\{/); // never a JSON dump
  });

  it('execute rawInput surfaces the command as the detail', () => {
    const msg: AcpMessage = {
      jsonrpc: '2.0',
      id: 23,
      method: 'session/request_permission',
      params: {
        toolCall: { title: 'Shell', kind: 'execute', rawInput: { command: 'go test ./internal/relay/' } },
        options: [{ optionId: 'y', name: 'Allow once', kind: 'allow_once' }],
      },
    };
    expect(permissionFrom(msg)?.detail).toBe('go test ./internal/relay/');
  });

  it('no rawInput means no detail (never a JSON dump)', () => {
    expect(permissionFrom(REQUEST)?.detail).toBeUndefined();
  });
});
