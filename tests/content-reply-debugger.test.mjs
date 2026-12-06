import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { resolveContentReplyDebugger } from '../e2e/content-reply-debugger.ts';

const emitted = readFileSync('dist/content.js', 'utf8');
const fixture = 'const ae="CLEARCHOICE_AUTO_SUBMIT";async function At(e,t,n){const r={type:ae,version:1,generation:e,batch:t};if(n?.aborted||v.size>=he||v.has(t.requestId)||!lt(r))throw new Error("Automatic observation unavailable");const i=Symbol();v.set(t.requestId,i);const s=()=>{v.get(t.requestId)===i&&v.delete(t.requestId)};n?.addEventListener("abort",s,{once:!0});try{let o;try{o=await chrome.runtime.sendMessage(r)}catch{throw new A(!0)}if(typeof o=="object"&&o!==null&&Object.keys(o).length===2&&"ok"in o&&o.ok===!1&&"error"in o&&(o.error==="retryable-failure"||o.error==="request-failed"))throw new A(o.error==="retryable-failure");if(typeof o!="object"||o===null||Object.keys(o).length!==2||!("ok"in o)||o.ok!==!0||!("findingCount"in o)||o.findingCount!==t.findings.length)throw new Error("Automatic observation refused");return{ok:!0,findingCount:t.findings.length}}finally{s(),n?.removeEventListener("abort",s)}}';

test('resolves the actual emitted submission checkpoint', () => {
  const result = resolveContentReplyDebugger(emitted);
  expect(emitted.slice(result.offset)).toMatch(/^if\(typeof /);
  expect(result.condition).toContain('CLEARCHOICE_AUTO_SUBMIT');
  expect(result.version).toBe(3);
  expect(result.condition).toContain('.version === 2');
  expect(() => result.identityExpression).toThrow(/legacy identity.*unsupported/i);
});
test('legacy submission retains identity expression', () => {
  const result = resolveContentReplyDebugger(fixture);
  expect(result.version).toBe(1);
  expect(result.identityExpression).toContain('opaqueFingerprint:f.opaqueFingerprint');
});
for (const suffix of ['_$', '_renamed9']) test(`resolves all renamed lexical bindings ${suffix}`, () => {
  const renamed = fixture.replace(/\b(At|e|t|n|r|ae|v|he|lt|i|s|o|A)\b/g, '$1' + suffix);
  const result = resolveContentReplyDebugger(renamed);
  expect(result.expression).toContain(`reply:o${suffix}`);
  expect(result.expression).toContain(`generation:r${suffix}.generation`);
  expect(result.condition).toContain(`r${suffix}.type`);
});
for (const [name, source] of [
  ['wrong protocol', fixture.replace('CLEARCHOICE_AUTO_SUBMIT', 'CLEARCHOICE_AUTO_DOCUMENT_STATUS')],
  ['missing', 'function unrelated(){}'],
  ['ambiguous', fixture + fixture],
  ['reordered validation', fixture.replace('o!==null&&Object.keys(o).length===2', 'Object.keys(o).length===2&&o!==null')],
  ['wrong receipt identity', fixture.replaceAll('t.requestId', 't.otherId')],
  ['missing positive validation', fixture.replace('o.findingCount!==t.findings.length', 'false')],
  ['retry semantics', fixture.replaceAll('retryable-failure', 'request-failed')],
]) test(`fails closed: ${name}`, () => expect(() => resolveContentReplyDebugger(source)).toThrow(/Content reply diagnostic/));

test('resolves renamed current protocol and receipt bindings', () => {
  const renamed = emitted.replace(/\b(br|Ct|gt)\b/g, '$1_renamed');
  const result = resolveContentReplyDebugger(renamed);
  expect(result.version).toBe(3);
  expect(result.rejectionCondition).toContain('.version === 2');
  expect(renamed.slice(result.offset)).toMatch(/^if\(typeof /);
});

test('projects only recognized current acknowledgement values', () => {
  const result = resolveContentReplyDebugger(emitted);
  const env = { a: { type: 'CLEARCHOICE_AUTO_SUBMIT', version: 2, generation: 7 }, t: { version: 3, requestId: 'synthetic-request', findings: [{}] },
    K: new Map([['synthetic-request', true]]), n: undefined, location: { origin: 'https://fixture.test' } };
  const project = (r, accepted = false) => runInNewContext(result.expression, { ...env, r, gt: () => accepted });
  expect(project({ ok: false, error: 'retryable-failure' })).toMatchObject({ findings: 1, reply: { ok: false, error: 'retryable-failure' }, pending: true });
  expect(project({ ok: true, findingCount: 1, savedCount: 1, pageOnlyIndices: [] }, true).reply).toEqual({ ok: true, findingCount: 1 });
  for (const r of [{ ok: false, error: 'other' }, { ok: false, error: 'request-failed', extra: 'inert-marker' }, { ok: true, findingCount: 'inert-marker' }]) {
    expect(project(r).reply).toBeNull();
  }
  expect(runInNewContext(result.condition, env)).toBe(true);
  expect(runInNewContext(result.condition, { ...env, a: { ...env.a, version: 1 } })).toBe(false);
});

for (const [name, before, after] of [
  ['version branch replaced', 'type:Ct,version:t.version===3?2:1', 'type:Ct,version:1'],
  ['superseded guard removed', 'if(n?.aborted||!i())throw new Error("Automatic observation superseded");', ''],
  ['receipt arguments reversed', 'if(!gt(r,t))throw new Error', 'if(!gt(t,r))throw new Error'],
  ['receipt request identity disabled', 'e.requestId===t.requestId&&e.findingCount', '!0&&e.findingCount'],
  ['receipt exact-property check removed', 'if(!Oe(e,["ok","version","requestId","findingCount","savedCount","pageOnlyIndices"]))return!1;', ''],
]) test(`live matcher fails closed: ${name}`, () => {
  expect(emitted.split(before)).toHaveLength(2);
  expect(() => resolveContentReplyDebugger(emitted.replace(before, after))).toThrow(/Content reply diagnostic/);
});
