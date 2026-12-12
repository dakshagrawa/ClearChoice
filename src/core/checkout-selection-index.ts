import { hasTextboxRole } from './editable-role';
import { normalizeVisibleText } from './normalize';

export interface IndexedNode { element: Element; parent: number; end: number; text: string; raw: string | null; controls: number; path: string; }
export interface CheckoutIndex { nodes: IndexedNode[]; byElement: Map<Element, number>; ids: Map<string, Element[]>; valid: boolean; }
const excluded = 'script,style,template,noscript,textarea,select,option,[contenteditable],[data-clearchoice-ignore],[data-clearchoice-panel],[inert]';
// One bounded post-order walk; no field values or editable text are inspected.
export function indexCheckout(root: Element): CheckoutIndex {
  return walkCheckout(root, { chars: 0, operations: 0, nodes: 0 });
}

export function checkoutSourcesMatch(root: Element, expected: ReadonlyMap<Element, string>): boolean {
  if (root.ownerDocument.designMode?.toLowerCase() === 'on') return false;
  const pending = new Map(expected);
  const work = { chars: 0, operations: 0, nodes: 0 };
  for (const element of pending.keys()) {
    if (!element.isConnected || element.ownerDocument !== root.ownerDocument || !root.contains(element)) return false;
  }
  // Process ancestors first, so overlapping source subtrees share one bounded walk.
  const ordered = [...pending.keys()].sort((a, b) => a === b ? 0
    : (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 ? -1 : 1);
  for (const element of ordered) {
    if (!pending.has(element)) continue;
    const index = walkCheckout(element, work, true);
    if (!index.valid || !index.byElement.has(element)) return false;
    for (const node of index.nodes) {
      if (!pending.has(node.element)) continue;
      if (node.raw !== pending.get(node.element)) return false;
      pending.delete(node.element);
    }
  }
  return pending.size === 0;
}

function walkCheckout(root: Element, work: { chars: number; operations: number; nodes: number }, sourceOnly = false): CheckoutIndex {
  const nodes: IndexedNode[] = []; const byElement = new Map<Element, number>(); const ids = new Map<string, Element[]>();
  let valid = true;
  function visit(el: Element, parent: number, depth: number, path: string): number {
    if (++work.operations > 8000 || work.nodes >= 4000 || depth > 40) { valid = false; return -1; }
    if (el.matches(excluded) || hasTextboxRole(el) || el.hasAttribute('hidden') || el.getAttribute('aria-hidden')?.toLowerCase() === 'true') return -1;
    try { const s = el.ownerDocument.defaultView?.getComputedStyle(el); if (!s || s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse' || Number.parseFloat(s.opacity) === 0) return -1; } catch { return -1; }
    const i = nodes.length; const entry: IndexedNode = { element: el, parent, end: i, text: '', raw: '', controls: 0, path }; nodes.push(entry); byElement.set(el, i);
    work.nodes++;
    const id = el.getAttribute('id'); if (id) { const entries = ids.get(id); if (!entries) ids.set(id, [el]); else if (entries.length === 1) entries.push(el); }
    if (el instanceof HTMLInputElement) { entry.controls = /^(checkbox|radio)$/i.test(el.type) ? 1 : 0; return i; }
    const parts: string[] = []; const rawParts: string[] = []; let rawLength = 0; let rawComplete = true;
    const addRaw = (raw: string | null) => { if (raw === null || (rawLength += raw.length) > 2048) { rawComplete = false; return; } if (rawComplete) rawParts.push(raw); };
    const tagCounts = new Map<string, number>();
    for (const child of el.childNodes) {
      if (!valid || ++work.operations > 12000) { valid = false; break; }
      if (child.nodeType === Node.TEXT_NODE) { const text = child.nodeValue ?? ''; work.chars += text.length; if (work.chars > 32000) { valid = false; break; } parts.push(text); addRaw(text); }
      else if (child instanceof Element) { const tag = child.tagName.toLowerCase(); const position = (tagCounts.get(tag) ?? 0) + 1; tagCounts.set(tag, position);
        const escape = globalThis.CSS?.escape ?? ((value: string) => value.replace(/[^a-zA-Z0-9_-]/g, '\\$&'));
        const childPath = child.id ? `#${escape(child.id)}` : `${path} > ${tag}:nth-of-type(${position})`;
        const ci = visit(child, i, depth + 1, childPath); if (ci >= 0) { parts.push(nodes[ci].text); addRaw(nodes[ci].raw); entry.controls += nodes[ci].controls; } }
    }
    entry.raw = rawComplete ? rawParts.join('') : null;
    const joined = rawComplete ? parts.join(' ') : '';
    entry.text = joined.length <= 2048 ? normalizeVisibleText(joined) : ''; entry.end = nodes.length - 1; return i;
  }
  // Refuse roots beneath excluded, hidden or extension-owned ancestors.
  let ancestorsChecked = 0;
  for (let p = root.parentElement; p; p = p.parentElement) {
    if (++ancestorsChecked > 40) return { nodes, byElement, ids, valid: false };
    if (!sourceOnly) work.operations++;
    if (p.matches(excluded) || hasTextboxRole(p) || p.hasAttribute('hidden') || p.getAttribute('aria-hidden')?.toLowerCase() === 'true') return { nodes, byElement, ids, valid: false };
    try { const s = p.ownerDocument.defaultView?.getComputedStyle(p); if (!s || s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse' || Number.parseFloat(s.opacity) === 0) return { nodes, byElement, ids, valid: false }; } catch { return { nodes, byElement, ids, valid: false }; }
  }
  if (sourceOnly) { visit(root, -1, 0, ''); return { nodes, byElement, ids, valid }; }
  // Compute the root path once, refusing an unbounded external sibling walk.
  const ancestors: Element[] = []; for (let p: Element | null = root; p; p = p.parentElement) { ancestors.push(p); if (p.id) break; }
  let base = ''; const escape = globalThis.CSS?.escape ?? ((value: string) => value.replace(/[^a-zA-Z0-9_-]/g, '\\$&'));
  for (const el of ancestors.reverse()) {
    if (el.id) { base = `#${escape(el.id)}`; continue; }
    const tag = el.tagName.toLowerCase(); let position = 1;
    if (el.parentElement) { position = 0; for (const sibling of el.parentElement.children) { if (++work.operations > 12000) return { nodes, byElement, ids, valid: false }; if (sibling.tagName === el.tagName) position++; if (sibling === el) break; } }
    const part = el.parentElement ? `${tag}:nth-of-type(${position})` : tag; base = base ? `${base} > ${part}` : part;
  }
  visit(root, -1, 0, base); return { nodes, byElement, ids, valid };
}
