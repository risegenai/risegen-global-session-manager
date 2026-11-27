// Counters: 2 concurrent requests settle to their OWN results (0 crossed);
// an unmatched id leaves 1 in flight; a notification with a matching id but no
// result settles 0; dispose rejects the 1 outstanding call and removes the
// handler so a later reply settles 0.
import { describe, it, expect } from 'vitest';
import type { AcpMessage } from '../../GsmMuxTransport.js';
import { Rpc, type RpcTransport } from '../rpc.js';

class Fake implements RpcTransport {
  sent: AcpMessage[] = [];
  handlers: Array<(m: AcpMessage) => void> = [];
  send(m: AcpMessage): void {
    this.sent.push(m);
  }
  onMessage(h: (m: AcpMessage) => void): () => void {
    this.handlers.push(h);
    return () => {
      const i = this.handlers.indexOf(h);
      if (i >= 0) this.handlers.splice(i, 1);
    };
  }
  reply(m: AcpMessage): void {
    for (const h of [...this.handlers]) h(m);
  }
}

describe('Rpc', () => {
  it('correlates 2 concurrent calls to their own results (counter: 0 crossed)', async () => {
    const t = new Fake();
    const rpc = new Rpc(t, 0);
    const a = rpc.request('_gen/tree', { accountId: 'a' });
    const b = rpc.request('_gen/machines/list', { accountId: 'a' });
    expect(rpc.inFlight).toBe(2);
    const [idA, idB] = t.sent.map((m) => m.id as number);
    expect(idA).not.toBe(idB);
    t.reply({ jsonrpc: '2.0', id: idB, result: { machines: ['second'] } });
    t.reply({ jsonrpc: '2.0', id: idA, result: { machines: ['first'] } });
    expect(await a).toEqual({ machines: ['first'] });
    expect(await b).toEqual({ machines: ['second'] });
    expect(rpc.inFlight).toBe(0);
  });

  it('an unmatched id settles nothing (counter: 1 still in flight)', async () => {
    const t = new Fake();
    const rpc = new Rpc(t, 0);
    let settled = false;
    void rpc.request('_gen/tree').then(() => { settled = true; });
    t.reply({ jsonrpc: '2.0', id: 999, result: {} });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(rpc.inFlight).toBe(1);
  });

  it('a notification carrying the id but no result does not settle (counter: 1 in flight)', async () => {
    const t = new Fake();
    const rpc = new Rpc(t, 0);
    let settled = false;
    void rpc.request('_gen/tree').then(() => { settled = true; });
    const id = t.sent[0].id as number;
    t.reply({ jsonrpc: '2.0', id, method: 'session/update', params: {} });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(rpc.inFlight).toBe(1);
  });

  it('an error reply rejects with the server message (counter: 1 rejection)', async () => {
    const t = new Fake();
    const rpc = new Rpc(t, 0);
    const p = rpc.request('_gen/tree');
    t.reply({ jsonrpc: '2.0', id: t.sent[0].id, error: { code: -32000, message: 'denied' } });
    await expect(p).rejects.toThrow('denied');
    expect(rpc.inFlight).toBe(0);
  });

  it('dispose rejects the outstanding call and detaches (counter: 1 rejection, 0 handlers)', async () => {
    const t = new Fake();
    const rpc = new Rpc(t, 0);
    const p = rpc.request('_gen/tree');
    rpc.dispose();
    await expect(p).rejects.toThrow('rpc disposed');
    expect(t.handlers.length).toBe(0);
    expect(rpc.inFlight).toBe(0);
  });

  it('a send failure rejects instead of hanging (counter: 1 rejection, 0 in flight)', async () => {
    const t = new Fake();
    t.send = () => { throw new Error('not connected'); };
    const rpc = new Rpc(t, 0);
    await expect(rpc.request('_gen/tree')).rejects.toThrow('not connected');
    expect(rpc.inFlight).toBe(0);
  });

  it('a silent peer times out (counter: 1 rejection)', async () => {
    const rpc = new Rpc(new Fake(), 5);
    await expect(rpc.request('_gen/tree')).rejects.toThrow('no reply within 5ms');
    expect(rpc.inFlight).toBe(0);
  });
});
