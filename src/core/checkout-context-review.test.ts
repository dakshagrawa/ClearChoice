// @vitest-environment jsdom
import { writeFileSync } from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';
const workEvidence: Array<{ matching: boolean; small: number; large: number; contains: number }> = [];
afterAll(() => writeFileSync('qa/recognition/work-evidence.json', `${JSON.stringify(workEvidence, null, 2)}\n`));
import { assessCheckoutContext } from './context';

function assess(markup: string) {
  document.body.innerHTML = markup;
  return assessCheckoutContext(document.body);
}
describe('independent review regressions', () => {
  it.each([
    '<main><button>Pay now — total</button></main>',
    '<main><section><h2>Order summary tutorial</h2><p>How to read your bill</p></section><section><h2>Products</h2><button>Buy now</button></section></main>',
    '<main><button disabled>Place order</button></main>',
    '<main><div><h2>Order summary tutorial</h2><p>Subtotal $20</p></div><div><h2>Products</h2><button>Buy now</button></div></main>',
    '<main><section><h2>Order summary tutorial</h2><p>Subtotal $20</p></section><section><h2>Products</h2><button disabled>Buy now</button></section></main>',
  ])('does not combine unrelated or self evidence: %s', html => expect(assess(html).status).not.toBe('supported'));
  it('accepts a coherent checkout containing an aside and sibling form', () => {
    expect(assess('<main><h1>Secure checkout</h1><aside>Order summary Subtotal $24</aside><form><button>Complete order</button></form></main>').status).toBe('supported');
  });
  it.each([
    '<button disabled>Place order</button>',
    '<button aria-disabled="true">Place order</button>',
    '<fieldset disabled><button>Place order</button></fieldset>',
  ])('accepts a disabled action with independent checkout structure: %s', action => {
    expect(assess(`<main><h1>Checkout</h1><form><label>Email <input required type=email></label><p>Order summary: subtotal $24</p>${action}</form></main>`).status).toBe('supported');
  });
  it.each([
    '<main><p>Order summary $20</p><span role="button">Pay now</span></main>',
    '<main><p>Order summary $20</p><span id="pay">Pay now</span><span role="button" aria-labelledby="pay"></span></main>',
    '<main><p><span>Order</span><span>summary</span> $20</p><button><span>Place</span><span>order</span></button></main>',
    '<main><h1>Check<span>out</span></h1><p>Order summary $20</p><button>Place order</button></main>',
  ])('handles safe accessible and split labels: %s', html => expect(assess(html).status).toBe('supported'));
  it.each([
    '<main><p>Order summary $20</p><span id="pay" hidden>Pay now</span><span role="button" aria-labelledby="pay"></span></main>',
    '<main><p>Order summary $20</p><span id="pay" contenteditable>Pay now</span><span role="button" aria-labelledby="pay"></span></main>',
    '<main><p>Order summary $20</p><span id="pay">Pay now person@example.com</span><span role="button" aria-labelledby="pay"></span></main>',
  ])('rejects unsafe label references: %s', html => expect(assess(html).status).not.toBe('supported'));
  it('rejects a label reference outside the assessment root', () => {
    document.body.innerHTML = '<span id=external>Pay now</span><main><p>Order summary $20</p><span role=button aria-labelledby=external></span></main>';
    expect(assessCheckoutContext(document.querySelector('main')!).status).not.toBe('supported');
  });
  it('prunes large hidden subtrees before a checkout', () => {
    expect(assess(`<div hidden>${'<i>x</i>'.repeat(2100)}</div><main><p>Order summary $20</p><button>Place order</button></main>`).status).toBe('supported');
  });
  it('returns limit when aggregation work is exhausted', () => {
    const result = assess(`<main>${'<span>'.repeat(70)}${'x'.repeat(1600)}${'</span>'.repeat(70)}</main>`);
    expect(result.reason).toBe('limit');
    expect(result.operations).toBe(100000);
  });
  it.each([false, true])('bounds work linearly for many buttons and summaries (matching=%s)', matching => {
    const spy = vi.spyOn(Element.prototype, 'contains');
    try {
      const run = (count: number) => assess(`<main>${(matching ? '<p>Order summary $20</p><button>Pay now</button>' : '<p>ordinary</p><button>View item</button>').repeat(count)}</main>`);
      const small = run(100) as ReturnType<typeof assessCheckoutContext> & { operations: number };
      const large = run(200) as ReturnType<typeof assessCheckoutContext> & { operations: number };
      workEvidence.push({ matching, small: small.operations, large: large.operations, contains: spy.mock.calls.length });
      expect(spy.mock.calls.length).toBeLessThan(1000);
      expect(large.operations).toBeLessThanOrEqual(small.operations * 3);
      expect(large.operations).toBeGreaterThan(0);
    } finally { spy.mockRestore(); }
  });
});
