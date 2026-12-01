import { describe, expect, it } from 'vitest';
import { buildFindingBatch } from '../content/candidates';
import { detectPreselectedAddons, detectRecurringCharges } from './detector';

function scan(html: string) {
  const root = document.createElement('div'); root.innerHTML = html;
  root.querySelectorAll('input').forEach(input => Object.defineProperty(input, 'value', { get() { throw Error('value read'); } }));
  return root;
}
describe('associated checked offers', () => {
  it('finds the one checked offer and screens the complete prose source', async () => {
    const root = scan('<div><input id="vip" type="checkbox" checked aria-describedby="vip-price"><div><label for="vip">VIP concierge</label><p id="vip-price">Billed at $19.99 per month after a free trial.</p></div></div>');
    const findings = detectPreselectedAddons(root);
    expect(findings).toHaveLength(1);
    expect(findings[0].title).toBe('Currently selected paid option');
    expect((await buildFindingBatch(findings, 'test')).findings).toHaveLength(1);
  });
  it('detects slash source raw but screening withholds it', async () => {
    const root = scan('<div><input id="vip" type="checkbox" checked aria-describedby="vip-price"><div><label for="vip">VIP concierge</label><p id="vip-price">Billed at $19.99/month after a free trial.</p></div></div>');
    const findings = detectPreselectedAddons(root);
    expect(findings).toHaveLength(1);
    expect((await buildFindingBatch(findings, 'test')).findings).toEqual([]);
  });
  it.each([
    '<div><input type="checkbox" checked><span>Newsletter</span><p>$5 per month</p><input type="checkbox"></div>',
    '<div><input id="x" type="checkbox" checked><label for="x">Newsletter</label><div><input type="checkbox"><p>$5 per month</p></div></div>',
    '<div><input id="x" type="checkbox" checked><label for="x">VIP</label><p hidden>$5 per month</p></div>',
    '<div><input id="x" type="checkbox" checked><label for="x">VIP</label><p contenteditable>$5 per month</p></div>',
    '<div><input id="x" type="checkbox" checked><label for="x">VIP</label><p>$5 per month private@example.test</p></div>',
    '<div><input id="x" type="checkbox" checked><label for="x">VIP</label><p>Free $0</p></div>',
  ])('abstains from unsafe or ambiguous association: %s', html => expect(detectPreselectedAddons(scan(html))).toEqual([]));
  it('suppresses a negated recurring charge', () => expect(detectRecurringCharges(scan('<p>No recurring charges.</p>'))).toEqual([]));
});

it('uses uniquely referenced visible ARIA text without reading the control value', () => {
  const root = scan('<input type="checkbox" checked aria-labelledby="name" aria-describedby="price"><span id="name">VIP offer</span><span id="price">$8 per month</span>');
  expect(detectPreselectedAddons(root)).toHaveLength(1);
});
it.each([
  '<input type="checkbox" checked aria-describedby="price"><span id="price">$8 per month</span><span id="price" hidden>other</span>',
  '<input type="checkbox" checked aria-describedby="price"><span id="price" hidden>$8 per month</span>',
  '<input type="checkbox" checked aria-describedby="price"><span id="price" contenteditable>$8 per month</span>',
  '<input type="checkbox" checked aria-describedby="missing">',
  '<input type="checkbox" checked aria-describedby="price price"><span id="price">$8 per month</span>',
  '<input type="checkbox" checked aria-describedby="price"><span id="price">$8 per month example.com</span>',
])('rejects unsafe ARIA references: %s', html => expect(detectPreselectedAddons(scan(html))).toEqual([]));

it.each(['Free trial membership $0.00', 'Protection $0 today', 'Protection $0.001'])('does not infer a paid option from zero or ambiguous precision: %s', text => {
  expect(detectPreselectedAddons(scan(`<label><input type="checkbox" checked>${text}</label>`))).toEqual([]);
});
it('does not resolve an id duplicated outside the root', () => {
  const outer = document.createElement('div');
  outer.innerHTML = '<div><input type="checkbox" checked aria-describedby="outside-dup"><span id="outside-dup">$8 per month</span></div><span id="outside-dup" hidden>Other</span>';
  document.body.append(outer);
  try { expect(detectPreselectedAddons(outer.firstElementChild!)).toEqual([]); } finally { outer.remove(); }
});

