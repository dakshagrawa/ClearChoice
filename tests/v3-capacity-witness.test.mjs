import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as matcher from '../e2e/capacity-debugger.ts';

const source = readFileSync('dist/worker.js', 'utf8');
const first = 'f_' + 'a'.repeat(64), second = 'f_' + 'b'.repeat(64);
const resolve = (code = source) => matcher.resolveV3CapacityWitness?.(code)
  ?? (() => { throw Error('Current capacity witness is not implemented'); })();

const fixtureOrigin = 'https://fixture.test';
function retainedBinding(witness) {
  const hit = /\bretainedCount:([\w$]+)\.length\b/.exec(witness.expression([first], fixtureOrigin));
  expect(hit).not.toBeNull();
  return hit[1];
}
const read = (witness, ids, expected, request = {version: 2, requestId: 'owned-synthetic-batch', findings: [{}, {}]}, origin = fixtureOrigin, projectedHistory = 501) => runInNewContext(
  witness.expression(expected, fixtureOrigin), { [witness.request]: request, [retainedBinding(witness)]: ids, [witness.origin]: origin, [witness.candidates]: Array(projectedHistory) },
);

function collect(root, predicate) {
  const hits = [];
  function visit(node) {
    if (predicate(node)) hits.push(node);
    ts.forEachChild(node, visit);
  }
  visit(root);
  return hits;
}
function only(hits) {
  expect(hits).toHaveLength(1);
  return hits[0];
}
function actualBranch() {
  const witness = resolve();
  const file = ts.createSourceFile('worker.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const refusal = only(collect(file, n => ts.isThrowStatement(n) && n.getStart(file) === witness.offset));
  const guard = refusal.parent, block = guard.parent;
  expect(ts.isIfStatement(guard) && guard.thenStatement === refusal && ts.isBlock(block)).toBe(true);
  const ids = retainedBinding(witness);
  const declaration = only(collect(block, n => ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === ids));
  const map = declaration.initializer?.expression?.arguments?.[0];
  expect(map && ts.isCallExpression(map) && ts.isPropertyAccessExpression(map.expression) && map.expression.name.text === 'map').toBe(true);
  const producer = map.expression.expression;
  expect(ts.isIdentifier(producer)).toBe(true);
  return { witness, file, guard, block, ids, map, producer };
}
function replaceNode(file, node, value, text = source) {
  const start = node.getStart(file), end = node.getEnd();
  return text.slice(0, start) + value + text.slice(end);
}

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
  const { file, block, ids } = actualBranch();
  const locations = collect(block, n => ts.isIdentifier(n) && n.text === ids);
  expect(locations.length).toBeGreaterThan(1);
  const renamed = locations.reverse().reduce((text, node) => replaceNode(file, node, 'retainedIds_renamed', text), source);
  const w = resolve(renamed);
  expect(w.expression([first], 'https://fixture.test')).toContain('retainedIds_renamed');
});

for (const name of ['wrong hash input', 'wrong index into ids', 'ids reassigned before refusal', 'alternate DTO producer']) test(`current worker witness fails closed: ${name}`, () => {
  const { witness, file, guard, block, ids, map, producer } = actualBranch();
  let node, replacement;
  if (name === 'wrong hash input') {
    const callback = only(map.arguments);
    expect(ts.isArrowFunction(callback) && ts.isTemplateExpression(callback.body) && callback.body.head.text === 'f_').toBe(true);
    const span = only(callback.body.templateSpans);
    expect(ts.isAwaitExpression(span.expression) && ts.isCallExpression(span.expression.expression)).toBe(true);
    const args = only(span.expression.expression.arguments);
    expect(ts.isArrayLiteralExpression(args) && args.elements.length === 3).toBe(true);
    node = args.elements[2];
    expect(ts.isPropertyAccessExpression(node) && node.name.text === 'ordinal').toBe(true);
    replacement = '1';
  } else if (name === 'wrong index into ids') {
    const loop = only(block.statements.filter(n => ts.isForOfStatement(n) && n.expression.getText(file) === `${producer.text}.entries()`));
    const index = only(collect(loop.statement, n => ts.isElementAccessExpression(n) && n.expression.getText(file) === ids));
    node = index.argumentExpression;
    expect(ts.isIdentifier(node)).toBe(true);
    replacement = '0';
  } else if (name === 'ids reassigned before refusal') {
    node = guard;
    replacement = `${ids}=[];${guard.getText(file)}`;
  } else {
    node = producer;
    replacement = `${witness.request}.findings`;
  }
  const mutant = replaceNode(file, node, replacement);
  expect(mutant).not.toBe(source);
  // Same basic refusal after exactly the requested mutation; a parser error cannot make the negative pass.
  const expectedOffset = witness.offset + replacement.length - node.getWidth(file);
  expect(matcher.resolveCapacityDebugger(mutant).offset).toBe(expectedOffset);
  expect(() => resolve(mutant)).toThrow(/Capacity diagnostic worker structure/);
});
