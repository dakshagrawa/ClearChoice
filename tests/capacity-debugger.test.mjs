import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const fixture = 'class Store { upsertFindings(batch_$, canonical_9, context){return run(async()=>{const materialized_$=[];const keys=materialized_$.map(row=>`${row.opaqueFingerprint}:${row.ordinal}`);const candidates_$=[];if(candidates_$.length>cap_9)throw new CapacityFault_$ ("Review history capacity exceeded");});}}';
const resolve = async source => (await import('../e2e/capacity-debugger.ts')).resolveCapacityDebugger(source);

for (const suffix of ['', '_renamed9']) test(`resolves materialized identity array and renamed capacity locals ${suffix}`, async () => {
  const source = '\n' + fixture.replace(/batch_\$|canonical_9|materialized_\$|candidates_\$|\brow\b/g, name => name + suffix);
  const result = await resolve(source);
  expect(result).toEqual({ request: 'batch_$' + suffix, origin: 'canonical_9' + suffix, findings: 'materialized_$' + suffix, candidates: 'candidates_$' + suffix, constructor: 'CapacityFault_$', offset: source.indexOf('throw'), lineNumber: 1, columnNumber: source.indexOf('throw') - 1 });
});

test('resolves current queued worker materialization without building package artifacts', async () => {
  const source = ts.transpileModule(readFileSync('src/worker/store.ts', 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ESNext },
  }).outputText;
  const result = await resolve(source);
  expect(result).toMatchObject({ request: 'request', origin: 'origin', findings: 'findings', candidates: 'reviewHistory' });
  expect(source.slice(result.offset)).toMatch(/^throw new NonRetryableFindingError\('Review history capacity exceeded'\)/);
});

for (const [name, source] of [
  ['missing marker', fixture.replace('Review history capacity exceeded', 'other')],
  ['duplicate marker', fixture + ';"Review history capacity exceeded"'],
  ['missing method', fixture.replace('upsertFindings', 'other')],
  ['duplicate method', fixture + 'class Other {upsertFindings(a,b){}}'],
  ['invalid request parameter', fixture.replace('batch_$,', '{batch_$},')],
  ['missing origin parameter', fixture.replace('batch_$, canonical_9, context', 'batch_$')],
  ['invalid candidate condition', fixture.replace('candidates_$.length', 'getCandidates().length')],
  ['missing candidate condition', fixture.replace('if(candidates_$.length>cap_9)', '')],
  ['wrong comparison', fixture.replace('.length>', '.length>=')],
  ['missing materialized array', fixture.replace('const materialized_$=[];', '')],
  ['raw request array', fixture.replace('materialized_$.map', 'batch_$.findings.map')],
  ['missing ordinal read', fixture.replace('row.ordinal', 'row.other')],
  ['unrelated identity receiver', fixture.replace('row.ordinal', 'other.ordinal')],
  ['ambiguous materialized arrays', fixture.replace('const keys=', 'const decoy=[];decoy.map(x=>[x.opaqueFingerprint,x.ordinal]);const keys=')],
  ['out-of-scope materialized array', fixture.replace('const materialized_$=[];const keys=materialized_$.map(row=>`${row.opaqueFingerprint}:${row.ordinal}`);', '{const materialized_$=[];materialized_$.map(row=>[row.opaqueFingerprint,row.ordinal]);}')],
  ['throw outside method', 'class Store {upsertFindings(a,b){}};if(rows.length>limit)throw new Fault("Review history capacity exceeded");'],
]) {
  test(`fails closed for ${name}`, async () => {
    const { resolveCapacityDebugger } = await import('../e2e/capacity-debugger.ts');
    expect(() => resolveCapacityDebugger(source)).toThrow(/Capacity diagnostic/);
  });
}
