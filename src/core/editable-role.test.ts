// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { assessCheckoutContext } from './context';
import { indexCheckout } from './checkout-selection-index';

type Location = 'root' | 'ancestor' | 'descendant';
function probe(role: string | null, location: Location) {
  document.body.innerHTML = '<div id="outer"><main><div id="inner"><span data-probe></span></div></main></div>';
  const root = document.querySelector('main')!;
  const marked = location === 'root' ? root : document.querySelector(location === 'ancestor' ? '#outer' : '#inner')!;
  if (role !== null) marked.setAttribute('role', role);
  const target = document.querySelector('[data-probe]')!;
  target.textContent = 'synthetic-entry';
  const text = target.firstChild!;
  let reads = 0;
  const descriptor = Object.getOwnPropertyDescriptor(Node.prototype, 'nodeValue')!;
  Object.defineProperty(text, 'nodeValue', { configurable: true, get() { reads++; return descriptor.get!.call(this); } });
  return { root, reads: () => reads };
}

describe('editable role text retrieval boundary', () => {
  for (const [name, scan] of [['context', assessCheckoutContext], ['index', indexCheckout]] as const) {
    for (const [label, role] of [
      ['literal', 'textbox'], ['padded', ' \ttextbox\n'], ['mixed case', 'TeXtBoX'],
      ['fallback last', 'searchbox\tTEXTBOX'], ['fallback first', 'textbox\r\nsearchbox'],
      ['all ASCII whitespace', '\t\n\f\r textbox\t'],
    ] as const) {
      for (const location of ['root', 'ancestor', 'descendant'] as const) {
        it(`${name}: excludes ${label} at ${location} before retrieval`, () => {
          const p = probe(role, location); scan(p.root); expect(p.reads()).toBe(0);
        });
      }
    }
    for (const [label, role] of [['ordinary', null], ['nonmatching token', 'searchbox textbox-extra'], ['non-ASCII separator', 'searchbox\u00a0textbox']] as const) {
      it(`${name}: reads ${label} text`, () => {
        const p = probe(role, 'descendant'); scan(p.root); expect(p.reads()).toBeGreaterThan(0);
      });
    }
  }
});
