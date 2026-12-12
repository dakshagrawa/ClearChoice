import { afterEach, expect, it, vi } from 'vitest';
import { observeChoiceSize } from './checkout-choice-measurement';

afterEach(() => { vi.restoreAllMocks(); Reflect.deleteProperty(document, 'elementFromPoint'); Reflect.deleteProperty(document, 'designMode'); document.body.replaceChildren(); });

it.each(['before first frame', 'between frames', 'unchanged'])('choice measurement %s guards legend reads', async mode => {
  document.body.innerHTML = '<form><fieldset><legend>Pick a plan</legend><label><input type="radio" name="plan">Premium</label><label><input type="radio" name="plan">Standard</label></fieldset></form>';
  const group = document.querySelector('fieldset')!;
  const legend = group.querySelector('legend')!;
  const originalText = legend.textContent;
  let reads = 0;
  Object.defineProperty(legend, 'textContent', { configurable: true, get() { reads++; return originalText; } });
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { frames.set(++next, cb); return next; });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames.delete(id); });
  const step = () => {
    expect(frames.size).toBe(1);
    const [id, callback] = frames.entries().next().value!;
    frames.delete(id);
    callback(0);
  };
  vi.spyOn(window.performance, 'now').mockReturnValue(0);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((_el, pseudo) => ({
    display: 'block', visibility: 'visible', opacity: '1', transform: 'none', translate: 'none', rotate: 'none', scale: 'none',
    perspective: 'none', clipPath: 'none', clip: 'auto', filter: 'none', maskImage: 'none', borderRadius: '0px', overflowX: 'visible', overflowY: 'visible',
    contentVisibility: 'visible', fontSize: '16px', color: 'rgb(0, 0, 0)', textShadow: 'none', content: pseudo ? 'none' : '',
    getPropertyValue(name: string) { return name === '-webkit-text-fill-color' ? 'rgb(0, 0, 0)' : name === '-webkit-text-stroke-width' ? '0px' : ''; }
  }) as CSSStyleDeclaration);
  const labels = [...group.querySelectorAll('label')];
  labels.forEach((label, index) => {
    const left = index ? 240 : 20;
    const width = index ? 90 : 200;
    vi.spyOn(label, 'getBoundingClientRect').mockReturnValue({left, right: left + width, top: 20, bottom: 64, width, height: 44} as DOMRect);
  });
  vi.spyOn(document, 'createRange').mockImplementation(() => {
    let target: Node;
    return { selectNodeContents(node: Node) { target = node; }, getClientRects() { return [target.parentElement!.getBoundingClientRect()]; } } as unknown as Range;
  });
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: (x: number) => labels[x < 230 ? 0 : 1] });
  const result = observeChoiceSize(group);
  if (mode === 'before first frame') {
    Object.defineProperty(document, 'designMode', { configurable: true, value: 'on' });
    step();
    const postEditReads = reads;
    if (frames.size) step();
    expect({postEditReads, result: await result}).toEqual({postEditReads: 0, result: null});
  } else {
    step();
    expect(reads).toBe(1);
    if (mode === 'between frames') Object.defineProperty(document, 'designMode', { configurable: true, value: 'on' });
    step();
    if (mode === 'between frames') {
      expect({ reads, result: await result }).toEqual({ reads: 1, result: null });
    } else {
      expect(reads).toBe(2);
      expect(await result).toMatchObject({category: 'visible-choice-imbalance'});
    }
  }
});
