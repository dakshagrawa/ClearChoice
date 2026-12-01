import { webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';

import { makeFinding } from '../core/dedupe';
import { recordSources, findingSources } from '../core/source-provenance';
import { detectPreselectedAddons, detectRecurringCharges } from '../core/detector';
import { isFindingsBatchRequest } from '../shared/messages';
import { buildFindingBatch, buildFindingBatchWithSources, buildLiveFindingBatchWithSources, createScanRequestId } from './candidates';

const requestId = 'scan-1';
const originalCrypto = globalThis.crypto;
const paidOption = (selector: string) => recordSources(makeFinding(
  'recurring-charge', 'price-cadence', 'notice', 'Possible recurring charge',
  'Check before continuing', 'Plan costs $12 per month', selector,
), ['Plan costs $12 per month']);

// Request IDs need secure randomness; content transport does not need SubtleCrypto.
vi.stubGlobal('crypto', webcrypto);
afterEach(() => vi.stubGlobal('crypto', originalCrypto));

it('transports screened bounded candidates without content-side SubtleCrypto', async () => {
  vi.stubGlobal('crypto', { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) });
  const id = createScanRequestId();
  const batch = await buildFindingBatch([paidOption('private-selector')], id);
  expect(batch).toEqual({
    type: 'CLEARCHOICE_FINDINGS_BATCH', version: 2, requestId: id,
    findings: [{ version: 2, requestId: id, kind: 'recurring-charge', reason: 'price-cadence',
      screenedExcerpt: 'Plan costs $12 per month' }],
  });
  expect(isFindingsBatchRequest(batch)).toBe(true);
});

it('preserves equal screened candidates without caller-owned fingerprints or ordinals', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const findings = [paidOption('section:nth-child(1)'), paidOption('section:nth-child(2)')];
  const first = await buildFindingBatch(findings, requestId);
  const repeated = await buildFindingBatch(findings, 'scan-2');

  expect(first.findings).toHaveLength(2);
  expect(first.findings[0]).toEqual(first.findings[1]);
  expect(first.findings.every((f) => Object.keys(f).sort().join() === 'kind,reason,requestId,screenedExcerpt,version')).toBe(true);
  expect(repeated.findings).toEqual(first.findings.map((f) => ({ ...f, requestId: 'scan-2' })));
  expect(JSON.stringify(first)).not.toMatch(/section|selector|evidence|Plan costs.*section/);
});

it('rejects 101 eligible findings rather than emitting a partial or invalid batch', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const findings = Array.from({ length: 101 }, (_, i) => paidOption(`section:nth-child(${i + 1})`));
  await expect(buildFindingBatch(findings, requestId)).rejects.toThrow(/batch|100|limit/i);
  const bounded = await buildFindingBatch(findings.slice(0, 100), requestId);
  expect(bounded.findings).toHaveLength(100);
  expect(bounded.findings[99]).toEqual(bounded.findings[0]);
  expect(isFindingsBatchRequest(bounded)).toBe(true);
});

it('creates one strong scan ID that the caller can reuse for a retry', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const id = createScanRequestId();
  expect(id).toMatch(/^[a-f0-9]{32}$/);
  expect(createScanRequestId()).not.toBe(id);
  const first = await buildFindingBatch([paidOption('section')], id);
  const retry = await buildFindingBatch([paidOption('section')], id);
  expect(retry).toEqual(first);
  expect(retry.findings[0]?.requestId).toBe(id);
});

it('rejects malformed scan IDs before hashing and never returns an empty invalid batch', async () => {
  vi.stubGlobal('crypto', { subtle: { digest: vi.fn() } });
  await expect(buildFindingBatch([paidOption('section')], 'bad id')).rejects.toThrow(/request/i);
  await expect(buildFindingBatch([], 'bad id')).rejects.toThrow(/request/i);
  expect(crypto.subtle.digest).not.toHaveBeenCalled();
});

it('fails closed creating request IDs without secure randomness but can screen a supplied ID', async () => {
  vi.stubGlobal('crypto', undefined);
  expect(() => createScanRequestId()).toThrow(/crypto/i);
  expect((await buildFindingBatch([], requestId)).findings).toEqual([]);
  expect((await buildFindingBatch([paidOption('section')], requestId)).findings).toHaveLength(1);
  vi.stubGlobal('crypto', { subtle: webcrypto.subtle });
  expect(() => createScanRequestId()).toThrow(/crypto/i);
});

