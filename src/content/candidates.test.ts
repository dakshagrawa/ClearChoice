import { webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';

import { makeFinding } from '../core/dedupe';
import { findingSourceElements, recordSources, findingSources } from '../core/source-provenance';
import { detectCheckoutScan, detectPreselectedAddons, detectRecurringCharges } from '../core/detector';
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
      screenedExcerpt: 'Recurring charge detected ($12 per month).' }],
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
    expect(batch.findings[0]?.screenedExcerpt).toBe('Recurring charge detected ($12 per month).');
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
    'Recurring charge detected ($12 per month).', 'Preselected paid option detected ($7).',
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
    'Recurring charge detected ($12 per month).', 'Recurring charge detected ($15 per month).', 'Recurring charge detected ($12 per month).',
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

it.each([
  ['password colon', 'Password: violet-token.'],
  ['password equals', 'PASSWORD=violet-token;'],
  ['license hash', 'License Code#violet-token!'],
  ['license quoted', 'license   code: “violet-token”.'],
])('A1 rejects %s through the detector and both builders', async (_name, suffix) => {
  document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section></section><button>Place order</button></main>';
  document.querySelector('section')!.textContent = `Membership renews automatically for $12 per month. ${suffix}`;
  const findings = detectRecurringCharges(document.body);
  expect(findings).toHaveLength(0);
  const v2 = await buildFindingBatchWithSources(findings, requestId);
  const v3 = await buildLiveFindingBatchWithSources(findings, requestId);
  expect([v2.batch.findings.length, v2.eligibleFindings.length, v3.batch.findings.length, v3.eligibleFindings.length]).toEqual([0, 0, 0, 0]);
});

it.each([
  ['plain', 'Membership renews automatically for $12 per month.'],
  ['similar prose', 'Membership renews automatically for $12 per month. Password guidance and license code guidance are available.'],
])('A1 retains clean %s checkout in both builders', async (_name, text) => {
  document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section></section><button>Place order</button></main>';
  document.querySelector('section')!.textContent = text;
  const findings = detectRecurringCharges(document.body);
  expect(findings).toHaveLength(1);
  const v2 = await buildFindingBatchWithSources(findings, requestId);
  const v3 = await buildLiveFindingBatchWithSources(findings, requestId);
  expect([v2.batch.findings.length, v2.eligibleFindings.length, v3.batch.findings.length, v3.eligibleFindings.length]).toEqual([1, 1, 1, 1]);
});

it('A1 keeps monetary slash evidence out of v2 and emits slash-free structured summary in v3', async () => {
  document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section>Membership renews automatically for $12/mo.</section><button>Place order</button></main>';
  const findings = detectRecurringCharges(document.body);
  expect(findings).toHaveLength(1);
  expect((await buildFindingBatchWithSources(findings, requestId)).batch.findings).toHaveLength(0);
  const { batch } = await buildLiveFindingBatchWithSources(findings, requestId);
  expect(batch.findings).toHaveLength(1);
  expect(batch.findings[0]?.screenedExcerpt).toBe('Recurring charge detected ($12 per month).');
  const { partitionLiveBatch } = await import('../shared/live-findings');
  expect(partitionLiveBatch(batch)).toEqual({ retained: [{ ...batch.findings[0], version: 2 }], pageOnlyIndices: [] });
});

it.each(['Password', 'License Code'])('A1 screens complete injected provenance beyond the excerpt for %s', async (label) => {
  const finding = recordSources(makeFinding(
    'recurring-charge', 'price-cadence', 'notice', 'Possible recurring charge',
    'Check before continuing', 'Plan costs $12 per month.', 'section',
  ), [`Plan costs $12 per month. ${'ordinary words '.repeat(20)}${label}: violet-token.`]);
  const v2 = await buildFindingBatchWithSources([finding], requestId);
  const v3 = await buildLiveFindingBatchWithSources([finding], requestId);
  expect([v2.batch.findings.length, v2.eligibleFindings.length, v3.batch.findings.length, v3.eligibleFindings.length]).toEqual([0, 0, 0, 0]);
});

