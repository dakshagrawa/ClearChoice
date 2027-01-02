import { expect, it, vi } from 'vitest';
import { buildFindingBatch } from '../content/candidates';
import { detectPreselectedAddons, detectRecurringCharges } from './detector';
import { billingReason } from './checkout-billing';
import { indexCheckout } from './checkout-selection-index';

it.each([
  '<input type="checkbox" checked aria-describedby="p"><input type="checkbox" aria-describedby="p"><span id="p">$9 per month</span>',
  '<div><input id="x" type="checkbox" checked><label for="x">Offers</label><p>Plan A 5 USD per month</p><p>Plan B 9 USD per month</p></div>',
  '<div><input id="x" type="checkbox" checked><label for="x">Newsletter</label><p>Other offer $9 per month</p></div>',
  '<div><input id="x" type="checkbox" checked><label for="x">Updates</label><p>Separate plan 8 EUR per month</p></div>',
  '<input type="checkbox" checked aria-labelledby="p"><input type="checkbox" aria-describedby="p"><span id="p">Premium $9 per month</span>',
])('does not screen borrowed offer: %s', async html => {
  const root = document.createElement('div'); root.innerHTML = html;
  expect((await buildFindingBatch(detectPreselectedAddons(root), 'review')).findings).toEqual([]);
});
it.each(['No recurring charges during trial, then $9 per month', 'No charge today, then $9 per month', 'Not charged today, then €2,50 per month', 'Never renew during trial; then $9 per month'])('retains later positive clause: %s', text => {
  expect(billingReason(text)?.reason).toBe('price-cadence');
});
it.each(['Not billed $9 per month', 'Not charged $9 per month', 'Never renew at $9 per month', 'No charge for $9 per month', 'No charge today, then $1.234 per month'])('rejects negated or imprecise price: %s', text => {
  expect(billingReason(text)).toBeNull();
});
it('bounds repeated sibling and duplicate-ID work', () => {
  for (const count of [500, 1000, 2000]) {
    const root = document.createElement('div'); root.innerHTML = '<p>$9 per month</p>'.repeat(count);
    let copied = 0;
    const original = Array.prototype.filter;
    const spy = vi.spyOn(Array.prototype, 'filter').mockImplementation(function(this: unknown[], callback: (value: unknown, index: number, array: unknown[]) => unknown, thisArg?: unknown) {
      copied += this.length; return original.call(this, callback, thisArg);
    });
    try {
      expect(indexCheckout(root).valid).toBe(true);
      expect(detectRecurringCharges(root)).toHaveLength(count);
    } finally { spy.mockRestore(); }
    expect(copied).toBeLessThan(count * 100);
    const duplicates = document.createElement('div'); duplicates.innerHTML = '<span id="same"></span>'.repeat(count);
    const indexed = indexCheckout(duplicates);
    expect(indexed.valid).toBe(true);
    expect(indexed.ids.get('same')).toHaveLength(2);
    console.log(`operation evidence: siblings=${count}, filtered-elements=${copied}, duplicate-id-retained=${indexed.ids.get('same')?.length}`);
  }
});


it.each([
  '<p>When this box is checked, receive email updates.</p><p>Separate plan $9 per month.</p>',
  '<div><p>When this box is checked, receive email updates.</p><p>Separate plan $9 per month.</p></div>',
  '<div><span>When this box is checked, receive email updates.</span><span>Separate plan $9 per month.</span></div>',
  '<p>When this box is checked, receive email updates. Separate plan $9 per month.</p>',
  '<p>Separate plan $9 per month.</p><p>When this box is checked, receive email updates.</p>',
])('does not screen separate assertions as selected: %s', async description => {
  const root = document.createElement('div');
  root.innerHTML = `<div><input id="x" type="checkbox" checked><label for="x">Newsletter</label>${description}</div>`;
  expect((await buildFindingBatch(detectPreselectedAddons(root), 'review')).findings).toEqual([]);
});
it('withholds an atomic prose reference without structural association', async () => {
  const root = document.createElement('div');
  root.innerHTML = '<div><input id="x" type="checkbox" checked><label for="x">Option</label><p>When this box is checked, pay $9 per month.</p></div>';
  expect((await buildFindingBatch(detectPreselectedAddons(root), 'review')).findings).toEqual([]);
});
it('screens an exclusively referenced ARIA price', async () => {
  const root = document.createElement('div');
  root.innerHTML = '<div><input id="x" type="checkbox" checked aria-describedby="price"><label for="x">Option</label><p id="price">$9 per month</p></div>';
  expect((await buildFindingBatch(detectPreselectedAddons(root), 'review')).findings).toHaveLength(1);
});
it.each(['No charge today, $9 per month thereafter', 'No charge today, €2,50 per month thereafter'])('recognizes explicit later charge after comma: %s', async text => {
  expect(billingReason(text)?.reason).toBe('price-cadence');
  const root = document.createElement('div'); root.innerHTML = `<p>${text}</p>`;
  expect((await buildFindingBatch(detectRecurringCharges(root), 'review')).findings).toHaveLength(1);
});
it.each(['Not billed $9 per month', 'No charge of $9 per month', 'No charge today, $9 per month', 'Not billed today, $9 per month'])('keeps governing negatives without later transition: %s', text => {
  expect(billingReason(text)).toBeNull();
});
