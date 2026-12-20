import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { buildFindingBatchWithSources } from '../content/candidates';
import { groupCheckoutFindings } from './checkout-group';
import { classifyCheckoutContext } from './context';
import { detectCheckoutScan } from './detector';

const fixture = readFileSync('fixtures/same-price-distinct-offers.html', 'utf8');

afterEach(() => {
  document.body.replaceChildren();
});

describe('same-price-distinct-offers synthetic fixture', () => {
  it('keeps distinct $19.99/mo offers separate while grouping the linked warranty add-on and recurring clause', async () => {
    document.body.innerHTML = fixture;
    expect(classifyCheckoutContext(document.body)).toBe('supported');
    const detected = detectCheckoutScan(document.body);
    const recurring = detected.findings.filter((f) => f.kind === 'recurring-charge');
    const addons = detected.findings.filter((f) => f.kind === 'preselected-addon');
    expect(recurring).toHaveLength(3);
    expect(addons).toHaveLength(1);

    const device = recurring.find((f) => f.evidence.includes('Device Protection Plan'));
    const vip = recurring.find((f) => f.evidence.includes('VIP Rewards Membership'));
    const warrantyTerms = recurring.find((f) => f.evidence.includes('Priority Warranty'));
    expect(device?.evidence).toContain('$19.99 per month');
    expect(device?.evidence).toContain('Renews automatically every month');
    expect(vip?.evidence).toContain('$19.99 per month');
    expect(warrantyTerms?.evidence).toContain('$9.99 per month');

    const ordered = [device!, vip!, addons[0], warrantyTerms!];
    const { eligibleFindings } = await buildFindingBatchWithSources(ordered, 'same-price-fixture');
    const groups = groupCheckoutFindings(document.body, eligibleFindings);
    expect(groups).toEqual([[0], [1], [2, 3]]);
    expect(groups[2].map((index) => eligibleFindings[index].kind).sort()).toEqual(['preselected-addon', 'recurring-charge']);
  });
});
