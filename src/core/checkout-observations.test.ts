import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { detectCheckoutObservations, getCheckoutObservationProvenance } from './checkout-observations';

beforeEach(() => {
    const original = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      // jsdom has no pseudo-style implementation; model it without calling that API.
      const style = original(el);
      if (pseudo) return { content: el.getAttribute('data-pseudo-content') ?? 'none' } as CSSStyleDeclaration;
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
    // Model distinct text rectangles and exact hit targets for every cue/source.
    // No real layout or pseudo implementation is available in jsdom.
    const boxes = new Map<Element, DOMRect>();
    const box = (el: Element): DOMRect => {
      if (!boxes.has(el)) { const top = 10 + boxes.size * 24; boxes.set(el, { x: 10, y: top, left: 10, top, right: 110, bottom: top + 20, width: 100, height: 20, toJSON() {} } as DOMRect); }
      return boxes.get(el)!;
    };
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function(this: Element) { return box(this); });
    vi.spyOn(document, 'createRange').mockImplementation(() => {
      let target: Element;
      return { selectNodeContents(node: Node) { target = node.parentElement!; }, getClientRects() { const r = box(target); return target.hasAttribute('data-multiline') ? [{ ...r, height: 8, bottom: r.top + 8 }, { ...r, height: 8, top: r.top + 12 }] : [r]; } } as unknown as Range;
    });
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: (x: number, y: number) => {
      for (const [el, r] of boxes) if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return el.hasAttribute('data-occluded') ? document.body : el;
      return null;
    } });
});
afterEach(() => { vi.restoreAllMocks(); delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint; document.body.innerHTML = ''; });

describe('checkout observations', () => {
  it('returns a complete local source for a self-scoped fee in a supported form', async () => {
    // This is a semantics/provenance assertion, not a wall-clock performance test.
    vi.spyOn(window.performance, 'now').mockReturnValue(0);
    document.body.innerHTML = '<form><p>Order total $20</p><p>A service fee applies to this order.</p><button>Place order</button></form>';
    const form = document.querySelector('form')!;
    const result = await detectCheckoutObservations(form);
    expect(result).toEqual([{ kind: 'disclosed-fee', reason: 'stated-additional-fee', evidence: 'A service fee applies to this order.' }]);
    expect(getCheckoutObservationProvenance(result[0])).toEqual([{ element: form.children[1], source: 'A service fee applies to this order.' }]);
  });
});

it('abstains immediately for an aborted signal without reading field values', async () => {
  document.body.innerHTML = '<form><input><p>Order total $20</p><button>Place order</button></form>';
  const getter = vi.spyOn(HTMLInputElement.prototype, 'value', 'get').mockImplementation(() => { throw new Error('field value read'); });
  const controller = new AbortController(); controller.abort();
  expect(await detectCheckoutObservations(document.documentElement, controller.signal)).toEqual([]);
  expect(getter).not.toHaveBeenCalled(); getter.mockRestore();
});

function feeForm(override = ''): HTMLFormElement {
  document.body.innerHTML = `<form id="checkout"><p>Order total $20</p><p>A service fee applies to this order.</p><button ${override}>Place order</button></form>`;
  return document.querySelector('form')!;
}
it.each([299, 300, 301])('enforces the 300ms checkout deadline at %ims', async elapsed => {
  vi.spyOn(window.performance, 'now').mockReturnValueOnce(0).mockReturnValue(elapsed);
  const result = await detectCheckoutObservations(feeForm());
  if (elapsed < 300) {
    expect(result).toEqual([{ kind: 'disclosed-fee', reason: 'stated-additional-fee', evidence: 'A service fee applies to this order.' }]);
  } else {
    expect(result).toEqual([]);
  }
});