// Complete-source privacy: fabricated static text only. Explicit labels can also
// quarantine benign prose; the source classifier cannot distinguish intent.
it.each([
  ['ordinary recurring positive control', 'Plan costs $18 per month', 1, 1],
  ['terminal punctuation already refused', 'Access token: SyntheticQzxAd. Plan costs $18 per month', 0, 0],
  ['explicit access token continuation', 'Access token: SyntheticQzxAd renews at $18 per month', 1, 0],
  ['explicit password continuation', 'Password: SyntheticQzxAd renews at $18 per month', 1, 0],
  ['split inline value continuation', 'Access token: <span>SyntheticQzxAd</span> renews at $18 per month', 1, 0],
  ['benign explicit-label prose limitation', 'Access token: guidance renews at $18 per month', 1, 0],
])('T04 complete-source: %s', async (_name, fragment, detectorCount, eligibleCount) => {
  document.body.innerHTML = `<main><h1>Checkout</h1><p>Order summary</p><p>Total $18</p><p>${fragment}</p><button>Place order</button></main>`;
  const findings = detectRecurringCharges(document.body);
  expect(findings).toHaveLength(detectorCount);
  const v2 = await buildFindingBatchWithSources(findings, requestId);
  const v3 = await buildLiveFindingBatchWithSources(findings, requestId);
  expect([v2.batch.findings.length, v2.eligibleFindings.length, v3.batch.findings.length, v3.eligibleFindings.length]).toEqual(Array(4).fill(eligibleCount));
  expect(JSON.stringify([v2.batch, v3.batch])).not.toContain('SyntheticQzxAd');
});

it('T04 complete-source: independently sensitive recorded source excludes both wires', async () => {
  document.body.innerHTML = '<main><p>Plan costs $18 per month</p></main>';
  const findings = detectRecurringCharges(document.body);
  expect(findings).toHaveLength(1);
  recordSources(findings[0], ['Plan costs $18 per month', 'Access token: SyntheticQzxAd renews later']);
  const v2 = await buildFindingBatchWithSources(findings, requestId);
  const v3 = await buildLiveFindingBatchWithSources(findings, requestId);
  expect([v2.batch.findings.length, v2.eligibleFindings.length, v3.batch.findings.length, v3.eligibleFindings.length]).toEqual([0, 0, 0, 0]);
});

it('A1 screens bounded raw detector provenance across inline nodes', async () => {
  document.body.innerHTML = '<main><aside>Order summary — Subtotal: $24</aside><section>Membership renews automatically for $12 per month. Pass<b>word</b>: violet-token.</section><button>Place order</button></main>';
  const findings = detectRecurringCharges(document.body);
  expect(findings).toHaveLength(1);
  expect(findingSources(findings[0])?.length).toBe(1);
  const v2 = await buildFindingBatchWithSources(findings, requestId);
  const v3 = await buildLiveFindingBatchWithSources(findings, requestId);
  expect([v2.batch.findings.length, v2.eligibleFindings.length, v3.batch.findings.length, v3.eligibleFindings.length]).toEqual([0, 0, 0, 0]);
});

// #757: Fail closed on all explicit [:=#]-delimited labels (including account number
// and license code) followed by prose continuations; delimiter-free prose stays admitted.
it.each([
  ['explicit license code continuation', 'License code: QzxA7ff3 renews with this plan at $18 per month', 1, 0],
  ['explicit license code equals continuation', 'License code=QzxA7ff3 renews with this plan at $18 per month', 1, 0],
  ['explicit license code hash continuation', 'License code#QzxA7ff3 renews with this plan at $18 per month', 1, 0],
  ['explicit account number alphanumeric continuation', 'Account number: QzxA7ff3 renews with this plan at $18 per month', 1, 0],
  ['explicit account number equals continuation', 'Account number=QzxA7ff3 renews with this plan at $18 per month', 1, 0],
  ['split inline license code continuation', 'License code: Qzx<span>A7ff3</span> renews with this plan at $18 per month', 1, 0],
  ['approved fail-closed limitation: delimited license prose', 'License code: included with the plan at $18 per month', 1, 0],
  ['approved fail-closed limitation: delimited license duration', 'License code: 2-year coverage included with the plan at $18 per month', 1, 0],
  ['approved fail-closed limitation: delimited license ordinal', 'License code: 1st activation included with the plan at $18 per month', 1, 0],
  ['delimiter-free license and account disclosure remains admitted', 'License code included and account number optional with plan at $18 per month', 1, 1],
])('T04 #757 complete-source label screening: %s', async (_name, fragment, detectorCount, eligibleCount) => {
  document.body.innerHTML = `<main><h1>Checkout</h1><p>Order summary</p><p>Total $18</p><p>${fragment}</p><button>Place order</button></main>`;
  const findings = detectRecurringCharges(document.body);
  expect(findings).toHaveLength(detectorCount);
  const v2 = await buildFindingBatchWithSources(findings, requestId);
  const v3 = await buildLiveFindingBatchWithSources(findings, requestId);
  expect([v2.batch.findings.length, v2.eligibleFindings.length, v3.batch.findings.length, v3.eligibleFindings.length]).toEqual(Array(4).fill(eligibleCount));
  expect(JSON.stringify([v2.batch, v3.batch])).not.toContain('QzxA7ff3');
});

