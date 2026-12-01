// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { assessCheckoutContext, classifyCheckoutContext } from './context';

function assess(html: string) {
  document.body.innerHTML = html;
  return assessCheckoutContext(document.body);
}
describe('structural checkout assessment', () => {
  it.each([
    '<main><p>Items $20; total $24</p><button>Buy securely</button></main>',
    '<main><nav>Account settings</nav><p>Order summary total $20</p><button>Pay now</button></main>',
    '<main><p>Order <b>summary</b></p><button>Place <b>order</b></button></main>',
    '<article><section><p>Order summary total $20</p><button>Place order</button></section></article>',
    '<main><aside>Subtotal $64</aside><form><button>Complete secure order</button></form></main>',
  ])('recognizes local actionable transaction %s', (html) => expect(assess(html).status).toBe('supported'));
  it('treats one overlapping phrase as uncertain and maps it conservatively', () => {
    expect(assess('<main>Order total</main>').status).toBe('uncertain');
    expect(classifyCheckoutContext(document.body)).toBe('unsupported');
  });
  it.each([
    '<article>Order summary and place order are examples.</article>',
    '<main>Product details <button>View item</button></main>',
    '<main>Pricing comparison <button>Learn more</button></main>',
    '<main>Account settings <button>Save preferences</button></main>',
    '<main><p>Order summary</p><button disabled>Place order</button></main>',
    '<main hidden><p>Order summary</p><button>Place order</button></main>',
    '<main contenteditable="false"><p>Order summary</p><button>Place order</button></main>',
    '<main data-clearchoice-panel><p>Order summary</p><button>Place order</button></main>',
    '<main><p>Order summary person@example.com</p><button>Place order</button></main>',
    '<article><blockquote><p>Order summary $20</p><button>Place order</button></blockquote></article>',
  ])('does not support non-transaction or excluded content %s', (html) => expect(assess(html).status).not.toBe('supported'));
  it('never reads input values and returns only bounded diagnostics', () => {
    document.body.innerHTML = '<main><p>Order summary</p><input type=submit aria-label="Pay now"></main>';
    Object.defineProperty(document.querySelector('input')!, 'value', { get() { throw new Error('value read'); } });
    expect(assessCheckoutContext(document.body).status).toBe('supported');
    expect(JSON.stringify(assessCheckoutContext(document.body))).not.toContain('Order summary');
  });
  it('treats declared non-English as uncertain', () => {
    expect(assess('<main lang=fr><p>Order summary</p><button>Pay now</button></main>').status).not.toBe('supported');
  });
  it('returns uncertainty when the traversal budget is exhausted', () => {
    expect(assess(`<main>${'<i>x</i>'.repeat(4100)}</main>`).reason).toBe('limit');
  });
});
