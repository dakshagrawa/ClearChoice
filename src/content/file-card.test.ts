import { afterEach, expect, it, vi } from 'vitest';
import { removeFileCard, renderFileCard } from './file-card';

afterEach(() => { removeFileCard(); });
it('reveals a file finding in place and collapses without dismissing', () => {
  const dismiss = vi.fn();
  renderFileCard([{ kind: 'recurring-charge', reason: 'renewal-language', screenedExcerpt: 'Renews automatically.' }], 'supported', dismiss);
  const root = Array.from(document.querySelectorAll('div')).find(el => el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!.shadowRoot!;
  const disclosure = root.querySelector<HTMLButtonElement>('[data-finding-disclosure]')!;
  expect(disclosure.getAttribute('aria-expanded')).toBe('false');
  disclosure.click();
  expect(disclosure.getAttribute('aria-expanded')).toBe('true');
  root.querySelector<HTMLButtonElement>('[data-clearchoice-collapse]')!.click();
  expect(dismiss).not.toHaveBeenCalled();
  root.querySelector<HTMLButtonElement>('[data-clearchoice-open]')!.click();
  expect(disclosure.getAttribute('aria-expanded')).toBe('true');
});

it('keeps the file disclosure accessible label exact in both states',()=>{
 renderFileCard([{kind:'disclosed-fee',reason:'stated-additional-fee',screenedExcerpt:'A service fee applies to this order.'}],'supported',()=>undefined);
 const host=Array.from(document.querySelectorAll('div')).find(el=>el.shadowRoot?.querySelector('[aria-label="ClearChoice findings"]'))!;const button=host.shadowRoot!.querySelector<HTMLButtonElement>('[data-finding-disclosure]')!;
 expect(button.getAttribute('aria-label')).toBe('Disclosed fee');button.click();expect(button.getAttribute('aria-label')).toBe('Disclosed fee');button.click();expect(button.getAttribute('aria-label')).toBe('Disclosed fee');
});