it('T04 #757: dangling explicit license/account labels across multi-source add-ons are withheld', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const root = document.createElement('div');
  root.innerHTML = '<input type="checkbox" checked aria-labelledby="name" aria-describedby="price"><span id="name">License code:</span><span id="price">QzxA7ff3 $9 per month</span>';
  document.body.append(root);
  try {
    const addon = detectPreselectedAddons(root);
    expect(addon).toHaveLength(1);
    const v2 = await buildFindingBatchWithSources(addon, requestId);
    const v3 = await buildLiveFindingBatchWithSources(addon, requestId);
    expect([v2.batch.findings.length, v3.batch.findings.length]).toEqual([0, 0]);
    expect(JSON.stringify([v2.batch, v3.batch])).not.toContain('QzxA7ff3');
  } finally {
    root.remove();
  }
});

it('T04 #757: legacy hasSensitiveDisplayData and hasSensitiveEvidence behavior remains unchanged for delimited prose', async () => {
  const { hasSensitiveDisplayData, hasSensitiveEvidence } = await import('../core/sensitive');
  const { isFindingDto } = await import('../shared/finding-dto');
  const benignDelimited = 'License code: included with the plan at $18 per month';
  expect(hasSensitiveDisplayData(benignDelimited)).toBe(false);
  expect(hasSensitiveEvidence(benignDelimited)).toBe(false);
  expect(hasSensitiveEvidence('License code:')).toBe(false);
  expect(isFindingDto({
    version: 1,
    requestId,
    kind: 'recurring-charge',
    reason: 'price-cadence',
    screenedExcerpt: benignDelimited,
    opaqueFingerprint: '0'.repeat(64),
    ordinal: 1,
  })).toBe(true);
});

// #533 bounded mitigation: structurally opaque unlabeled tokens are withheld in
// complete-source screening without relying on explicit labels or corpus overfitting.
it.each([
  ['segmented code', 'Q4M8-V9P2-K7R1'],
  ['three-part uppercase code', 'XREF-FAKE-ALPHA'],
  ['mixed-case digit token', 'K9mP4xR7vQ2nT8wL'],
  ['UUID', '550e8400-e29b-41d4-a716-44665544a0b0'],
  ['underscore API key', 'sk_test_9a8b7c6d5e4f3g2h'],
  ['hex string', 'a3f9c281b4e709d2c5a1'],
  ['two-segment 6-digit reference', 'CUST-918273'],
  ['uppercase+digit code', 'USR849201'],
  ['9-digit numeric identifier', '987654321'],
  ['SSN-shaped identifier', '123-45-6789'],
  ['padded base64 token', 'dG9rZW5fMTIzNDU2Nzg='],
])('T04 #533 withholds unlabeled opaque %s across slash and prose cadences', async (_label, token) => {
  for (const cadence of ['$24.00/month', '$24.00 every month']) {
    document.body.innerHTML = `<main><h1>Checkout</h1><p>Order summary</p><p>Total $24.00</p><p>Your subscription renews for ${cadence}. ${token}</p><button>Place order</button></main>`;
    const findings = detectRecurringCharges(document.body);
    expect(findings).toHaveLength(1);
    const v2 = await buildFindingBatchWithSources(findings, requestId);
    const v3 = await buildLiveFindingBatchWithSources(findings, requestId);
    expect([v2.batch.findings.length, v2.eligibleFindings.length, v3.batch.findings.length, v3.eligibleFindings.length]).toEqual([0, 0, 0, 0]);
    expect(JSON.stringify([v2.batch, v3.batch])).not.toContain(token);
  }
});

