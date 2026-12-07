import { expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { JSDOM } from 'jsdom';
import { classifyCheckoutContext } from '../src/core/context';
import { detectRecurringCharges, detectPreselectedAddons } from '../src/core/detector';
import { buildLiveFindingBatchWithSources } from '../src/content/candidates';
import { partitionLiveBatch } from '../src/shared/live-findings';
import { semanticFingerprint } from '../src/shared/semantic-fingerprint';

// Exercise the real registered HTTP handler, with only the HTTP response stubbed.
// No server, Chrome, permission changes, site requests, or real checkout data.
const runtime = readFileSync('e2e/packaged-runtime.ts', 'utf8');
const file = ts.createSourceFile('packaged-runtime.ts', runtime, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const handlers = [];
function walk(node) {
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'createServer'
    && ts.isArrowFunction(node.arguments[1])) handlers.push(node.arguments[1].getText(file));
  ts.forEachChild(node, walk);
}
walk(file);
expect(handlers).toHaveLength(1);

const staticRoute = (route) => {
  let markup; let status; let writes = 0;
  const serve = runInNewContext(`(${handlers[0]})`, { title: 'Owned inert checkout' });
  serve({ url: route }, { writeHead(code) { status = code; }, end(body) { writes++; markup = body; } });
  expect(writes).toBe(1);
  return { status, markup };
};
const expected = { kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: 'Your subscription renews automatically at $12.00 per month until canceled.' };
for (const [route, status, recognized, count] of [
  ['/checkout/recurring', 200, 'supported', 1], ['/checkout/identical', 200, 'supported', 2],
  ['/checkout/clean', 200, 'supported', 0], ['/outside', 200, 'unsupported', 0], ['/unknown', 404, 'unsupported', 0],
]) test(`packaged mock route ${route} reaches the current v3 boundary with its declared fixture result`, async () => {
  const out = staticRoute(route);
  expect(out.status).toBe(status);
  const dom = new JSDOM(out.markup, { runScripts: 'outside-only' });
  // The production detector uses realm-local instanceof checks on DOM nodes.
  vi.stubGlobal('Element', dom.window.Element);
  vi.stubGlobal('HTMLInputElement', dom.window.HTMLInputElement);
  vi.stubGlobal('Node', dom.window.Node);
  try {
    const root = dom.window.document.documentElement;
    expect(root.querySelectorAll('script,form,input,textarea,select,[href],[src],[onclick],[action]')).toHaveLength(0);
    expect(root.querySelectorAll('button:not([type="button"])')).toHaveLength(0);
    expect(classifyCheckoutContext(root)).toBe(recognized);
    expect(root.querySelectorAll('button')).toHaveLength(recognized === 'supported' ? 1 : 0);
    const f = [...detectRecurringCharges(root), ...detectPreselectedAddons(root)];
    const {batch} = await buildLiveFindingBatchWithSources(f, 'fixture-proof');
    expect(batch.findings).toHaveLength(count);
    expect(batch.findings).toEqual(Array(count).fill({ ...expected, version: 3, requestId: 'fixture-proof' }));
    const retained = partitionLiveBatch(batch);
    expect(retained.pageOnlyIndices).toEqual([]);
    expect(retained.retained).toHaveLength(count);
    if (count) {
      const distinctFingerprint = new Set(await Promise.all(retained.retained.map(semanticFingerprint)));
      expect([...distinctFingerprint]).toEqual([await semanticFingerprint(expected)]);
    }
  } finally { vi.unstubAllGlobals(); dom.window.close(); }
});