it('screens whole candidate evidence and excludes sensitive candidates without hashing', async () => {
  const digest = vi.spyOn(webcrypto.subtle, 'digest');
  vi.stubGlobal('crypto', webcrypto);
  try {
    const safe = paidOption('safe');
    const sensitive = recordSources({ ...paidOption('secret'), evidence: 'Plan costs $12 per month card •••• 1234' }, ['Plan costs $12 per month card •••• 1234']);
    const { batch, eligibleFindings } = await buildFindingBatchWithSources([sensitive, safe], requestId);
    expect(eligibleFindings).toEqual([safe]);
    expect(batch.findings).toHaveLength(1);
    expect(batch.findings[0]?.screenedExcerpt).toBe(safe.evidence);
    expect(digest).not.toHaveBeenCalled();
    expect(JSON.stringify(batch)).not.toMatch(/secret|1234|selector|evidence/);
  } finally { digest.mockRestore(); }
});

it('uses upstream detectors to exclude editable/form values and sensitive labels', async () => {
  vi.stubGlobal('crypto', webcrypto);
  document.body.innerHTML = `
    <section>Plan costs $12 per month</section>
    <section contenteditable="false">Plan costs $15 per month</section>
    <form><input value="card 4111111111111111"><textarea>Plan costs $20 per month</textarea></form>
    <label><input type="checkbox" checked> Protection $5 card •••• 1234</label>
    <label><input type="checkbox" checked> Protection $7</label>`;
  const findings = [
    ...detectRecurringCharges(document.body),
    ...detectPreselectedAddons(document.body),
  ];
  const batch = await buildFindingBatch(findings, requestId);
  expect(batch.findings.map((f) => f.screenedExcerpt)).toEqual([
    'Plan costs $12 per month', 'Protection $7',
  ]);
  expect(JSON.stringify(batch)).not.toMatch(/411111|1234|\$15|\$20|card/i);
});

it('preserves caller DOM order and exact source mapping even with identical selectors', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const first = paidOption('section');
  const middle = recordSources({ ...paidOption('section'), evidence: 'Plan costs $15 per month' }, ['Plan costs $15 per month']);
  const ordered = [first, middle, first];
  const { batch, eligibleFindings } = await buildFindingBatchWithSources(ordered, requestId);
  expect(eligibleFindings).toEqual(ordered);
  expect(batch.findings.map(({ screenedExcerpt }) => screenedExcerpt)).toEqual([
    first.evidence, middle.evidence, first.evidence,
  ]);
  expect(await buildFindingBatch(ordered, requestId)).toEqual(batch);
});

it('counts only eligible findings against the 100-item bound', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const eligible = Array.from({ length: 100 }, () => paidOption('section'));
  const excluded = recordSources({ ...paidOption('section'), evidence: 'Plan costs $12 per month user@example.com' }, ['Plan costs $12 per month user@example.com']);
  expect((await buildFindingBatch([excluded, ...eligible], requestId)).findings).toHaveLength(100);
});


it.each([
  ['label', '<label><input type="checkbox" checked>Membership $12/mo\u2028details</label>'],
  ['aria-name', '<input type="checkbox" checked aria-labelledby="offer"><span id="offer">Membership $12/mo\u2029details</span>'],
  ['aria-description', '<label><input type="checkbox" checked aria-describedby="offer">Membership</label><span id="offer">$12/mo\u00a0details</span>'],
])('screens the complete original selected %s source', async (_name, html) => {
  document.body.innerHTML = `<main>${html}</main>`;
  const findings = detectPreselectedAddons(document.body);
  expect(findings.length).toBeGreaterThan(0);
  expect((await buildLiveFindingBatchWithSources(findings, requestId)).batch.findings).toHaveLength(0);
});

it('rejects original oversized whitespace before a compressed candidate can be emitted', async () => {
  document.body.innerHTML = `<section>Membership renews automatically for $12/mo until cancelled.${' '.repeat(2100)}</section>`;
  const findings = detectRecurringCharges(document.body);
  expect(findings).toHaveLength(0);
  expect((await buildLiveFindingBatchWithSources(findings, requestId)).batch.findings).toHaveLength(0);
});

it('T04 regression: legacy builder screens complete recurring detector provenance across inline nodes', async () => {
  document.body.innerHTML = `<main><aside>Order summary — Subtotal: $24</aside><section>Membership renews automatically for $12 per month. Access token: abc<b>def</b></section><button>Place order</button></main>`;
  const findings = detectRecurringCharges(document.body);
  expect(findings).toHaveLength(1);
  expect(findings[0].evidence).toContain('Access token: abc def');
  expect(findingSources(findings[0])).toEqual([expect.stringContaining('Access token: abcdef')]);
  expect((await buildFindingBatch(findings, requestId)).findings).toEqual([]);
  document.querySelector('section')!.textContent = 'Membership renews automatically for $12 per month.';
  const clean = detectRecurringCharges(document.body);
  expect(clean).toHaveLength(1);
  expect((await buildFindingBatch(clean, requestId)).findings).toHaveLength(1);
});