it.each(['form="missing"', 'form="foreign"'])('rejects a checkout action with override %s', async override => {
  const form = feeForm(override);
  if (override.includes('foreign')) {
    const foreign = document.createElement('form'); foreign.id = 'foreign';
    // Detached native owners cannot be borrowed either: insert it for exact native state.
    document.body.append(foreign);
    expect(form.querySelector('button')!.form).toBe(foreign);
    foreign.remove();
  }
  expect(form.querySelector('button')!.form).toBeNull();
  expect(await detectCheckoutObservations(form)).toEqual([]);
});
it('rechecks native action ownership after the await', async () => {
  const form = feeForm();
  const result = detectCheckoutObservations(form);
  form.querySelector('button')!.setAttribute('form', 'missing');
  expect(await result).toEqual([]);
});
it('accepts an explicit matching native owner', async () => {
  const form = feeForm('form="checkout"');
  expect(form.querySelector('button')!.form).toBe(form);
  expect((await detectCheckoutObservations(form))[0]?.kind).toBe('disclosed-fee');
});
it('rejects generated pseudo text while keeping the explicit pseudo-style check', async () => {
  const form = feeForm();
  form.children[1].setAttribute('data-pseudo-content', '"generated"');
  expect(await detectCheckoutObservations(form)).toEqual([]);
});

it('observes all three literal clauses in the explicit nonform transaction section', async () => {
  const source = 'Cancellation requires contacting support. Service fee $3. Offer ends today.';
  document.body.innerHTML = `<main><h1>Checkout</h1><section><h2>Order summary</h2><p>Subtotal $20</p><p data-source>${source}</p><button>Place order</button></section></main>`;
  const result = await detectCheckoutObservations(document.documentElement);
  expect(result.map(o => o.kind)).toEqual(['cancellation-restriction', 'disclosed-fee', 'deadline-countdown-message']);
  for (const observation of result) expect(getCheckoutObservationProvenance(observation)).toEqual([{ element: document.querySelector('[data-source]'), source }]);
});
it.each(['two-offers', 'borrowed-summary', 'foreign-action', 'report', 'unsafe-tail', 'negated-fee'])('denies nonform association/privacy ambiguity: %s', async name => {
  const source = name === 'unsafe-tail' ? 'Offer ends today. person@example.com' : name === 'negated-fee' ? 'Cancellation requires contacting support. No service fee applies.' : 'Service fee $3.';
  const cues = '<h2>Order summary</h2><p>Subtotal $20</p>';
  const button = `<button ${name === 'foreign-action' ? 'form="foreign"' : ''}>Place order</button>`;
  document.body.innerHTML = `<main>${name === 'borrowed-summary' ? cues : ''}<section ${name === 'report' ? 'class="report"' : ''}>${name === 'borrowed-summary' ? '' : cues}<p data-source>${source}</p>${button}</section>${name === 'two-offers' ? `<section>${cues}${button}</section>` : ''}${name === 'foreign-action' ? '<form id="foreign"></form>' : ''}</main>`;
  expect(await detectCheckoutObservations(document.documentElement)).toEqual([]);
});

it('denies two native purchase actions sharing an explicit region', async () => {
  document.body.innerHTML = '<section><h2>Order summary</h2><p>Subtotal $20</p><p data-source>Service fee $3.</p><div><button>Place order</button></div><div><button>Place order</button></div></section>';
  expect(await detectCheckoutObservations(document.documentElement)).toEqual([]);
});

it.each(['summary-and-amount', 'amount', 'action'])('denies an occluded actual admission cue: %s', async cue => {
  document.body.innerHTML = '<section><h2>Order summary</h2><p id="amount">Subtotal $20</p><p>Service fee $3.</p><button>Place order</button></section>';
  if (cue === 'summary-and-amount') document.querySelector('h2')!.setAttribute('data-occluded', '');
  document.querySelector(cue === 'action' ? 'button' : '#amount')!.setAttribute('data-occluded', '');
  expect(await detectCheckoutObservations(document.documentElement)).toEqual([]);
});
it('preserves visible multiline summary and native same-owner action', async () => {
  const form = feeForm('form="checkout"');
  form.children[0].setAttribute('data-multiline', '');
  form.querySelector('button')!.setAttribute('data-multiline', '');
  expect((await detectCheckoutObservations(form))[0]?.kind).toBe('disclosed-fee');
});
it('rechecks cue occlusion after the await', async () => {
  const form = feeForm();
  const pending = detectCheckoutObservations(form);
  form.querySelector('button')!.setAttribute('data-occluded', '');
  expect(await pending).toEqual([]);
});

