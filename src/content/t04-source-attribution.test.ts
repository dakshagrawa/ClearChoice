import { expect, it } from 'vitest';
import { detectPreselectedAddons, detectRecurringCharges } from '../core/detector';
import { findingSourceElements } from '../core/source-provenance';
import { buildFindingBatchWithSources, buildLiveFindingBatchWithSources } from './candidates';

it('uses exact natural shared elements while retaining disjoint identical text', async () => {
  const root = document.createElement('div');
  root.innerHTML = '<div><input type="checkbox" checked aria-labelledby="name" aria-describedby="price"><span id="name">Access token:</span><span id="price">SyntheticMqxZt $8 per month</span></div><p id="ordinary">SyntheticMqxZt $8 per month</p>';
  document.body.append(root);
  try {
    Object.defineProperty(root.querySelector('input')!, 'value', { get() { throw new Error('form value read'); } });
    const before = root.innerHTML;
    const addon = detectPreselectedAddons(root);
    const recurring = detectRecurringCharges(root);
    expect(addon).toHaveLength(1);
    expect(recurring).toHaveLength(2);
    const price = root.querySelector('#price')!, ordinary = root.querySelector('#ordinary')!;
    expect(findingSourceElements(addon[0])).toEqual([root.querySelector('#name'), price]);
    const linked = recurring.find(f => findingSourceElements(f)?.[0] === price);
    const disjoint = recurring.find(f => findingSourceElements(f)?.[0] === ordinary);
    expect(linked).toBeDefined(); expect(disjoint).toBeDefined();
    const all = [...recurring, ...addon];
    const v2 = await buildFindingBatchWithSources(all, 'test');
    const v3 = await buildLiveFindingBatchWithSources(all, 'test');
    expect(v2.eligibleFindings).toEqual([disjoint]);
    expect(v3.eligibleFindings).toEqual([disjoint]);
    expect(root.innerHTML).toBe(before);
  } finally { root.remove(); }
});