it.each([
  ['split segmented code', 'Q4M8-<span>V9P2</span>-K7R1', 'Q4M8-V9P2-K7R1'],
  ['split mixed-case token', 'K9mP<span>4xR7</span>vQ2n', 'K9mP4xR7vQ2n'],
])('T04 #533 withholds unlabeled opaque token split across inline spans: %s', async (_label, markup, plainToken) => {
  document.body.innerHTML = `<main><h1>Checkout</h1><p>Order summary</p><p>Total $24.00</p><p>Your subscription renews for $24.00 every month. ${markup}</p><button>Place order</button></main>`;
  const findings = detectRecurringCharges(document.body);
  expect(findings).toHaveLength(1);
  const v2 = await buildFindingBatchWithSources(findings, requestId);
  const v3 = await buildLiveFindingBatchWithSources(findings, requestId);
  expect([v2.batch.findings.length, v3.batch.findings.length]).toEqual([0, 0]);
  expect(JSON.stringify([v2.batch, v3.batch])).not.toContain(plainToken.slice(0, 4));
});

it('T04 #533 withholds unlabeled opaque tokens in single and multi-source add-ons and beyond excerpt cutoff', async () => {
  vi.stubGlobal('crypto', webcrypto);
  document.body.innerHTML = `
    <main>
      <label><input type="checkbox" checked> Protection $5 per month K9mP4xR7vQ2nT8wL</label>
      <div><input type="checkbox" checked aria-labelledby="n1" aria-describedby="p1"><span id="n1">K9mP4xR7vQ2nT8wL</span><span id="p1">$9 per month</span></div>
    </main>`;
  const { findings: scanFindings, withheld } = detectCheckoutScan(document.body);
  const nonWithheld = scanFindings.filter(f => !findingSourceElements(f)?.some(el => withheld.has(el)));
  const addonV2 = await buildFindingBatchWithSources(nonWithheld, requestId);
  const addonV3 = await buildLiveFindingBatchWithSources(nonWithheld, requestId);
  expect([addonV2.batch.findings.length, addonV3.batch.findings.length]).toEqual([0, 0]);

  const tailFinding = recordSources(makeFinding(
    'recurring-charge', 'price-cadence', 'notice', 'Possible recurring charge',
    'Check before continuing', 'Plan costs $12 per month.', 'section',
  ), [`Plan costs $12 per month. ${'ordinary words '.repeat(20)}K9mP4xR7vQ2nT8wL`]);
  expect((await buildFindingBatchWithSources([tailFinding], requestId)).batch.findings).toHaveLength(0);
  expect((await buildLiveFindingBatchWithSources([tailFinding], requestId)).batch.findings).toHaveLength(0);
});

it.each([
  ['Annual-Plan-Blue', 'Your subscription renews for $24.00 every month. Annual-Plan-Blue', 1, 1],
  ['Annual-Plan-Blue slash', 'A $24.00/month plan renews until cancelled. Annual-Plan-Blue', 0, 1],
  ['MONTH-TO-MONTH', 'Auto-renewing 30-day trial, then $14.99 per month. MONTH-TO-MONTH.', 1, 1],
  ['256GB plan', 'ClearChoice VIP Pro 256GB plan costs $19.99 per month.', 1, 1],
  ['iPhone15Pro date', 'iPhone15Pro care plan renews at $9.99 per month starting 2026-09-28.', 1, 1],
  ['Order2026A date', 'Next billing 2026-10-01 for $12 per month. Order2026A Wi-Fi included.', 1, 1],
  ['Save20Now USB-C 1080P', 'Save20Now — $15 per month with USB-C adapter and 1080P streaming.', 1, 1],
  ['documented residual lowercase', 'Your subscription renews for $24.00 every month. violet-maple', 1, 1],
])('T04 #533 admits benign control (%s)', async (_label, fragment, v2Count, v3Count) => {
  document.body.innerHTML = `<main><h1>Checkout</h1><p>Order summary</p><p>Total $24.00</p><p>${fragment}</p><button>Place order</button></main>`;
  const findings = detectRecurringCharges(document.body);
  expect(findings).toHaveLength(1);
  expect((await buildFindingBatchWithSources(findings, requestId)).batch.findings).toHaveLength(v2Count);
  expect((await buildLiveFindingBatchWithSources(findings, requestId)).batch.findings).toHaveLength(v3Count);
});