const layouts = JSON.parse(readFileSync('qa/billing/t07-layout-coverage/layouts.json', 'utf8')) as { name: string; html: string; count: number }[];
for (const row of layouts) it(`frozen layout: ${row.name}`, async () => {
  const source = 'Cancellation requires contacting support. Service fee $3. Offer ends today.';
  document.body.innerHTML = row.html.replace('SOURCE', `<p data-source>${source}</p>`);
  const result = await detectCheckoutObservations(document.documentElement);
  expect(result).toHaveLength(row.count);
  if (row.count) for (const observation of result) expect(getCheckoutObservationProvenance(observation)).toEqual([{ element: document.querySelector('[data-source]'), source }]);
});

it('keeps exact hits when a fractional text edge abuts an inline element', async () => {
  const form = feeForm();
  const button = form.querySelector('button')!;
  button.innerHTML = 'Place <b>order</b>';
  const leaf = button.querySelector('b')!;
  leaf.style.position = 'static'; leaf.style.display = 'inline';
  const hit = document.elementFromPoint.bind(document);
  const bounds = vi.mocked(Element.prototype.getBoundingClientRect).getMockImplementation()!;
  const buttonBox = bounds.call(button);
  const edge = buttonBox.right - 10.890625;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function(this: Element) { return this === leaf ? { ...buttonBox, left: edge, right: buttonBox.right, width: buttonBox.right - edge } as DOMRect : bounds.call(this); });
  vi.spyOn(document, 'createRange').mockImplementation(() => {
    let target: Element;
    return { selectNodeContents(node: Node) { target = node.parentElement!; }, getClientRects() {
      const r = target.getBoundingClientRect();
      return [target === button ? { ...r, right: edge, width: edge - r.left } : r];
    } } as unknown as Range;
  });
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: (x: number, y: number) => {
    // Chromium may hit the adjacent inline leaf at this exact fractional sample.
    if (y >= buttonBox.top && y <= buttonBox.bottom && x >= edge - 1 && x <= buttonBox.right) return leaf;
    return hit(x, y);
  } });
  expect((await detectCheckoutObservations(form))[0]?.kind).toBe('disclosed-fee');
});

it.each(['positioned', 'overlap'])('rejects an ambiguous adjacent inline leaf: %s', async mode => {
  const form = feeForm();
  const button = form.querySelector('button')!;
  button.innerHTML = 'Place <b>order</b>';
  const leaf = button.querySelector('b')!;
  leaf.style.position = mode === 'positioned' ? 'relative' : 'static'; leaf.style.display = 'inline';
  const hit = document.elementFromPoint.bind(document);
  const bounds = vi.mocked(Element.prototype.getBoundingClientRect).getMockImplementation()!;
  const buttonBox = bounds.call(button);
  const edge = buttonBox.right - 10.890625;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function(this: Element) { return this === leaf ? { ...buttonBox, left: edge - (mode === 'overlap' ? 2 : 0), right: buttonBox.right, width: buttonBox.right - edge + (mode === 'overlap' ? 2 : 0) } as DOMRect : bounds.call(this); });
  vi.spyOn(document, 'createRange').mockImplementation(() => {
    let target: Element;
    return { selectNodeContents(node: Node) { target = node.parentElement!; }, getClientRects() {
      const r = target.getBoundingClientRect();
      return [target === button ? { ...r, right: edge, width: edge - r.left } : r];
    } } as unknown as Range;
  });
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: (x: number, y: number) => {
    // Chromium may hit the adjacent inline leaf at this exact fractional sample.
    if (y >= buttonBox.top && y <= buttonBox.bottom && x >= edge - 1 && x <= buttonBox.right) return leaf;
    return hit(x, y);
  } });
  expect(await detectCheckoutObservations(form)).toEqual([]);
});

it('rejects the identical fractional sample when its native hit is foreign BODY', async () => {
  const form = feeForm();
  const hit = document.elementFromPoint.bind(document);
  vi.spyOn(document, 'createRange').mockImplementation(() => {
    let target: Element;
    return { selectNodeContents(node: Node) { target = node.parentElement!; }, getClientRects() {
      const r = target.getBoundingClientRect();
      return [{ left: r.left, top: r.top, right: r.right - 0.890625, bottom: r.bottom, width: r.width - 0.890625, height: r.height }];
    } } as unknown as Range;
  });
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: (x: number, y: number) => {
    const el = hit(x, y);
    if (el && x > el.getBoundingClientRect().right - 2 && !Number.isInteger(x)) return document.body;
    return el;
  } });
  expect(await detectCheckoutObservations(form)).toEqual([]);
});
