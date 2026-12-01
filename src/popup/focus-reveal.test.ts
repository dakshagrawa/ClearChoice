// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { installPopupFocusReveal } from './focus-reveal';

afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); });

it.each(['focus', 'toggle'] as const)('reveals the complete focused summary after %s layout settles', (kind) => {
  document.body.innerHTML = '<details><summary>About site detection</summary><p>Help</p></details>';
  installPopupFocusReveal(document);
  const summary = document.querySelector('summary')!;
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame));
  vi.stubGlobal('innerWidth', 534); vi.stubGlobal('innerHeight', 600);
  const scroll = vi.fn(); summary.scrollIntoView = scroll;
  vi.spyOn(summary, 'getBoundingClientRect').mockReturnValue(new DOMRect(35, 607, 450, 44));
  summary.focus(); frames.splice(0);
  if (kind === 'toggle') document.querySelector('details')!.dispatchEvent(new Event('toggle'));
  else summary.dispatchEvent(new FocusEvent('focus'));
  expect(scroll).not.toHaveBeenCalled();
  frames.splice(0).forEach(frame => frame(0));
  expect(scroll).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  expect(document.activeElement).toBe(summary);
});

it.each(['visible', 'detached', 'changed', 'oversized'] as const)('does not reveal a %s summary', mode => {
  document.body.innerHTML = '<details><summary>Help</summary></details><button>Other</button>';
  installPopupFocusReveal(document);
  const summary = document.querySelector('summary')!;
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame));
  vi.stubGlobal('innerWidth', 534); vi.stubGlobal('innerHeight', 600);
  const scroll = vi.fn(); summary.scrollIntoView = scroll;
  vi.spyOn(summary, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, mode === 'visible' ? 20 : 607, 450, mode === 'oversized' ? 601 : 44));
  summary.focus();
  if (mode === 'detached') summary.remove();
  if (mode === 'changed') document.querySelector('button')!.focus();
  const active = document.activeElement;
  frames.splice(0).forEach(frame => frame(0));
  expect(scroll).not.toHaveBeenCalled(); expect(document.activeElement).toBe(active);
});