it('Review Focus #1: unlabeled tokens never appear in v3 batch.findings while Show on page highlights the live element', async () => {
  const { createSourceActions } = await import('./source-actions');
  const originalNav = Object.getOwnPropertyDescriptor(window, 'navigation');
  const fakeNav = Object.assign(new EventTarget(), { currentEntry: { key: 'entry-1' } });
  Object.defineProperty(window, 'navigation', { configurable: true, value: fakeNav });
  const getComputed = vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({
    display: 'block', visibility: 'visible', opacity: '1', fontSize: '16px', contentVisibility: 'visible',
    color: 'rgb(0, 0, 0)', getPropertyValue: (name: string) => name === '-webkit-text-fill-color' ? 'rgb(0, 0, 0)' : '0px',
    textShadow: 'none', clipPath: 'none', clip: 'auto', filter: 'none', maskImage: 'none',
    transform: 'none', translate: 'none', rotate: 'none', scale: 'none', perspective: 'none',
    overflowX: 'visible', overflowY: 'visible',
  }) as unknown as CSSStyleDeclaration);
  document.body.innerHTML = '<main><h1>Checkout</h1><p>Order summary</p><p>Total $19.99</p><p id="target">Your order for Jane Doe (code K9X4M / purple-tiger-42 / AB12) renews at $19.99/mo</p><button>Place order</button></main>';
  const target = document.getElementById('target')!;
  vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 20, right: 200, bottom: 50, width: 190, height: 30 } as DOMRect);
  vi.spyOn(document.querySelector('main')!, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 300, bottom: 300, width: 300, height: 300 } as DOMRect);
  vi.spyOn(document.body, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 300, bottom: 300, width: 300, height: 300 } as DOMRect);
  vi.spyOn(document.documentElement, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 300, bottom: 300, width: 300, height: 300 } as DOMRect);
  try {
    const findings = detectRecurringCharges(document.body);
    expect(findings).toHaveLength(1);
    const { batch, eligibleFindings } = await buildLiveFindingBatchWithSources(findings, requestId);
    expect(batch.findings).toHaveLength(1);
    expect(batch.findings[0].screenedExcerpt).toBe('Recurring charge detected ($19.99 per month).');
    expect(JSON.stringify(batch)).not.toMatch(/Jane|Doe|K9X4M|purple-tiger-42|AB12|CUST-918273/i);
    const actions = createSourceActions(eligibleFindings, () => true);
    expect(actions.show(eligibleFindings[0].id)).toBe(true);
    expect(document.querySelector('[data-clearchoice-source-outline]')).not.toBeNull();
    actions.stop();
  } finally {
    getComputed.mockRestore();
    vi.restoreAllMocks();
    if (originalNav) Object.defineProperty(window, 'navigation', originalNav);
    else delete (window as { navigation?: unknown }).navigation;
  }
});

it('T04 #533 keeps raw SKU detector compatibility and legacy DTO decoding unchanged', async () => {
  const { hasSensitiveDisplayData, hasSensitiveEvidence } = await import('../core/sensitive');
  const { isFindingDto } = await import('../shared/finding-dto');
  const rawSku = detectRecurringCharges(Object.assign(document.createElement('div'), {
    innerHTML: '<section>Membership renews automatically every month for $5. SKU-xxxx 4242</section>',
  }));
  expect(rawSku).toHaveLength(1);
  expect(hasSensitiveDisplayData('K9mP4xR7vQ2nT8wL')).toBe(false);
  expect(hasSensitiveEvidence('K9mP4xR7vQ2nT8wL')).toBe(false);
  expect(hasSensitiveDisplayData('Annual-Plan-Blue')).toBe(false);
  expect(isFindingDto({
    version: 1,
    requestId,
    kind: 'recurring-charge',
    reason: 'price-cadence',
    screenedExcerpt: 'Membership $18 per month. K9mP4xR7vQ2nT8wL',
    opaqueFingerprint: '0'.repeat(64),
    ordinal: 1,
  })).toBe(true);
});
