import { describe, expect, it } from 'vitest';

import { detectPreselectedAddons } from './detector';

function scan(label: string, type = 'checkbox') {
  const root = document.createElement('div');
  // Fixed synthetic test strings only; no external HTML or user field data.
  root.innerHTML = `<input id="addon" type="${type}" checked><label for="addon">${label}</label>`;
  return detectPreselectedAddons(root);
}

describe('bounded English preselected add-on cost signals', () => {
  it.each([
    'Free protection, no additional cost',
    'Free protection',
    'Protection at no additional cost',
    'Gift wrapping $0.00, free',
    'Premium protection $0.00',
    'Protection €0,00',
    'Protection £0',
  ])('does not flag unambiguous free/zero option: %s', (label) => {
    expect(scan(label)).toEqual([]);
  });

  it('does not flag a zero-cost explicitly linked radio label', () => {
    expect(scan('Premium protection $0,00', 'radio')).toEqual([]);
  });

  it.each([
    'Free protection, no additional cost — $5',
    'Free shipping plus protection $5',
    'Free trial then paid membership',
    'Protection $0 now but $5 later',
    'Protection $0.00 + €2,50',
    'Premium protection $0.01',
    'Protection €0,01',
    'Protection £10',
    'Not free protection',
    'Premium protection',
    'Membership',
    'Gift wrapping $5',
  ])('retains positive or ambiguous cost signals: %s', (label) => {
    expect(scan(label)).toHaveLength(1);
  });

  it.each([
    'Free trial membership $0.00',
    'Protection $0.001',
    'Protection $0,100',
    'Protection $0.000',
    'Protection $0 today',
    'Free shipping $0, premium protection',
  ])('abstains on zero or unsupported-precision cost: %s', (label) => {
    expect(scan(label)).toEqual([]);
  });

  it('retains a positive-price explicitly linked radio label', () => {
    expect(scan('Premium protection £5', 'radio')).toHaveLength(1);
  });

  it('never reads a control value for cost discrimination', () => {
    const root = document.createElement('div');
    root.innerHTML = '<label><input type="checkbox" checked>Premium protection $5</label>';
    const control = root.querySelector('input')!;
    Object.defineProperty(control, 'value', { get: () => { throw new Error('private value read'); } });
    expect(detectPreselectedAddons(root)).toHaveLength(1);
  });

  it.each([
    '<label hidden><input type="checkbox" checked>Protection $5</label>',
    '<label contenteditable><input type="checkbox" checked>Protection $5</label>',
    '<label><input type="checkbox">Protection $5</label>',
    '<label><input type="checkbox" checked>Protection $5 private@example.test</label>',
  ])('preserves existing screening: %s', (html) => {
    const root = document.createElement('div');
    root.innerHTML = html;
    expect(detectPreselectedAddons(root)).toEqual([]);
  });
});
