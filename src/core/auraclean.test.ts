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
  it('retains the safe automatic monthly recurring charges disclosure through screening', async () => {
    const root = mount(supplied);
    expect(classifyCheckoutContext(root)).toBe('supported');
    const batch = await buildFindingBatch(detectRecurringCharges(root), 'auraclean');
    expect(batch.findings.some(item => item.screenedExcerpt.includes('automatic monthly recurring charges'))).toBe(true);
    expect(batch.findings.every(item => item.kind === 'recurring-charge')).toBe(true);
    expect(JSON.stringify(batch)).not.toMatch(/John|4242|example.com|subscription box|file:/);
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
});
