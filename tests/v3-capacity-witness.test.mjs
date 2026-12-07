import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as matcher from '../e2e/capacity-debugger.ts';

const source = readFileSync('dist/worker.js', 'utf8');
const first = 'f_' + 'a'.repeat(64), second = 'f_' + 'b'.repeat(64);
const resolve = (code = source) => matcher.resolveV3CapacityWitness?.(code)
  ?? (() => { throw Error('Current capacity witness is not implemented'); })();

const read = (witness, ids, expected, request = {version: 2, requestId: 'owned-synthetic-batch', findings: [{}, {}]}, origin = 'https://fixture.test', projectedHistory = 501) => runInNewContext(
  witness.expression(expected, 'https://fixture.test'), { n: request, _: ids, a: origin, u: Array(projectedHistory) },
);

test('exact emitted worker exposes only a match bit for expected retained synthetic IDs', () => {
  const w = resolve();
  expect(source.slice(w.offset)).toMatch(/^throw new \w+\("Review history capacity exceeded"\)/);
  const result = read(w, [first,second], [first,second]);
  expect(result).toEqual({requestId:'owned-synthetic-batch', candidateCount:501, retainedCount:2, matches:true});
  expect(JSON.stringify(result)).not.toContain(first);
  expect(JSON.stringify(result)).not.toContain(second);
  expect(read(w,[first,second],[first,second],undefined,'https://elsewhere.test').matches).toBe(false);
  expect(read(w,[second,first],[first,second]).matches).toBe(false);
  expect(read(w,[first],[first,second]).matches).toBe(false);
  expect(read(w,[first,second],[first,second],{version:1,requestId:'owned-synthetic-batch',findings:[{},{}]}).matches).toBe(false);
  expect(read(w,[first,second],[first,second],{version:2,requestId:'owned-synthetic-batch',findings:[{}]}).matches).toBe(false);
  expect(read(w,[first,second],[first,second],undefined,undefined,500).matches).toBe(false);
  for (const bad of [[], [first,first], ['not-an-id'], [first,second,first]]) expect(() => w.expression(bad, 'https://fixture.test')).toThrow(/capacity diagnostic/i);
});

test('worker lexical binding rename is resolved without guessing', () => {
  const renamed = source.replace(/\b_\b/g,'retainedIds_renamed');
  const w = resolve(renamed);
  expect(w.expression([first], 'https://fixture.test')).toContain('retainedIds_renamed');
});

for (const [name, before, after] of [
  ['wrong hash input', '`f_${await Kt([a,l.opaqueFingerprint,l.ordinal])}`', '`f_${await Kt([a,l.opaqueFingerprint,1])}`'],
  ['wrong index into ids', 'const A=_[l],R=u.find', 'const A=_[0],R=u.find'],
  ['ids reassigned before refusal', 'if(u.length>fe)throw new V("Review history capacity exceeded")', '_=[];if(u.length>fe)throw new V("Review history capacity exceeded")'],
  ['alternate DTO producer', 'f.map(async l=>`f_${await Kt', 'n.findings.map(async l=>`f_${await Kt'],
]) test(`current worker witness fails closed: ${name}`, () => {
  expect(source.split(before)).toHaveLength(2);
  expect(() => resolve(source.replace(before,after))).toThrow(/Capacity diagnostic worker structure/);
});
