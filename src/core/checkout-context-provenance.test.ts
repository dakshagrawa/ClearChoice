// @vitest-environment jsdom
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assessCheckoutContext } from './context';
function assess(html: string) { document.body.innerHTML = html; return assessCheckoutContext(document.body); }
describe('per-action evidence provenance and form ownership', () => {
  it.each([
    '<main><p id="label">Pay now — total</p><span role="button" aria-labelledby="label"></span></main>',
    '<main><span id="a">Pay now</span><span id="b">order total</span><span role="button" aria-labelledby="a b"></span></main>',
    '<main><div id="label">Pay now <p>Order summary $20</p></div><span role="button" aria-labelledby="label"></span></main>',
    '<main><h1 id="label">Checkout Pay now</h1><p>Order summary</p><button disabled aria-labelledby="label"></button></main>',
    '<main><p id="label">Pay now total $20</p><p>Order summary</p><form><button disabled aria-labelledby="label"></button></form></main>',
  ])('does not reuse action label sources as transaction evidence: %s', html => expect(assess(html).status).not.toBe('supported'));
  it('rejects a referenced container with sensitive nested static text', () => {
    expect(assess('<main><p>Order summary $20</p><div id=label>Pay now<p>person@example.com</p></div><span role=button aria-labelledby=label></span></main>').status).not.toBe('supported');
  });
  it('accepts an independent summary with a multi-reference action label', () => {
    expect(assess('<main><p>Order summary $20</p><span id="a">Pay</span><span id="b">now</span><span role="button" aria-labelledby="a b"></span></main>').status).toBe('supported');
  });
  it('keeps provenance per action rather than suppressing summary globally', () => {
    expect(assess('<main><p id="label">Pay now — order summary $20</p><span role="button" aria-labelledby="label"></span><button>Place order</button></main>').status).toBe('supported');
  });
  it('does not use an unrelated form for a disabled action', () => {
    expect(assess('<main><h1>Newsletter</h1><p>Order summary: subtotal $24</p><form><label>Email <input></label></form><button disabled>Place order</button></main>').status).not.toBe('supported');
  });
  it('accepts a disabled action inside a form adjacent to its summary', () => {
    expect(assess('<main><aside>Order summary: subtotal $24</aside><form><button disabled>Place order</button></form></main>').status).toBe('supported');
  });
  it('accepts native in-root external form association', () => {
    expect(assess('<main><p>Order summary: subtotal $24</p><form id="checkout"></form><button form="checkout" disabled>Place order</button></main>').status).toBe('supported');
  });
  it.each([
    '<main><p>Order summary: subtotal $24</p><form id="other"></form><button form="missing" disabled>Place order</button></main>',
    '<main><p>Order summary: subtotal $24</p><section><h2>Newsletter</h2><form id="news"></form></section><button form="news" disabled>Place order</button></main>',
    '<main><p>Order summary: subtotal $24</p><form id="same"></form><form id="same"></form><button form="same" disabled>Place order</button></main>',
    '<main><p>Order summary: subtotal $24</p><form id="checkout"></form><span role="button" form="checkout" aria-disabled="true">Pay now</span></main>',
    '<main><p>Order summary: subtotal $24</p><form></form><fieldset disabled><button>Place order</button></fieldset></main>',
  ])('rejects absent or ambiguous form ownership: %s', html => expect(assess(html).status).not.toBe('supported'));
  it('keeps many referenced-action checks within the global work budget', () => {
    const run = (count: number) => assess(`<main><div id=label>Pay now${'<p>Order summary $20</p>'.repeat(16)}</div>${'<span role=button aria-labelledby=label></span>'.repeat(count)}</main>`);
    const small = run(50);
    const large = run(100);
    writeFileSync('qa/recognition/provenance-work-evidence.json', `${JSON.stringify({ small: small.operations, large: large.operations, smallStatus: small.status, largeStatus: large.status }, null, 2)}\n`);
    expect(small.status).not.toBe('supported');
    expect(large.status).not.toBe('supported');
    expect(large.operations).toBeLessThanOrEqual(small.operations * 3);
    expect(large.operations).toBeLessThanOrEqual(100000);
  });
  it('rejects an external form outside the assessment root', () => {
    document.body.innerHTML = '<form id=outside></form><main><p>Order summary $24</p><button form=outside disabled>Place order</button></main>';
    expect(assessCheckoutContext(document.querySelector('main')!).status).not.toBe('supported');
  });
  it('accepts a role action within its enclosing checkout form', () => {
    expect(assess('<main><p>Order summary $24</p><form><span role=button aria-disabled=true>Pay now</span></form></main>').status).toBe('supported');
  });
  it('accepts a disabled fieldset inside the checkout form', () => {
    expect(assess('<main><p>Order summary: subtotal $24</p><form><fieldset disabled><button>Place order</button></fieldset></form></main>').status).toBe('supported');
  });
});
