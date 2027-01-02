import { describe, expect, it, vi } from 'vitest';
import { compareChoiceAreas, hasOpaqueGlyphFill, observeChoiceSize } from './checkout-choice-measurement';

describe('choice areas', () => {
  it('includes exactly twice the unrounded CSS-pixel area', () => {
    expect(compareChoiceAreas(10, 10, 20, 10)).toBe(true);
    expect(compareChoiceAreas(10, 10, 19.999, 10)).toBe(false);
    expect(compareChoiceAreas(10, 10, 20.001, 10)).toBe(true);
  });
  it('rejects zero and non-finite geometry', () => {
    expect(compareChoiceAreas(0, 10, 20, 10)).toBe(false);
    expect(compareChoiceAreas(Infinity, 10, 20, 10)).toBe(false);
  });
});

describe('choice observation lifetime', () => {
  it('settles and cancels a stalled frame at the deadline', async () => {
    vi.useFakeTimers();
    const request = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(42);
    const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    const group = document.createElement('fieldset');
    document.body.append(group);
    try {
      const result = observeChoiceSize(group);
      await vi.advanceTimersByTimeAsync(300);
      expect(await result).toBeNull();
      expect(cancel).toHaveBeenCalledWith(42);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      group.remove(); request.mockRestore(); cancel.mockRestore(); vi.useRealTimers();
    }
  });
});

describe('glyph fill policy', () => {
  const style = (color: string, fill: string, shadow = 'none', stroke = '0px') => ({ color, textShadow: shadow, getPropertyValue: (name: string) => name === '-webkit-text-fill-color' ? fill : stroke }) as CSSStyleDeclaration;
  it('accepts opaque legacy rgb only and rejects invisible or unrecognized fills', () => {
    expect(hasOpaqueGlyphFill(style('rgb(0, 0, 0)', 'rgb(0, 0, 0)'))).toBe(true);
    expect(hasOpaqueGlyphFill(style('color(srgb 0 0 0 / 0)', 'color(srgb 0 0 0 / 0)'))).toBe(false);
    expect(hasOpaqueGlyphFill(style('rgb(0, 0, 0)', 'rgba(0, 0, 0, 0)'))).toBe(false);
    expect(hasOpaqueGlyphFill(style('color(srgb 1 0 0)', 'color(srgb 1 0 0)'))).toBe(false);
    expect(hasOpaqueGlyphFill(style('rgb(0, 0, 0)', 'rgb(0, 0, 0)', '1px 1px black'))).toBe(false);
    expect(hasOpaqueGlyphFill(style('rgb(0, 0, 0)', 'rgb(0, 0, 0)', 'none', '1px'))).toBe(false);
  });
});

describe('native radio ownership', () => {
  it.each(['checkout', 'standalone', 'missing', 'foreign'])('measures only same-owner alternatives: %s', async mode => {
    const group = `<fieldset><legend>Choose</legend><label id="large"><input type="radio" name="choice" ${mode === 'missing' ? 'form="missing"' : mode === 'foreign' ? 'form="foreign"' : ''}>Premium</label><label id="small"><input type="radio" name="choice">Standard</label></fieldset>`;
    document.body.innerHTML = mode === 'standalone' ? group : `<form id="checkout">${group}</form>${mode === 'foreign' ? '<form id="foreign"></form>' : ''}`;
    const inputs = Array.from(document.querySelectorAll('input'));
    expect(inputs.map(input => input.form?.id ?? null)).toEqual(mode === 'standalone' ? [null, null] : [mode === 'missing' ? null : mode === 'foreign' ? 'foreign' : 'checkout', 'checkout']);
    const box = (el: Element) => ({ left: 10, top: el.id === 'large' ? 50 : 100, right: el.id === 'large' ? 210 : 110, bottom: el.id === 'large' ? 90 : 140, width: el.id === 'large' ? 200 : 100, height: 40 });
    vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({ display: 'block', visibility: 'visible', opacity: '1', transform: 'none', translate: 'none', rotate: 'none', scale: 'none', perspective: 'none', clipPath: 'none', clip: 'auto', filter: 'none', maskImage: 'none', borderRadius: '0px', overflowX: 'visible', overflowY: 'visible', contentVisibility: 'visible', fontSize: '16px', color: 'rgb(0, 0, 0)', textShadow: 'none', content: 'none', getPropertyValue: (name: string) => name === '-webkit-text-fill-color' ? 'rgb(0, 0, 0)' : '0px' }) as CSSStyleDeclaration);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function(this: Element) { return box(this) as DOMRect; });
    vi.spyOn(document, 'createRange').mockImplementation(() => {
      let label: Element;
      return { selectNodeContents(node: Node) { label = node.parentElement!; }, getClientRects() { return [box(label)]; } } as unknown as Range;
    });
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: (_x: number, y: number) => document.querySelector(y < 95 ? '#large' : '#small') });
    try {
      const observation = await observeChoiceSize(document.querySelector('fieldset')!);
      if (mode === 'checkout' || mode === 'standalone') expect(observation?.category).toBe('visible-choice-imbalance');
      else expect(observation).toBeNull();
    } finally { vi.restoreAllMocks(); delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint; document.body.innerHTML = ''; }
  });
});

describe('fractional DPR text-rect rounding', () => {
  it.each([0.5, 0.9])('handles 1-device-pixel rounding slack at 1.59375x DPR (overflow=%s)', async overflow => {
    const originalDpr = window.devicePixelRatio;
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1.59375 });
    document.body.innerHTML = '<form><fieldset><legend>Choose</legend><label id="large"><input type="radio" name="choice">Premium</label><label id="small"><input type="radio" name="choice">Standard</label></fieldset></form>';
    const box = (el: Element) => ({ left: 10, top: el.id === 'large' ? 50 : 100, right: el.id === 'large' ? 220 : 110, bottom: el.id === 'large' ? 94 : 144, width: el.id === 'large' ? 210 : 100, height: 44 });
    vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({ display: 'block', visibility: 'visible', opacity: '1', transform: 'none', translate: 'none', rotate: 'none', scale: 'none', perspective: 'none', clipPath: 'none', clip: 'auto', filter: 'none', maskImage: 'none', borderRadius: '0px', overflowX: 'visible', overflowY: 'visible', contentVisibility: 'visible', fontSize: '16px', color: 'rgb(0, 0, 0)', textShadow: 'none', content: 'none', getPropertyValue: (name: string) => name === '-webkit-text-fill-color' ? 'rgb(0, 0, 0)' : '0px' }) as CSSStyleDeclaration);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function(this: Element) { return box(this) as DOMRect; });
    vi.spyOn(document, 'createRange').mockImplementation(() => {
      let label: Element;
      return {
        selectNodeContents(node: Node) { label = node.parentElement!; },
        getClientRects() {
          const b = box(label);
          return [{ ...b, right: b.right + overflow }];
        },
      } as unknown as Range;
    });
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: (_x: number, y: number) => document.querySelector(y < 97 ? '#large' : '#small') });
    try {
      const observation = await observeChoiceSize(document.querySelector('fieldset')!);
      if (overflow <= 1 / 1.59375) expect(observation?.category).toBe('visible-choice-imbalance');
      else expect(observation).toBeNull();
    } finally {
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: originalDpr });
      vi.restoreAllMocks();
      delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
      document.body.innerHTML = '';
    }
  });
});
