import { describe, expect, it } from 'vitest';
import { buildFindingBatchWithSources } from '../content/candidates';
import { detectPreselectedAddons, detectRecurringCharges } from './detector';
import { groupCheckoutFindings } from './checkout-group';

describe('transient offer groups', () => {
  it('groups screened members of the same exclusive offer without merging equal-price offers', async () => {
    const root = document.createElement('div');
    root.innerHTML = '<div><input id="a" type="checkbox" checked aria-describedby="pa"><div><label for="a">VIP A</label><p id="pa">$5 per month</p></div></div><div><input id="b" type="checkbox" checked aria-describedby="pb"><div><label for="b">VIP B</label><p id="pb">$5 per month</p></div></div>';
    const selected = detectPreselectedAddons(root); const recurring = detectRecurringCharges(root);
    const all = [selected[0], recurring[0], selected[1], recurring[1]];
    const eligible = (await buildFindingBatchWithSources(all, 'group')).eligibleFindings;
    expect(groupCheckoutFindings(root, eligible)).toEqual([[0, 1], [2, 3]]);
    root.querySelector('p')!.textContent = '$9 per month';
    expect(() => groupCheckoutFindings(root, eligible)).toThrow();
  });
  it('rejects unscreened source and fabricated findings', () => {
    const root = document.createElement('div'); root.innerHTML = '<p>$5/month</p>';
    const raw = detectRecurringCharges(root);
    expect(raw).toHaveLength(1);
    expect(() => groupCheckoutFindings(root, raw)).toThrow();
    expect(() => groupCheckoutFindings(root, [{ ...raw[0], evidence: '$5 per month' }])).toThrow();
  });
});

it('retains every screened warning for one offer in input order', async () => {
  const root = document.createElement('div');
  root.innerHTML = '<div><input id="one" type="checkbox" checked aria-describedby="p-one p-two"><div><label for="one">VIP</label><p id="p-one">$7 per month</p><p id="p-two">Renews automatically every year.</p></div></div>';
  const all = [...detectPreselectedAddons(root), ...detectRecurringCharges(root)];
  expect(all).toHaveLength(3);
  const { eligibleFindings } = await buildFindingBatchWithSources(all, 'multi');
  expect(eligibleFindings).toHaveLength(3);
  expect(groupCheckoutFindings(root, eligibleFindings)).toEqual([[0, 1, 2]]);
});

it('keeps unrelated subscriptions under a shared parent separate', async () => {
  const root = document.createElement('main');
  root.innerHTML = '<p>Membership A $5 per month</p><p>Membership B $5 per month</p>';
  const { eligibleFindings } = await buildFindingBatchWithSources(detectRecurringCharges(root), 'separate');
  expect(groupCheckoutFindings(root, eligibleFindings)).toEqual([[0], [1]]);
  expect(() => groupCheckoutFindings(root, [eligibleFindings[0], eligibleFindings[0]])).toThrow();
  expect(() => groupCheckoutFindings(root, [...eligibleFindings].reverse())).toThrow();
});

it('does not group an unrelated price beside an explicitly described selection', async () => {
  const root = document.createElement('div');
  root.innerHTML = '<div><input type="checkbox" checked aria-describedby="own"><p id="own">$5 per month</p><p>Other offer $9 per month</p></div>';
  const all = [...detectPreselectedAddons(root), ...detectRecurringCharges(root)];
  const eligible = (await buildFindingBatchWithSources(all, 'separate')).eligibleFindings;
  expect(groupCheckoutFindings(root, eligible)).toEqual([[0, 1], [2]]);
});

it('separate live grouping accepts full-provenance slash members but preserves legacy refusal',async()=>{
 const {buildLiveFindingBatchWithSources}=await import('../content/candidates');const {groupLiveCheckoutFindings}=await import('./checkout-group');
 const root=document.createElement('div');root.innerHTML='<div><input id="live" type="checkbox" checked aria-describedby="live-price"><div><label for="live">VIP</label><p id="live-price">$5/month</p></div></div>';
 const raw=[...detectPreselectedAddons(root),...detectRecurringCharges(root)];const built=await buildLiveFindingBatchWithSources(raw,'live-group');expect(built.batch.findings).toHaveLength(2);expect(groupLiveCheckoutFindings(root,built.eligibleFindings,built.batch)).toEqual([[0,1]]);expect(()=>groupCheckoutFindings(root,built.eligibleFindings as typeof raw)).toThrow();
 root.querySelector('p')!.textContent='$9/month';expect(()=>groupLiveCheckoutFindings(root,built.eligibleFindings,built.batch)).toThrow();
});
