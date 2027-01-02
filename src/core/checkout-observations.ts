import { classifyCheckoutContext } from './context';
import { hasTextboxRole } from './editable-role';
import { parseAdditionalObservationText, type AdditionalObservation } from './checkout-additional';
import { getChoiceSizeProvenance, hasOpaqueGlyphFill, observeChoiceSize } from './checkout-choice-measurement';
import { isOwnedPanelElement } from './owned-panel';

type GeometryObservation = { readonly kind: 'visible-choice-imbalance'; readonly reason: 'measured-choice-size-difference'; readonly evidence: string };
export type CheckoutObservation = AdditionalObservation | GeometryObservation;
export type CheckoutObservationSource = { readonly element: Element; readonly source: string };
const sources = new WeakMap<CheckoutObservation, readonly CheckoutObservationSource[]>();
/** Local-only provenance; never serialize these references. */
export function getCheckoutObservationProvenance(observation: CheckoutObservation): readonly CheckoutObservationSource[] | undefined {
  return sources.get(observation);
}

const forbidden = 'blockquote,pre,code,script,style,template,noscript,textarea,select,option,[hidden],[inert],[contenteditable],[aria-hidden="true"],[aria-disabled="true"],[data-clearchoice-ignore],[data-clearchoice-panel]';
function hitOutsidePanel(doc: Document, x: number, y: number): Element | null {
  if (typeof doc.elementsFromPoint === 'function') {
    const stack = doc.elementsFromPoint(x, y);
    const nonPanel = stack.find(el => !isOwnedPanelElement(el));
    if (nonPanel) return nonPanel;
    if (stack.length > 0) return null;
  }
  return doc.elementFromPoint(x, y);
}
function visible(element: Element): boolean {
  const win = element.ownerDocument.defaultView;
  if (!win) return false;
  let depth = 0;
  for (let el: Element | null = element; el; el = el.parentElement) {
    if (/\b(?:simulator|simulation|report|demo|blog)\b/i.test((el.getAttribute('class') ?? '') + ' ' + (el.getAttribute('id') ?? ''))) return false;
    if (++depth > 40 || el.matches(forbidden) || hasTextboxRole(el) || el.matches(':disabled')) return false;
    const s = win.getComputedStyle(el);
    if (s.display === 'none' || s.visibility !== 'visible' || Number(s.opacity) !== 1 || s.contentVisibility === 'hidden' || s.clipPath !== 'none' || s.clip !== 'auto' || s.filter !== 'none' || s.maskImage !== 'none' || s.transform !== 'none' || s.perspective !== 'none' || s.overflowX !== 'visible' || s.overflowY !== 'visible') return false;
  }
  const style = win.getComputedStyle(element);
  if (!(parseFloat(style.fontSize) > 0) || !hasOpaqueGlyphFill(style)) return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 && rect.left < win.innerWidth && rect.top < win.innerHeight;
}

/** Bounded proof for simple text, not its wrapper box. Sample every line's
 * center and inset corners; this is conservative hit testing, not pixel analysis. */
