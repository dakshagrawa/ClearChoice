import { installLeafLayout } from '../integration-visibility-fixture-fix/layout';
import { vi } from 'vitest';
export const categoryCases = [
  { kind: 'cancellation-restriction', text: 'To cancel this offer, contact support.' },
  { kind: 'disclosed-fee', text: 'A service fee applies to this order.' },
  { kind: 'deadline-countdown-message', text: 'This offer ends in 5 minutes.' },
  { kind: 'visible-choice-imbalance', text: '' },
];
export function categoryDom(text: string, geometry = false): void {
  document.body.innerHTML = `<form><p>Order total $20</p>${geometry ? '<fieldset><legend>Choose delivery</legend><label data-size="large"><input type="radio" name="delivery">Express delivery</label><label data-size="small"><input type="radio" name="delivery">Standard delivery</label></fieldset>' : `<p>${text}</p>`}<button>Place order</button></form>`;
  installLeafLayout();
}
export function renderedFixture(): void {
  vi.stubGlobal('navigation', Object.assign(new EventTarget(), { currentEntry: { key: 'test-navigation' } }));
  const original = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const style = original(el);
    if (pseudo) return { content: 'none' } as CSSStyleDeclaration;
    return new Proxy(style, { get(target, property) {
      if (property === 'getPropertyValue') return (name: string) => name === '-webkit-text-fill-color' ? 'rgb(0, 0, 0)' : name === '-webkit-text-stroke-width' ? '0px' : target.getPropertyValue(name);
      if (property === 'color') return 'rgb(0, 0, 0)';
      if (property === 'fontSize') return '16px';
      if (property === 'visibility') return 'visible';
      if (property === 'opacity') return '1';
      if (property === 'borderRadius') return '0px';
      if (['clipPath','filter','maskImage','transform','perspective','translate','rotate','scale','textShadow','content'].includes(String(property))) return 'none';
      if (['overflowX','overflowY'].includes(String(property))) return 'visible';
      if (property === 'clip') return 'auto';
      return Reflect.get(target, property, target);
    } });
  });
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => window.setTimeout(() => callback(performance.now()), 0));
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => clearTimeout(id));
}
