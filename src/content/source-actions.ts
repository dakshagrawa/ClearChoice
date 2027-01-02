import { findingSources, findingSourceElements } from '../core/source-provenance';
import { hasTextboxRole } from '../core/editable-role';
import { toLiveCandidate } from '../shared/live-findings';
import type { ViewFinding } from './observations';
const overlays = new WeakSet<Node>();
let retireActive: (() => void) | undefined;
export function clearSourceActions(): void { retireActive?.(); }
export function isOwnedSourceMutation(record: MutationRecord): boolean {
  if (overlays.has(record.target)) return true;
  return record.type === 'childList' && [...record.addedNodes, ...record.removedNodes].length > 0
    && [...record.addedNodes, ...record.removedNodes].every(node => overlays.has(node));
}
// Mirror the original source walk: concatenate original text, skip fields and
// excluded subtrees, and refuse incomplete/over-budget snapshots. Never read values.
function snapshot(element: Element): string | null {
  const excluded = 'script,style,template,noscript,textarea,select,option,[contenteditable],[data-clearchoice-ignore],[data-clearchoice-panel],[inert]';
  if (element.matches('input,textarea,select,option,[contenteditable]')) return null;
  let budget = 0; let length = 0; let failed = false;
  const visible = (el: Element) => {
    // A previously accepted source or its ancestors may become editable
    // before a click or an active outline's mutation recheck.
    if (el.matches(excluded) || hasTextboxRole(el) || el.hasAttribute('hidden') || el.getAttribute('aria-hidden')?.toLowerCase() === 'true') return false;
    const style = el.ownerDocument.defaultView?.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) !== 1
      || !(Number.parseFloat(style.fontSize) > 0) || style.contentVisibility === 'hidden') return false;
    // Only known opaque effective glyph paint is supported. Inherited text fill,
    // shadows/strokes, clipping and transformed coordinate spaces cannot prove
    // that the original accepted text remains visible.
    const opaque = (value: string) => /^rgb\(\s*(?:\d+(?:\.\d+)?%?\s*,\s*){2}\d+(?:\.\d+)?%?\s*\)$/i.test(value);
    return opaque(style.color) && opaque(style.getPropertyValue('-webkit-text-fill-color'))
      && style.textShadow === 'none' && style.getPropertyValue('-webkit-text-stroke-width') === '0px'
      && style.clipPath === 'none' && style.clip === 'auto' && style.filter === 'none' && style.maskImage === 'none'
      && style.transform === 'none' && style.translate === 'none' && style.rotate === 'none' && style.scale === 'none' && style.perspective === 'none'
      && style.overflowX === 'visible' && style.overflowY === 'visible';
  };
  for (let parent: Element | null = element; parent; parent = parent.parentElement) if (++budget > 40 || !visible(parent)) return null;
  const visit = (node: Node, depth: number): string => {
    if (++budget > 4000 || depth > 40) { failed = true; return ''; }
    if (node.nodeType === Node.TEXT_NODE) { const text = node.nodeValue ?? ''; length += text.length; if (length > 2048) failed = true; return text; }
    if (!(node instanceof Element) || !visible(node) || node.tagName === 'INPUT') return '';
    let text = ''; for (const child of node.childNodes) { if (failed) break; text += visit(child, depth + 1); } return text;
  };
  try { const rect = element.getBoundingClientRect(); const win = element.ownerDocument.defaultView;
    if (!win || ![rect.left,rect.top,rect.right,rect.bottom,rect.width,rect.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.bottom <= 0 || rect.left >= win.innerWidth || rect.top >= win.innerHeight) return null;
    const text = visit(element, 0); return failed ? null : text; } catch { return null; }
}
export function createSourceActions(findings: readonly ViewFinding[], live: () => boolean = () => true): { show: (id: string) => boolean; stop: () => void } {
  clearSourceActions();
  const doc = document;
  // Browser-provided opaque navigation identity avoids retaining checkout URLs.
  // Without Navigation API identity, passive source actions conservatively abstain.
  const navigation = (window as Window & { navigation?: EventTarget & { currentEntry?: { key: string } } }).navigation;
  const entryKey = navigation?.currentEntry?.key;
  const entries = new Map(findings.map(finding => [finding.id, { finding, raw: findingSources(finding), elements: findingSourceElements(finding) }]));
  let active = true; let nodes: HTMLElement[] = []; let timer: ReturnType<typeof setTimeout> | undefined;
  let observer: MutationObserver | undefined; let current: string | undefined;
  const valid = (id: string) => {
    if (doc.designMode?.toLowerCase() === 'on') return false;
    const entry = entries.get(id);
    if (!active || !live() || (document !== doc || !entryKey || navigation?.currentEntry?.key !== entryKey) || !entry?.raw?.length || entry.raw.length !== entry.elements?.length) return false;
    return entry.elements.every((element, index) => element.ownerDocument === doc && element.isConnected && element.getRootNode() === doc
      && entry.raw![index] !== null && snapshot(element) === entry.raw![index]
      && !!toLiveCandidate({ ...entry.finding, evidence: entry.raw![index]! }, 'source-action'));
  };
  const clearOverlay = () => { observer?.disconnect(); observer = undefined; if (timer) clearTimeout(timer); timer = undefined; for (const node of nodes) node.remove(); nodes = []; current = undefined; window.removeEventListener('scroll', position, true); window.removeEventListener('resize', position); };
  const position = () => {
    if (!current || !valid(current)) { clearOverlay(); return; }
    entries.get(current)!.elements!.forEach((element, index) => {
      const rect = element.getBoundingClientRect();
      const node = nodes[index];
      node.style.left = `${rect.left - 3}px`; node.style.top = `${rect.top - 3}px`;
      node.style.width = `${rect.width + 6}px`; node.style.height = `${rect.height + 6}px`;
    });
  };
  const stop = () => { if (!active) return; active = false; clearOverlay(); entries.clear(); for (const event of ['pagehide','popstate','hashchange']) window.removeEventListener(event, stop); navigation?.removeEventListener('currententrychange', stop); navigation?.removeEventListener('navigate', stop); if (retireActive === stop) retireActive = undefined; };
  const show = (id: string): boolean => {
    clearOverlay();
    if (!valid(id)) return false;
    const entry = entries.get(id)!;
    entry.elements![0].scrollIntoView?.({ block: 'center', behavior: 'instant' });
    if (!valid(id)) return false;
    nodes = entry.elements!.map(() => {
      const node = doc.createElement('div'); overlays.add(node);
      node.dataset.clearchoiceSourceOutline = ''; node.setAttribute('aria-hidden', 'true');
      node.style.cssText = 'all:initial;position:fixed;box-sizing:border-box;pointer-events:none!important;z-index:2147483646;border:2.5px solid #1f51b5;border-radius:8px;box-shadow:0 0 0 4px rgba(31,81,181,0.16);';
      doc.documentElement.append(node); return node;
    });
    current = id; position();
    observer = new MutationObserver(records => { if (records.some(record => !isOwnedSourceMutation(record)) && !valid(id)) clearOverlay(); });
    observer.observe(doc, { subtree: true, childList: true, characterData: true, attributes: true });
    window.addEventListener('scroll', position, true); window.addEventListener('resize', position);
    timer = setTimeout(clearOverlay, 4000); return true;
  };
  for (const event of ['pagehide','popstate','hashchange']) window.addEventListener(event, stop);
  navigation?.addEventListener('currententrychange', stop); navigation?.addEventListener('navigate', stop);
  retireActive = stop;
  return { show, stop };
}
