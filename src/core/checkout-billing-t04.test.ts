import { expect, it } from 'vitest';
import { detectRecurringCharges } from './detector';
import { buildFindingBatch } from '../content/candidates';

it('recognizes an explicitly disclosed monthly charge abbreviated as /mo', () => {
  const root = document.createElement('div');
  root.innerHTML = '<p>VIP Club Trial (First 14 days free, then $29.99/mo)</p>';
  expect(detectRecurringCharges(root).some(finding => finding.reason === 'price-cadence')).toBe(true);
});

it.each([
  ['Billed at $9 per month', 'price-cadence'],
  ['Free trial then $9/mo', 'price-cadence'],
  ['Renews automatically every year', 'renewal-language'],
  ['Billed every week', 'renewal-language'],
  ['Billed at €2,50 per month', 'price-cadence'],
  ['Billed at 2.50 USD per month', 'price-cadence'],
])('recognizes literal billing: %s', (source, reason) => {
  const root = document.createElement('div'); root.textContent = source;
  expect(detectRecurringCharges(root)[0]?.reason).toBe(reason);
});
it.each(['No recurring charges of $5 per month', 'No charge for this subscription', 'Free subscription', '$0 per month', '$1.234 per month', '$1,234 per month'])('abstains from zero, negated or ambiguous cadence: %s', source => {
  const root = document.createElement('div'); root.textContent = source;
  expect(detectRecurringCharges(root)).toEqual([]);
});
it('retains a later paid clause following a negation', () => {
  const root = document.createElement('div'); root.textContent = 'No recurring charges during trial. Then $9 per month.';
  expect(detectRecurringCharges(root)[0]?.reason).toBe('price-cadence');
});

it.each(['Subscription $0 per month', 'Not billed monthly', 'Billed monthly at no cost'])('rejects literal zero or negated billing: %s', source => {
  const root = document.createElement('div'); root.textContent = source;
  expect(detectRecurringCharges(root)).toEqual([]);
});

it.each(['$9/mo', '$9/month'])('withholds the complete slash-cadence source after a raw hit: %s', async source => {
  const root = document.createElement('div'); root.textContent = source;
  const raw = detectRecurringCharges(root);
  expect(raw).toHaveLength(1);
  expect(raw[0].evidence).toBe(source);
  expect((await buildFindingBatch(raw, 'billing-screen')).findings).toEqual([]);
});
it('accepts an unchanged prose cadence through real screening', async () => {
  const root = document.createElement('div'); root.textContent = '$9 per month';
  const raw = detectRecurringCharges(root);
  expect((await buildFindingBatch(raw, 'billing-screen')).findings).toHaveLength(1);
});
