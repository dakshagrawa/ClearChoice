import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const helper = '../e2e/capacity-correlation.ts';
const verify = async (...args) => (await import(helper)).isCorrelatedCapacityRefusal(...args);
const origin = 'https://checkout-a.test:1234', requestId = 'a'.repeat(32);
const worker = { requestId, candidateCount: 501, retainedCount: 2, matches: true };
const content = { requestId, origin, generation: 1, findings: 2, pending: true, aborted: false,
  reply: { ok: false, error: 'request-failed' } };
const fixture = { origin, generation: 1, count: 2 };

test('worker capacity and original pending v3 nonretryable response correlate', async () => {
  expect(await verify(worker, content, fixture)).toBe(true);
  expect(await verify({ ...worker, retainedCount: 1 }, { ...content, findings: 1 }, { ...fixture, count: 1 })).toBe(true);
});

test('fails closed on mismatched request, count, origin, generation or refusal', async () => {
  for (const [left, right] of [
    [{ ...worker, requestId: 'b'.repeat(32) }, content],
    [{ ...worker, requestId: '' }, { ...content, requestId: '' }],
    [{ ...worker, candidateCount: 500 }, content],
    [{ ...worker, matches: false }, content],
    [{ ...worker, retainedCount: 1 }, content],
    [worker, { ...content, findings: 1 }],
    [worker, { ...content, origin: 'https://outside.test' }],
    [worker, { ...content, generation: 2 }],
    [worker, { ...content, aborted: true }],
    [worker, { ...content, pending: false }],
    [worker, { ...content, reply: { ok: false, error: 'retryable-failure' } }],
    [worker, { ...content, reply: { ok: true, findingCount: 2 } }],
    [worker, { ...content, reply: null }],
    [worker, { ...content, identities: ['inert marker'] }],
    [{ ...worker, raw: 'inert marker' }, content],
    [Object.create(worker), content],
    [null, null],
  ]) expect(await verify(left, right, fixture)).toBe(false);
});

test('proof inputs must be distinct own data fields; no accessor reads', async () => {
  let called = 0;
  const hostile = { ...worker, get matches() { called++; return true; } };
  expect(await verify(hostile, content, fixture)).toBe(false);
  expect(await verify(worker, { ...content, reply: { ...content.reply, extra: true } }, fixture)).toBe(false);
  expect(called).toBe(0);
});

test('serialized sender observer checks the exact v3 fixture once and removes itself', () => {
  const source = readFileSync('e2e/opt-in-subscriptions.spec.ts', 'utf8');
  const ast = ts.createSourceFile('spec.ts', source, ts.ScriptTarget.Latest, true);
  const handlers = [];
  const visit = node => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.getText(ast) === 'runtime.worker.evaluate' && ts.isArrowFunction(node.arguments[0])
      && node.arguments[0].getText(ast).includes("'Capacity sender observation already exists'")) handlers.push(node.arguments[0].getText(ast));
    ts.forEachChild(node, visit);
  };
  visit(ast);
  expect(handlers).toHaveLength(1);
  const js = ts.transpile(`const install=(${handlers[0]});`, { target: ts.ScriptTarget.ES2022 });
  const fixtureUrl = origin + '/checkout/identical';
  const message = { type: 'CLEARCHOICE_AUTO_SUBMIT', version: 2, generation: 1, batch: { version: 3, requestId, findings: [{}, {}] } };
  const sender = { origin, url: fixtureUrl, frameId: 0, documentId: 'owned-test-document', tab: { id: 9 } };
  for (const [msgs, read, wanted] of [
    [[[message,sender]], [requestId,1,9], true],
    [[[message,sender],[message,sender]], [requestId,1,9], false],
    [[[{ ...message, version: 1 },sender]], [requestId,1,9], false],
    [[[message,{ ...sender, url: origin + '/checkout/clean' }]], [requestId,1,9], false],
    [[[message,{ ...sender, frameId: 1 }]], [requestId,1,9], false],
    [[[message,{ ...sender, documentId: '' }]], [requestId,1,9], false],
    [[[message,sender]], [requestId,1,8], false],
    [[[message,sender]], ['b'.repeat(32),1,9], false],
    [[[message,sender]], [requestId,2,9], false],
  ]) {
    const listeners = new Set();
    const chrome = { runtime: { onMessage: { addListener(fn) { listeners.add(fn); }, removeListener(fn) { listeners.delete(fn); } } } };
    const context = { chrome, owned: { origin, fixture: fixtureUrl }, read };
    runInNewContext(js + '\ninstall(owned);', context);
    expect(listeners.size).toBe(1);
    const [listen] = listeners;
    for (const args of msgs) expect(listen(...args)).toBe(false);
    expect(runInNewContext('globalThis.finishCapacityProof(...read)', context)).toBe(wanted);
    expect(listeners.size).toBe(0);
    expect(runInNewContext('typeof globalThis.finishCapacityProof', context)).toBe('undefined');
  }
});
