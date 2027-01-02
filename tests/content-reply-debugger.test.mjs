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

function emittedBindings() {
  const result = resolveContentReplyDebugger(emitted);
  const request = result.condition.split('.')[0];
  const batch = /findings:([\w$]+)\.findings\.length/.exec(result.expression)?.[1];
  const signal = /aborted:!!([\w$]+)\?\.aborted/.exec(result.expression)?.[1];
  const receiptMatch = /([\w$]+)\(([\w$]+),[\w$]+\)\?\{ok:true/.exec(result.expression);
  const receipt = receiptMatch?.[1];
  const reply = receiptMatch?.[2];
  const protocol = new RegExp(`const ${request}=\\{type:([\\w$]+),version:${batch}\\.version===3\\?2:1`).exec(emitted)?.[1];
  const live = new RegExp(`if\\(${signal}\\?\\.aborted\\|\\|!([\\w$]+)\\(\\)\\)throw new Error\\("Automatic observation superseded"\\)`).exec(emitted)?.[1];
  const receiptFn = new RegExp(`function ${receipt}\\(([\\w$]+),([\\w$]+)\\)\\{if\\(!([\\w$]+)\\(\\1,\\["ok","version","requestId","findingCount","savedCount","pageOnlyIndices"\\]\\)\\)return!1;`).exec(emitted);
  const exact = receiptFn?.[3];
  const receiptReply = receiptFn?.[1];
  const receiptBatch = receiptFn?.[2];
  expect([request, batch, signal, receipt, reply, protocol, live, exact, receiptReply, receiptBatch].every(Boolean)).toBe(true);
  return { result, request, batch, signal, receipt, reply, protocol, live, exact, receiptReply, receiptBatch };
}

test('resolves renamed current protocol and receipt bindings', () => {
  const { protocol, receipt, live } = emittedBindings();
  const renamed = emitted.replace(new RegExp(`\\b(${protocol}|${receipt}|${live})\\b`, 'g'), '$1_renamed');
  const result = resolveContentReplyDebugger(renamed);
  expect(result.version).toBe(3);
  expect(result.rejectionCondition).toContain('.version === 2');
  expect(renamed.slice(result.offset)).toMatch(/^if\(typeof /);
});

test('projects only recognized current acknowledgement values', () => {
  const { result, request, batch, signal, receipt, reply } = emittedBindings();
  const env = { [request]: { type: 'CLEARCHOICE_AUTO_SUBMIT', version: 2, generation: 7 }, [batch]: { version: 3, requestId: 'synthetic-request', findings: [{}] },
    [result.pending]: new Map([['synthetic-request', true]]), [signal]: undefined, location: { origin: 'https://fixture.test' } };
  const project = (r, accepted = false) => runInNewContext(result.expression, { ...env, [reply]: r, [receipt]: () => accepted });
  expect(project({ ok: false, error: 'retryable-failure' })).toMatchObject({ findings: 1, reply: { ok: false, error: 'retryable-failure' }, pending: true });
  expect(project({ ok: true, findingCount: 1, savedCount: 1, pageOnlyIndices: [] }, true).reply).toEqual({ ok: true, findingCount: 1 });
  for (const r of [{ ok: false, error: 'other' }, { ok: false, error: 'request-failed', extra: 'inert-marker' }, { ok: true, findingCount: 'inert-marker' }]) {
    expect(project(r).reply).toBeNull();
  }
  expect(runInNewContext(result.condition, env)).toBe(true);
  expect(runInNewContext(result.condition, { ...env, [request]: { ...env[request], version: 1 } })).toBe(false);
});

for (const [name, pick] of [
  ['version branch replaced', ({ protocol, batch }) => [`type:${protocol},version:${batch}.version===3?2:1`, `type:${protocol},version:1`]],
  ['superseded guard removed', ({ signal, live }) => [`if(${signal}?.aborted||!${live}())throw new Error("Automatic observation superseded");`, '']],
  ['receipt arguments reversed', ({ receipt, reply, batch }) => [`if(!${receipt}(${reply},${batch}))throw new Error`, `if(!${receipt}(${batch},${reply}))throw new Error`]],
  ['receipt request identity disabled', ({ receiptReply, receiptBatch }) => [`${receiptReply}.requestId===${receiptBatch}.requestId&&${receiptReply}.findingCount`, `!0&&${receiptReply}.findingCount`]],
  ['receipt exact-property check removed', ({ exact, receiptReply }) => [`if(!${exact}(${receiptReply},["ok","version","requestId","findingCount","savedCount","pageOnlyIndices"]))return!1;`, '']],
]) test(`live matcher fails closed: ${name}`, () => {
  const [before, after] = pick(emittedBindings());
  expect(emitted.split(before)).toHaveLength(2);
  expect(() => resolveContentReplyDebugger(emitted.replace(before, after))).toThrow(/Content reply diagnostic/);
});
