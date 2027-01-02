import { afterEach, expect, it, vi } from 'vitest';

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
afterEach(() => { window.dispatchEvent(new Event('pagehide')); vi.restoreAllMocks(); vi.resetModules(); vi.unstubAllGlobals(); delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint; document.body.replaceChildren(); delete (window as Window & { __clearchoiceContentListenerInstalled__?: true }).__clearchoiceContentListenerInstalled__; entered = 0; });

it.each(['unchanged', 'replace'])('file v2 observed source %s during real observation suspension', async mode => {
  geometry();
  vi.stubGlobal('location', { protocol: 'file:', origin: 'null', href: 'file:///synthetic' });
  const addListener = vi.fn();
  const sendMessage = vi.fn(async (message: { type: string; requestId: string }) => message.type === 'CLEARCHOICE_FILE_ADMIT' ? { ok: true, requestId: message.requestId } : { ok: false });
  vi.stubGlobal('chrome', { runtime: { id: 'extension', onMessage: { addListener }, sendMessage } });
  document.body.innerHTML = '<form><p>Order total $20</p><p id="source">A service fee applies to this order.</p><fieldset><legend>Choice</legend></fieldset><button>Place order</button></form>';
  await import('./index');
  const dispatch = (message: unknown) => new Promise(resolve => addListener.mock.calls[0][0](message, { id: 'extension' }, resolve));
  const pending = dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 2, epoch: 0, requestId: 'observation-scan' });
  await vi.waitFor(() => expect(entered).toBe(1));
  if (mode === 'replace') { const old = document.querySelector('#source')!; old.replaceWith(old.cloneNode(true)); }
  release(null);
  const reply = await pending;
  if (mode === 'unchanged') {
    expect(reply).toMatchObject({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 2, status: 'supported', batch: { findings: [expect.objectContaining({ kind: 'disclosed-fee', screenedExcerpt: 'Additional fee disclosed.' })] } });
    expect(await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'observation-scan' })).toEqual({ ok: true, requestId: 'observation-scan' });
    expect(Array.from(document.querySelectorAll('div')).some(el => el.shadowRoot?.textContent?.includes('Additional fee disclosed.'))).toBe(true);
    expect(Array.from(document.querySelectorAll('div')).some(el => el.shadowRoot?.textContent?.includes('A service fee applies to this order.'))).toBe(false);
  } else {
    expect(reply).toEqual({ ok: false, error: 'request-failed' });
    expect(await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'observation-scan' })).toEqual({ ok: false, error: 'request-failed' });
    expect(Array.from(document.querySelectorAll('div')).some(el => el.shadowRoot)).toBe(false);
  }
  expect(sendMessage.mock.calls.map(([m]) => m.type)).toEqual(['CLEARCHOICE_FILE_ADMIT']);
});

it('file v2 rejects if the document becomes editable while observation is suspended', async () => {
  geometry();
  vi.stubGlobal('location', { protocol: 'file:', origin: 'null', href: 'file:///synthetic' });
  const addListener = vi.fn();
  const sendMessage = vi.fn(async (message: { type: string; requestId: string }) => message.type === 'CLEARCHOICE_FILE_ADMIT' ? { ok: true, requestId: message.requestId } : { ok: false });
  vi.stubGlobal('chrome', { runtime: { id: 'extension', onMessage: { addListener }, sendMessage } });
  document.body.innerHTML = '<form><p>Order total $20</p><p id="source">A service fee applies to this order.</p><fieldset><legend>Choice</legend></fieldset><button>Place order</button></form>';
  await import('./index');
  const dispatch = (message: unknown) => new Promise(resolve => addListener.mock.calls[0][0](message, { id: 'extension' }, resolve));
  const pending = dispatch({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 2, epoch: 0, requestId: 'observation-scan' });
  await vi.waitFor(() => expect(entered).toBe(1));
  const text = document.querySelector('#source')!.firstChild!;
  const initial = text.nodeValue;
  const descriptor = Object.getOwnPropertyDescriptor(document, 'designMode');
  let reads = 0;
  Object.defineProperty(document, 'designMode', { configurable: true, value: 'on' });
  Object.defineProperty(text, 'nodeValue', { configurable: true, get() { reads++; return initial; } });
  try {
    release(null);
    const reply = await pending;
    const publish = await dispatch({ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'observation-scan' });
    expect({ reads, reply, publish }).toEqual({ reads: 0, reply: { ok: false, error: 'request-failed' }, publish: { ok: false, error: 'request-failed' } });
    expect(Array.from(document.querySelectorAll('div')).some(el => el.shadowRoot)).toBe(false);
  } finally {
    if (descriptor) Object.defineProperty(document, 'designMode', descriptor);
    else Reflect.deleteProperty(document, 'designMode');
  }
});
