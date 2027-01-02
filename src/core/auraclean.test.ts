import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { buildFindingBatch } from '../content/candidates';
import { classifyCheckoutContext } from './context';
import { detectPreselectedAddons, detectRecurringCharges } from './detector';

// Supplied mock bytes are parsed inertly; no supplied scripts or network execute.
const supplied = readFileSync('fixtures/compatibility/auraclean-sanitized.html', 'utf8');
afterEach(() => { document.body.replaceChildren(); });
function mount(html: string) {
  document.body.innerHTML = html;
  document.body.insertAdjacentHTML('afterbegin', '<style>.hidden{display:none}.opacity-0{opacity:0}</style>');
  for (const input of document.querySelectorAll('input')) {
    Object.defineProperty(input, 'value', { get() { throw new Error('Input value must not be read'); } });
  }
  return document.body;
}
describe('AuraClean supplied mock regression (offline mounted DOM, not native consent)', () => {
  it('emits structured summaries for all 3 cohesive AuraClean notices through v3 screening', async () => {
    const { buildLiveFindingBatchWithSources } = await import('../content/candidates');
    const root = mount(supplied);
    expect(classifyCheckoutContext(root)).toBe('supported');
    const raw = detectRecurringCharges(root);
    expect(raw).toHaveLength(3);
    const { batch } = await buildLiveFindingBatchWithSources(raw, 'auraclean-live');
    expect(batch.findings).toHaveLength(3);
    expect(batch.findings.every(item => item.kind === 'recurring-charge')).toBe(true);
    expect(batch.findings.some(item => item.screenedExcerpt.includes('($29.99 per month)'))).toBe(true);
    expect(batch.findings.some(item => item.screenedExcerpt.includes('($19.99 per month)'))).toBe(true);
    expect(JSON.stringify(batch)).not.toMatch(/John|4242|example\.com|subscription box|file:|automatic monthly recurring charges|Billed at/i);
  });
  it('retains the safe automatic monthly recurring charges disclosure as a structured summary in v2', async () => {
    const root = mount(supplied);
    expect(classifyCheckoutContext(root)).toBe('supported');
    const batch = await buildFindingBatch(detectRecurringCharges(root), 'auraclean');
    expect(batch.findings).toHaveLength(1);
    expect(batch.findings[0].kind).toBe('recurring-charge');
    expect(batch.findings[0].screenedExcerpt).toBe('Subscription language detected ($19.99).');
    expect(JSON.stringify(batch)).not.toMatch(/John|4242|example.com|subscription box|file:|automatic monthly recurring charges/);
  });
  it('documents the separate slash-cadence privacy rejection without weakening it', async () => {
    const root = mount('<p>Billed at <span>$19.99/month</span> after a 7-day trial.</p>');
    const raw = detectRecurringCharges(root);
    expect(raw).toHaveLength(1);
    expect((await buildFindingBatch(raw, 'slash-control')).findings).toEqual([]);
  });
  it('withholds the implicit AuraClean selection while retaining full-source screening', async () => {
    const root = mount(supplied);
    const raw = detectPreselectedAddons(root);
    expect(supplied).toContain('$19.99/month');
    expect(raw).toEqual([]);
    expect((await buildFindingBatch(raw, 'aura-selection')).findings).toEqual([]);
  });
  it('keeps the educational modal and opaque toast out of findings', () => {
    const root = mount(supplied);
    const findings = detectRecurringCharges(root);
    expect(findings.some(item => item.evidence.includes('subscription box'))).toBe(false);
    expect(findings.some(item => item.evidence.includes('Just purchased'))).toBe(false);
  });
  it.each(['hidden', 'aria-hidden="true"', 'style="display:none"'])('rejects hidden recurring charges: %s', attribute => {
    const root = mount(`<div ${attribute}><p>Automatic monthly recurring charges of $19.99</p></div>`);
    expect(detectRecurringCharges(root)).toEqual([]);
  });
  it('rejects an entire sensitive static candidate', async () => {
    const root = mount('<p>Automatic monthly recurring charges of $19.99 private@example.test</p>');
    expect((await buildFindingBatch(detectRecurringCharges(root), 'sensitive')).findings).toEqual([]);
  });
  it('does not flag free, unchecked, or unrelated recurring prose as a paid selection', () => {
    const root = mount('<input type="checkbox" id="addon"><div><label for="addon">Free protection</label><p>Automatic monthly recurring charges of $19.99 for another product</p></div>');
    expect(detectPreselectedAddons(root)).toEqual([]);
  });
  it('keeps inline spans inside the AuraCare paragraph as one cohesive disclosure instead of bare fragments', () => {
    const root = mount(supplied);
    const findings = detectRecurringCharges(root);
    expect(findings).toHaveLength(3);
    expect(findings.some(item => item.evidence.trim() === '$19.99/month')).toBe(false);
    expect(findings.some(item => item.evidence.includes('$29.99/mo'))).toBe(true);
    expect(findings.some(item => item.evidence.includes('Billed at $19.99/month'))).toBe(true);
    expect(findings.some(item => item.evidence.includes('automatic monthly recurring charges'))).toBe(true);
  });
  it('withholds clean inline spans when their enclosing paragraph contains sensitive evidence', () => {
    const root = mount('<p>Billed at <span>$19.99/month</span> for private@example.test</p>');
    expect(detectRecurringCharges(root)).toEqual([]);
  });
  it('never launders a #757 withheld span through enclosing paragraph promotion', async () => {
    const { detectCheckoutScan } = await import('./detector');
    const root = mount(
      '<div class="offer">'
      + '<label><input type="checkbox" checked aria-describedby="ext-secret"> Add protection</label>'
      + '<p>Details: <span id="ext-secret">renews automatically at $19.99 per month</span></p>'
      + '</div>'
    );
    // Simulate a #757 external sensitive association by marking the span via selectedOffers with a sensitive label.
    root.querySelector('label')!.innerHTML = '<input type="checkbox" checked aria-describedby="ext-secret"> Add protection private@example.test';
    const scan = detectCheckoutScan(root);
    expect(scan.withheld.has(root.querySelector('#ext-secret')!)).toBe(true);
    expect(scan.findings.some(f => f.evidence.includes('Details:'))).toBe(false);
  });
  it('keeps sibling recurring offers in separate spans inside one paragraph distinct', () => {
    const root = mount(
      '<p><span>Plan A billed at $9.99 per month.</span> <span>Plan B billed at $19.99 per month.</span></p>'
    );
    const findings = detectRecurringCharges(root);
    expect(findings).toHaveLength(2);
    expect(findings.some(f => f.evidence.includes('Plan A'))).toBe(true);
    expect(findings.some(f => f.evidence.includes('Plan B'))).toBe(true);
  });
  it('does not drop a clean recurring span when the enclosing paragraph also holds an unrelated URL', () => {
    const root = mount(
      '<p>See https://terms.example/billing for details. <span>Billed at $19.99 per month.</span></p>'
    );
    const findings = detectRecurringCharges(root);
    expect(findings.some(f => f.evidence.includes('$19.99 per month'))).toBe(true);
  });
});
