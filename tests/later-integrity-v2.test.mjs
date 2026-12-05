// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { createDefaultConsentPolicy } from '../src/shared/consent-policy';
import * as stages from '../scripts/manual-qa-stages.mjs';

// Execute the real nested caller with only inert substitutes at external
// boundaries. Read only this known QA source file, never an actual page.
const file = ts.createSourceFile('manual-active-tab-qa.mjs', readFileSync('scripts/manual-active-tab-qa.mjs', 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const hits = [];
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(file) === 'laterIntegrity' && node.initializer) hits.push(node.initializer.getText(file));
  ts.forEachChild(node, visit);
}
visit(file);
if (hits.length !== 1) throw Error('exact later integrity caller missing');
const validateStorage = await stages.storageValidatorSource();
const origin = 'https://checkout-a.test:123';
const expectedWorkerUrl = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/worker.js';
const matcher = origin + '/*';

function fixture(settingsGeneration = 2) {
  const state = { grantState: { ...createDefaultConsentPolicy(), global: 'on', generation: 6,
    sites: { [origin]: { decision: 'legacy-blocked', generation: 6 } }, grants: { [origin]: { enabled: false, generation: 3 } } } };
  const calls = [];
  const chrome = {
    permissions: { getAll: async () => ({ origins: [] }), contains: async () => false },
    scripting: { getRegisteredContentScripts: async () => [] }, storage: { local: { get: async () => structuredClone(state) } },
    tabs: { query: async () => [{ id: 9 }] }, runtime: { id: new URL(expectedWorkerUrl).hostname, getURL: () => expectedWorkerUrl },
  };
  const world = { chrome, URL, Intl, __qaCycle: { settingsGeneration: 2 } };
  let context = world;
  const worker = { async evaluate(expression, value) {
    calls.push('worker');
    return typeof expression === 'string' ? runInNewContext(expression, context)
      : runInNewContext(`(${expression.toString()})(input)`, { ...context, input: value });
  } };
  const run = runInNewContext(`(${hits[0]})`, { worker, origins: { a: origin }, pages: { a: {} },
    expectedWorkerUrl, laterTabId: 9, settingsGeneration, validateStorage, observeLaterWorkerIntegrity: stages.observeLaterWorkerIntegrity,
    assertIntegrity: async () => { calls.push('checkout'); }, recheckCandidateBinding: async () => { calls.push('candidate'); }, root: {}, candidate: {} });
  return { chrome, state, calls, run, restart() { context = { chrome, URL, Intl }; } };
}

test('reviewed later caller accepts exact Settings-revoked v2 state before history checks', async () => {
  const f = fixture();
  await expect(f.run('history')).resolves.toBeUndefined();
  expect(f.calls).toEqual(['checkout', 'candidate', 'worker']);
  expect(f.state.grantState.grants[origin]).toEqual({ enabled: false, generation: 3 });
});

test('reviewed later caller rejects drift in decision, grant, browser and Settings baseline', async () => {
  for (const sabotage of [
    ({ state }) => { state.grantState.sites[origin].decision = 'allow'; },
    ({ state }) => { state.grantState.sites[origin].decision = 'exclude'; },
    ({ state }) => { state.grantState.grants[origin].enabled = true; },
    ({ state }) => { state.grantState.grants[origin].generation++; },
    ({ state }) => { state.grantState.grants[origin].provisional = true; },
    ({ state }) => { delete state.grantState.grants[origin]; },
    ({ chrome }) => { chrome.permissions.contains = async () => true; },
    ({ chrome }) => { chrome.permissions.getAll = async () => ({ origins: [matcher] }); },
    ({ chrome }) => { chrome.scripting.getRegisteredContentScripts = async () => [{ id: 'unexpected-script' }]; },
    ({ chrome }) => { chrome.tabs.query = async () => [{ id: 8 }]; },
    ({ chrome }) => { chrome.tabs.query = async () => [{ id: 9, url: 'https://checkout-b.test:123/checkout/clean' }]; },
    ({ chrome }) => { chrome.runtime.getURL = () => expectedWorkerUrl + '?unexpected'; },
  ]) {
    const f = fixture(); sabotage(f);
    await expect(f.run('history')).rejects.toThrow();
  }
});

test('later integrity keeps the pre-restart Settings generation across worker replacement', async () => {
  const f = fixture();
  await expect(f.run('before restart')).resolves.toBeUndefined();
  f.restart();
  await expect(f.run('after restart')).resolves.toBeUndefined();
  f.state.grantState.grants[origin].generation++;
  await expect(f.run('changed after restart')).rejects.toThrow('later checkpoint worker identity');
  const noBaseline = fixture(null);
  noBaseline.restart();
  await expect(noBaseline.run('no Settings witness')).rejects.toThrow('later checkpoint worker identity');
});
