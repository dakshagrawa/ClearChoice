import { afterEach, expect, it, vi } from 'vitest';
import { partitionLiveBatch, type LiveBatch } from '../shared/live-findings';

let release!: (value: null) => void;
let entered = 0;
vi.mock('../core/checkout-choice-measurement', async (importOriginal) => {
  const original = await importOriginal<typeof import('../core/checkout-choice-measurement')>();
  return { ...original, observeChoiceSize: () => { entered++; return new Promise<null>(resolve => { release = resolve; }); } };
});
function geometry() {
  const original = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const style = original(el);
    if (pseudo) return { content: 'none' } as CSSStyleDeclaration;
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
  const boxes = new Map<Element, DOMRect>();
  const box = (el: Element): DOMRect => {
    if (!boxes.has(el)) { const top = 10 + boxes.size * 24; boxes.set(el, { x: 10, y: top, left: 10, top, right: 110, bottom: top + 20, width: 100, height: 20, toJSON() {} } as DOMRect); }
    return boxes.get(el)!;
  };
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function(this: Element) { return box(this); });
  vi.spyOn(document, 'createRange').mockImplementation(() => { let target: Element; return { selectNodeContents(node: Node) { target = node.parentElement!; }, getClientRects() { return [box(target)]; } } as unknown as Range; });
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: (x: number, y: number) => { for (const [el, r] of boxes) if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return el; return null; } });
  vi.spyOn(window.performance, 'now').mockReturnValue(0);
}
afterEach(async () => { window.dispatchEvent(new Event('pagehide')); (await import('./panel')).removePanel(); vi.restoreAllMocks(); vi.resetModules(); vi.unstubAllGlobals(); delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint; document.body.replaceChildren(); delete (window as Window & { __clearchoiceContentListenerInstalled__?: true }).__clearchoiceContentListenerInstalled__; entered = 0; });


const fee = 'A service fee applies to this order.';
const panel = () => document.querySelector('aside[data-clearchoice-panel]');

async function bootWeb(auto: boolean) {
  expect(panel()).toBeNull();
  geometry();
  vi.stubGlobal('location', { protocol: 'https:', origin: 'https://synthetic.invalid', href: 'https://synthetic.invalid/example' });
  const addListener = vi.fn();
  const sendMessage = vi.fn(async (message: { type: string; batch?: LiveBatch }) => {
    if (message.type === 'CLEARCHOICE_AUTO_STATUS') return auto ? { ok: true, generation: 1 } : { ok: false };
    if (message.type === 'CLEARCHOICE_DISMISSED_GET') return { ok: true, dismissed: false };
    if ((message.type === 'CLEARCHOICE_SUBMIT' || message.type === 'CLEARCHOICE_AUTO_SUBMIT') && message.batch) {
      const { retained, pageOnlyIndices } = partitionLiveBatch(message.batch);
      return { ok: true, version: 3, requestId: message.batch.requestId, findingCount: message.batch.findings.length, savedCount: retained.length, pageOnlyIndices };
    }
    throw Error('Unexpected mocked transport');
  });
  vi.stubGlobal('chrome', { runtime: { id: 'extension', onMessage: { addListener }, sendMessage } });
  document.body.innerHTML = '<form><p>Order total $20</p><p id="source">A service fee applies to this order.</p><fieldset><legend>Choice</legend></fieldset><button>Place order</button></form>';
  await import('./index');
  return { sendMessage, dispatch: (message: unknown) => new Promise(resolve => addListener.mock.calls[0][0](message, { id: 'extension' }, resolve)) };
}

function replaceSource() {
  const previous = document.querySelector('#source')!;
  previous.replaceWith(previous.cloneNode(true));
  expect(previous.isConnected).toBe(false);
}

it.each(['unchanged', 'replace'])('manual web V2 source %s during observation', async mode => {
  const { dispatch, sendMessage } = await bootWeb(false);
  const pending = dispatch({ type: 'CLEARCHOICE_ANALYZE', version: 2, requestId: 'web-observation', nonce: 'synthetic-nonce' });
  await vi.waitFor(() => expect(entered).toBe(1));
  expect(sendMessage.mock.calls.map(([m]) => m.type)).toEqual(['CLEARCHOICE_AUTO_STATUS']);
  if (mode === 'replace') replaceSource();
  release(null);
  if (mode === 'replace') {
    expect(await pending).toEqual({ ok: false, error: 'request-failed' });
    expect(sendMessage.mock.calls.map(([m]) => m.type)).toEqual(['CLEARCHOICE_AUTO_STATUS']);
    expect(panel()).toBeNull();
  } else {
    expect(await pending).toMatchObject({ ok: true, version: 2, status: 'supported', findingCount: 1 });
    expect(sendMessage.mock.calls.map(([m]) => m.type)).toEqual(['CLEARCHOICE_AUTO_STATUS', 'CLEARCHOICE_SUBMIT', 'CLEARCHOICE_DISMISSED_GET']);
    expect(sendMessage.mock.calls[1][0].batch?.findings).toMatchObject([{ kind: 'disclosed-fee', screenedExcerpt: fee }]);
    expect(panel()?.shadowRoot?.textContent).toContain(fee);
  }
});

it('automatic web V2 discards a superseded observation and sends only the fresh one', async () => {
  const { sendMessage } = await bootWeb(true);
  const submitted = () => sendMessage.mock.calls.map(([m]) => m).filter(m => m.type === 'CLEARCHOICE_AUTO_SUBMIT');
  const publishedStatus = () => sendMessage.mock.calls.filter(([m]) => m.type === 'CLEARCHOICE_AUTO_DOCUMENT_STATUS');
  await vi.waitFor(() => expect(entered).toBe(1));
  expect(submitted()).toHaveLength(0);
  replaceSource();
  release(null);
  await vi.waitFor(() => expect(entered).toBe(2));
  expect(submitted()).toHaveLength(0);
  expect(publishedStatus()).toHaveLength(0);
  expect(panel()).toBeNull();
  release(null);
  await vi.waitFor(() => expect(panel()?.shadowRoot?.textContent).toContain(fee));
  expect(submitted()).toHaveLength(1);
  expect(submitted()[0].batch?.findings).toMatchObject([{ kind: 'disclosed-fee', screenedExcerpt: fee }]);
  expect(publishedStatus()).toHaveLength(0);
});