it('rejects a label shared by two controls even when it has a price', () => {
  expect(detectPreselectedAddons(scan('<label><input type="checkbox" checked><input type="checkbox" checked>Protection $5</label>'))).toEqual([]);
});
it('preserves the DOM and checked state while reading a split static offer', () => {
  const root = scan('<div><input id="keep" type="checkbox" checked aria-describedby="keep-price"><div><label for="keep">VIP</label><p id="keep-price">Billed <span>$9</span><span>per month</span></p></div></div>');
  const before = root.innerHTML;
  expect(detectPreselectedAddons(root)).toHaveLength(1);
  expect(detectRecurringCharges(root)).toHaveLength(1);
  expect(root.innerHTML).toBe(before);
  expect(root.querySelector('input')!.checked).toBe(true);
});

it('does not associate two separately priced offers with a single control', () => {
  const root = scan('<div><input id="multi" type="checkbox" checked><div><label for="multi">Offers</label><p>Membership A $5 per month</p><p>Membership B $5 per month</p></div></div>');
  expect(detectPreselectedAddons(root)).toEqual([]);
});
it('abstains when traversal exceeds its budget', () => {
  const root = scan('<label><input type="checkbox" checked>Protection $5</label>');
  for (let i = 0; i < 4100; i++) root.append(document.createElement('span'));
  expect(detectPreselectedAddons(root)).toEqual([]);
  expect(detectRecurringCharges(root)).toEqual([]);
});

it('withholds the unrelated parenthetical price at raw and screened boundaries', async () => {
  const root = scan('<div><input id="x" type="checkbox" checked><label for="x">Newsletter</label><p>Separate plan $9 per month for another product. (By keeping this checked, you authorize recurring charges.)</p></div>');
  const raw = detectPreselectedAddons(root);
  expect((await buildFindingBatch(raw, 'review')).findings).toEqual([]);
  expect(raw).toEqual([]);
});

it.each([
  '<label><input type="checkbox" checked>Protection $9 per month</label>',
  '<input id="f" type="checkbox" checked><label for="f">Protection $9 per month</label>',
  '<input type="checkbox" checked aria-describedby="p"><span id="p">Protection $9 per month</span>',
])('screens an explicit structural association: %s', async html => {
  const raw = detectPreselectedAddons(scan(html));
  expect(raw).toHaveLength(1);
  expect((await buildFindingBatch(raw, 'structural')).findings).toHaveLength(1);
});
it.each([
  '<label><input type="checkbox" checked>Newsletter<div>Separate offer $9 per month</div></label>',
  '<input type="checkbox" checked aria-describedby="p"><div id="p">Newsletter<div>Separate offer $9 per month</div></div>',
  '<input type="checkbox" checked aria-describedby="p"><span id="p">Plan A $5 per month; Plan B $9 per month</span>',
  '<input type="checkbox" checked aria-describedby="p"><input type="checkbox" aria-describedby="p"><span id="p">$9 per month</span>',
  '<input id="s" type="checkbox" checked><label for="s">Newsletter</label><p>When this box is checked, pay $9 per month.</p>',
])('withholds structurally ambiguous or sibling price: %s', async html => {
  const raw = detectPreselectedAddons(scan(html));
  expect(raw).toEqual([]);
  expect((await buildFindingBatch(raw, 'structural')).findings).toEqual([]);
});
it('withholds an ARIA price label owned by a different control', async () => {
  const root = scan('<input type="checkbox" checked aria-describedby="p"><input id="other" type="checkbox"><label id="p" for="other">Protection $9 per month</label>');
  const raw = detectPreselectedAddons(root);
  expect(raw).toEqual([]);
  expect((await buildFindingBatch(raw, 'structural')).findings).toEqual([]);
});
it('withholds overlapping ARIA references owned by different controls', async () => {
  const root = scan('<input type="checkbox" checked aria-describedby="outer"><input type="checkbox" aria-describedby="inner"><span id="outer">Offer <span id="inner">$9 per month</span></span>');
  const raw = detectPreselectedAddons(root);
  expect(raw).toEqual([]);
  expect((await buildFindingBatch(raw, 'structural')).findings).toEqual([]);
});

it.each([
  '<label><input type="checkbox" checked>Newsletter <label for="other">Other product $9 per month</label></label><input id="other" type="checkbox">',
  '<input id="newsletter" type="checkbox" checked><label for="newsletter">Newsletter <label for="other">Other product $9 per month</label></label><input id="other" type="checkbox">',
])('withholds a nested foreign label at raw and screened boundaries: %s', async html => {
  const raw = detectPreselectedAddons(scan(html));
  expect(raw).toEqual([]);
  expect((await buildFindingBatch(raw, 'nested-label')).findings).toEqual([]);
});
