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
    const { eligibleFindings, batch } = await buildFindingBatchWithSources(ordered, 'same-price-fixture');
    expect(batch.findings.map((f) => f.screenedExcerpt)).toEqual([
      'Recurring charge detected ($19.99 per month).',
      'Recurring charge detected ($19.99 per month).',
      'Preselected paid option detected ($9.99).',
      'Recurring charge detected ($9.99 per month).',
    ]);
    const groups = groupCheckoutFindings(document.body, eligibleFindings);
    expect(groups).toEqual([[0], [1], [2, 3]]);
    expect(groups[2].map((index) => eligibleFindings[index].kind).sort()).toEqual(['preselected-addon', 'recurring-charge']);
  });

  it('produces 6 live notices with 1 grouped offer card and distinct highlight targets for identical $19.99/mo summaries', async () => {
    const { vi } = await import('vitest');
    const { observeCheckout } = await import('../content/observations');
    const { buildLiveFindingBatchWithSources } = await import('../content/candidates');
    const { groupLiveCheckoutFindings } = await import('./checkout-group');
    const { findingSourceElements } = await import('./source-provenance');
    const originalStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      const style = originalStyle(el);
      if (pseudo) return { content: 'none' } as CSSStyleDeclaration;
      return new Proxy(style, { get(target, property) {
        if (property === 'getPropertyValue') return (name: string) => name === '-webkit-text-fill-color' ? 'rgb(0, 0, 0)' : name === '-webkit-text-stroke-width' ? '0px' : target.getPropertyValue(name);
        if (property === 'color') return 'rgb(0, 0, 0)';
        if (property === 'fontSize') return '16px';
        if (property === 'textShadow') return 'none';
        if (property === 'visibility') return 'visible';
        if (property === 'opacity') return '1';
        if (['clipPath', 'filter', 'maskImage', 'transform', 'perspective'].includes(String(property))) return 'none';
        if (['overflowX', 'overflowY'].includes(String(property))) return 'visible';
        if (property === 'content') return 'none';
        if (property === 'clip') return 'auto';
        return Reflect.get(target, property, target);
      } });
    });
    const boxes = new Map<Element, DOMRect>();
    const box = (el: Element): DOMRect => {
      if (!boxes.has(el)) { const top = 10 + boxes.size * 24; boxes.set(el, { x: 10, y: top, left: 10, top, right: 110, bottom: top + 20, width: 100, height: 20, toJSON() {} } as DOMRect); }
      return boxes.get(el)!;
    };
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function(this: Element) { return box(this); });
    vi.spyOn(document, 'createRange').mockImplementation(() => { let target: Element; return { selectNodeContents(node: Node) { target = node.parentElement!; }, getClientRects() { return [box(target)]; } } as unknown as Range; });
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: (x: number, y: number) => { for (const [el, r] of boxes) if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return el; return null; } });
    vi.spyOn(window.performance, 'now').mockReturnValue(0);
    try {
      document.body.innerHTML = fixture;
      const detected = detectCheckoutScan(document.body);
      const observed = await observeCheckout(document.body);
      const all = [...detected.findings, ...observed].sort((left, right) => {
        const a = findingSourceElements(left)?.[0], b = findingSourceElements(right)?.[0];
        if (!a || !b || a === b) return left.id.localeCompare(right.id);
        return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
      });
      expect(all).toHaveLength(6);
      const { batch, eligibleFindings } = await buildLiveFindingBatchWithSources(all, 'same-price-live');
      expect(batch.findings).toHaveLength(6);
      const samePrice = eligibleFindings
        .map((finding, index) => ({ finding, summary: batch.findings[index].screenedExcerpt }))
        .filter((entry) => entry.summary === 'Recurring charge detected ($19.99 per month).');
      expect(samePrice).toHaveLength(2);
      expect(samePrice[0].finding.id).not.toBe(samePrice[1].finding.id);
      expect(findingSourceElements(samePrice[0].finding)?.[0]).not.toBe(findingSourceElements(samePrice[1].finding)?.[0]);
      expect(JSON.stringify(batch)).not.toMatch(/Device Protection Plan|VIP Rewards Membership|Priority Warranty/);
      const groups = groupLiveCheckoutFindings(document.body, eligibleFindings, batch);
      expect(groups.filter((group) => group.length > 1)).toHaveLength(1);
      expect(groups.find((group) => group.length > 1)?.map((i) => eligibleFindings[i].kind).sort())
        .toEqual(['preselected-addon', 'recurring-charge']);
    } finally {
      vi.restoreAllMocks();
      delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    }
  });
});