function unobscuredText(element: Element, budget: { rects: number }, deadline: number): boolean {
  const doc = element.ownerDocument, win = doc.defaultView;
  if (!win || win.performance.now() >= deadline || !visible(element) || element.hasAttribute('aria-label') || element.hasAttribute('aria-labelledby')) return false;
  const stack: { node: Node; depth: number }[] = [{ node: element, depth: 0 }];
  const texts: Text[] = []; let nodes = 0, characters = 0;
  while (stack.length) {
    const { node, depth } = stack.pop()!;
    if (++nodes > 32 || depth > 4 || win.performance.now() >= deadline) return false;
    if (node.nodeType === 3) { characters += (node.nodeValue ?? '').length; if (characters > 2048) return false; if (node.nodeValue) texts.push(node as Text); continue; }
    if (node.nodeType !== 1) return false;
    const el = node as Element;
    if ((el !== element && (!el.matches('span,b,strong,em,i') || el.hasAttribute('role') || el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby'))) || !visible(el)) return false;
    if (['::before', '::after'].some(p => !['none', 'normal'].includes(win.getComputedStyle(el, p).content))) return false;
    for (let child = el.lastChild; child; child = child.previousSibling) stack.push({ node: child, depth: depth + 1 });
  }
  if (!texts.length) return false;
  // Capture each validated text leaf once, within the existing global rectangle budget.
  const leaves: { text: Text; rects: DOMRect[] }[] = [];
  for (const text of texts) {
    const range = doc.createRange(); range.selectNodeContents(text);
    const rects = range.getClientRects();
    if (!rects.length || rects.length > 32 || (budget.rects -= rects.length) < 0) return false;
    leaves.push({ text, rects: Array.from(rects) });
  }
  for (const { text, rects } of leaves) {
    const owner = text.parentElement!;
    const box = owner.getBoundingClientRect();
    for (const r of rects) {
      if (win.performance.now() >= deadline || ![r.left, r.top, r.right, r.bottom, r.width, r.height].every(Number.isFinite)
        || r.width <= 0 || r.height <= 0 || r.left < 0 || r.top < 0 || r.right > win.innerWidth || r.bottom > win.innerHeight
        || r.left < box.left || r.right > box.right || r.top < box.top || r.bottom > box.bottom) return false;
      const dx = Math.min(1, r.width / 4), dy = Math.min(1, r.height / 4);
      const points = [[(r.left + r.right) / 2, (r.top + r.bottom) / 2], [r.left + dx, r.top + dy], [r.right - dx, r.top + dy], [r.left + dx, r.bottom - dy], [r.right - dx, r.bottom - dy]];
      for (const [x, y] of points) {
        const hit = hitOutsidePanel(doc, x, y);
        if (hit === owner) continue;
        // Chromium can resolve a fractional right-edge sample to the next inline
        // text leaf. Only accept its identity, not an arbitrary descendant or box.
        if (!hit || text.nextSibling !== hit || hit.parentElement !== owner || hit.childNodes.length !== 1 || hit.firstChild?.nodeType !== 3) return false;
        const style = win.getComputedStyle(hit);
        if (style.position !== 'static' || style.display !== 'inline') return false;
        const next = leaves.find(leaf => leaf.text === hit.firstChild);
        if (!next || next.rects.length !== 1) return false;
        const n = next.rects[0];
        if (![n.left, n.top, n.right, n.bottom, n.width, n.height].every(Number.isFinite)
          || n.width <= 0 || n.height <= 0 || Math.abs(n.left - r.right) > 1 / 64
          || n.left < r.right || x < r.right - 1 || x > r.right
          || y < n.top || y > n.bottom || n.top !== r.top || n.bottom !== r.bottom) return false;
      }
    }
  }
  return true;
}

type Scan = { action: HTMLButtonElement; form: Element; texts: { element: Element; source: string; observation: AdditionalObservation }[]; groups: Element[] };
const regionSelector = 'form,section,main,[role="region"]';
function scan(root: Element, deadline: number): Scan | null {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  if (!root.isConnected || root.getRootNode() !== doc || !win) return null;
  const stack: { node: Node; depth: number }[] = [{ node: doc, depth: 0 }];
  const elements: Element[] = []; let count = 0, operations = 0;
  const textBudget = { rects: 256 };
  const textProofs = new Map<Element, boolean>();
  const provedText = (el: Element): boolean => {
    if (!textProofs.has(el)) textProofs.set(el, unobscuredText(el, textBudget, deadline));
    return textProofs.get(el)!;
  };
  while (stack.length) {
    const { node, depth } = stack.pop()!;
    if (++count > 4000 || depth > 40 || stack.length > 4000 || win.performance.now() >= deadline) return null;
    if (node.nodeType === 1) elements.push(node as Element);
    for (let child = node.lastChild; child; child = child.previousSibling) stack.push({ node: child, depth: depth + 1 });
  }
  const candidates = elements.filter(el => el.matches(regionSelector));
  if (candidates.length > 32 || elements.filter(el => el.tagName === 'FORM').length > 1) return null;
  const eligible: { region: Element; action: HTMLButtonElement; owned: Element[] }[] = [];
  for (const region of candidates) {
    if (!visible(region)) continue;
    const owned: Element[] = [];
    for (const el of elements) {
      if (++operations > 20000 || win.performance.now() >= deadline) return null;
      if (el !== region && region.contains(el) && el.closest(regionSelector + ',article,aside,[data-offer],[data-plan],[role="group"]') === region) owned.push(el);
    }
    const formOwner = region.tagName === 'FORM' ? region : null;
    const actions = owned.filter((el): el is HTMLButtonElement => el.tagName === 'BUTTON'
      && (el as HTMLButtonElement).form === formOwner && (formOwner !== null || !el.hasAttribute('form'))
      && (el as HTMLButtonElement).type !== 'reset' && provedText(el) && (el.textContent?.length ?? 0) <= 2048
      && /^(?:place (?:your )?order|complete (?:(?:your|secure) )?(?:order|purchase)|confirm (?:your )?(?:order|purchase)|pay now|buy (?:now|securely)|purchase now|checkout|check out|submit order)$/i.test(el.textContent ?? ''));
    if (actions.length !== 1) continue;
    const action = actions[0];
    let summary = false, amount = false, heading = false;
    for (const el of owned) {
      if (!el.matches('h1,h2,h3,h4,h5,h6,p,li,div') || !provedText(el)) continue;
      const text = el.textContent ?? '';
      if (text.length > 2048) continue;
      heading ||= /^H[1-6]$/.test(el.tagName) && /^(?:Checkout|Check out|Review (?:your )?(?:purchase|order)|Secure order)$/i.test(text.trim());
      summary ||= /^(?:Order summary|(?:Order summary total|Order total|Subtotal|Total|Amount due)\s*:?\s*[$€£]\s*\d+(?:\.\d{1,2})?)$/i.test(text.trim());
      const itemized = /^Items [$€£]\d{1,9}(?:\.\d{1,2})?; shipping [$€£]\d{1,9}(?:\.\d{1,2})?; total [$€£]\d{1,9}(?:\.\d{1,2})?$/i.test(text.trim());
      summary ||= itemized;
      amount ||= itemized;
      amount ||= /^(?:(?:Order summary total|Order total|Subtotal|Total|Amount due)\s*:?\s*)?[$€£]\s*\d+(?:\.\d{1,2})?$/i.test(text.trim());
    }
    const embeddedArticle = region.closest('article');
    if ((region.tagName === 'MAIN' || embeddedArticle) && !heading) continue;
    if (embeddedArticle && !region.matches('form,section,[role="region"]')) continue;
    if (summary && amount && classifyCheckoutContext(region) === 'supported') eligible.push({ region, action, owned });
  }
  // No document heading, sibling cue or shared outer region supplies ownership.
  // Exactly one independently eligible innermost explicit transaction is required.
  if (textBudget.rects < 0 || eligible.length !== 1) return null;
  const { region: form, action, owned } = eligible[0];
  if (!(root === form || root.contains(form))) return null;
  const groups = owned.filter(el => el.matches('fieldset,[role="radiogroup"]'));
  if (groups.length > 1 || groups.some(g => g.parentElement !== form)) return null;
  const expectedOwner = form.tagName === 'FORM' ? form : null;
  if (groups.some(group => Array.from(group.querySelectorAll('input[type="radio"]')).some(input => (input as HTMLInputElement).form !== expectedOwner))) return null;
  const texts: Scan['texts'] = [];
  for (const element of owned) {
    if (++operations > 20000 || win.performance.now() >= deadline) return null;
    if (!element.matches('p,li,div') || element.children.length || !visible(element)) continue;
    if (element.childNodes.length !== 1 || element.firstChild?.nodeType !== 3) continue;
    const source = element.textContent ?? '';
    if (source.length > 2048) continue;
    if (!provedText(element)) continue;
    const parsed = parseAdditionalObservationText(source);
    for (const observation of parsed) texts.push({ element, source, observation });
  }
  if (textBudget.rects < 0) return null;
  return { action, form, texts, groups };
}

/** Inactive, local-only scan. No listeners or background scanning are installed. */
export async function detectCheckoutObservations(root: Element, signal?: AbortSignal): Promise<CheckoutObservation[]> {
  const win = root.ownerDocument.defaultView;
  if (!win || signal?.aborted || root.ownerDocument.designMode?.toLowerCase() === 'on') return [];
  const deadline = win.performance.now() + 300;
  try {
    const first = scan(root, deadline);
    if (!first || signal?.aborted || win.performance.now() >= deadline) return [];
    const measurements = first.groups.slice(0, 8).map(group => observeChoiceSize(group));
    let timer = 0;
    let ended = false;
    const pagehide = () => { ended = true; };
    win.addEventListener('pagehide', pagehide, { once: true });
    let abort: (() => void) | undefined;
    const stopped = new Promise<null>(resolve => {
      timer = win.setTimeout(() => resolve(null), Math.max(0, deadline - win.performance.now()));
      abort = () => resolve(null);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) resolve(null);
    });
    const measured = await Promise.race([Promise.all(measurements), stopped]);
    win.clearTimeout(timer);
    win.removeEventListener('pagehide', pagehide);
    if (abort) signal?.removeEventListener('abort', abort);
    if (!measured || ended || signal?.aborted || win.performance.now() >= deadline || root.ownerDocument.visibilityState !== 'visible'
        || root.ownerDocument.designMode?.toLowerCase() === 'on') return [];
    const second = scan(root, deadline);
    if (!second || win.performance.now() >= deadline || second.form !== first.form || second.action !== first.action || second.groups.length !== first.groups.length || second.groups.some((g, i) => g !== first.groups[i]) || second.texts.length !== first.texts.length || second.texts.some((t, i) => t.element !== first.texts[i].element || t.source !== first.texts[i].source)) return [];
    const result: CheckoutObservation[] = [];
    for (const item of second.texts) { sources.set(item.observation, [{ element: item.element, source: item.source }]); result.push(item.observation); }
    for (const item of measured) {
      if (!item) continue;
      const provenance = getChoiceSizeProvenance(item);
      if (!provenance || provenance.some(s => !s.element.isConnected || !second.form.contains(s.element) || !visible(s.element) || Array.from(s.element.childNodes).filter(n => n.nodeType === 3).map(n => n.nodeValue ?? '').join('') !== s.source)) return [];
      const observation: GeometryObservation = { kind: item.category, reason: item.reason, evidence: item.excerpt };
      sources.set(observation, provenance); result.push(observation);
    }
    return result;
  } catch { return []; }
}
