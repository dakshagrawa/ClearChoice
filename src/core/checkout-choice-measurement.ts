import { hasSensitiveEvidence } from './sensitive';
import { hasTextboxRole } from './editable-role';
import { hasUnsafeFindingEvidenceUrlText } from '../shared/finding-evidence-safety';
import { isOwnedPanelElement } from './owned-panel';

/** Local observation only; not a protocol finding or scan input. */
export interface ChoiceSizeObservation {
  category: 'visible-choice-imbalance';
  reason: 'measured-choice-size-difference';
  excerpt: string;
}

/** Compare unrounded areas in CSS pixels, including the 2:1 boundary. */
export function compareChoiceAreas(w1: number, h1: number, w2: number, h2: number): boolean {
  if (![w1, h1, w2, h2].every(v => Number.isFinite(v) && v > 0)) return false;
  const a = w1 * h1, b = w2 * h2;
  return Number.isFinite(a) && Number.isFinite(b) && Math.max(a, b) >= 2 * Math.min(a, b);
}

export type ChoiceSource = { element: Element; source: string };
const provenance = new WeakMap<ChoiceSizeObservation, readonly ChoiceSource[]>();
export function getChoiceSizeProvenance(observation: ChoiceSizeObservation): readonly ChoiceSource[] | undefined { return provenance.get(observation); }

function hitOutsidePanel(doc: Document, x: number, y: number): Element | null {
  if (typeof doc.elementsFromPoint === 'function') {
    const stack = doc.elementsFromPoint(x, y);
    const nonPanel = stack.find(el => !isOwnedPanelElement(el));
    if (nonPanel) return nonPanel;
    if (stack.length > 0) return null;
  }
  return doc.elementFromPoint(x, y);
}

/** Only Chromium's opaque legacy rgb serialization is accepted. */
export function hasOpaqueGlyphFill(style: CSSStyleDeclaration): boolean {
  const opaque = (value: string) => /^rgb\(\s*(?:\d+(?:\.\d+)?%?\s*,\s*){2}\d+(?:\.\d+)?%?\s*\)$/i.test(value);
  return opaque(style.color) && opaque(style.getPropertyValue('-webkit-text-fill-color')) && style.textShadow === 'none' && style.getPropertyValue('-webkit-text-stroke-width') === '0px';
}

type Snapshot = { formOwners: (HTMLFormElement | null)[]; labelElements: Element[]; labels: string[]; boxes: number[][]; viewport: number[]; identities: Element[]; groupSignature: string };

/**
 * Measures only explicit, simple, exclusive wrapping label click targets. This
 * deliberately abstains on separate labels and rich markup. No DOM, coordinates,
 * or unscreened text escapes this call. CSS-pixel bounds are viewport-relative.
 */
export async function observeChoiceSize(group: Element): Promise<ChoiceSizeObservation | null> {
  const doc = group.ownerDocument;
  const win = doc.defaultView;
  if (!win || !group.isConnected || group.getRootNode() !== doc) return null;
  const getSnapshot = (): Snapshot | null => {
    if (doc.designMode?.toLowerCase() === 'on') return null;
    if (!group.isConnected || !(group.matches('[role="radiogroup"]') || group.matches('fieldset'))) return null;
    // The legend is read before label checks below. Exclude the group and its
    // ancestors first so inherited editable text never reaches that getter.
    let depth = 0;
    for (let ancestor: Element | null = group; ancestor; ancestor = ancestor.parentElement) {
      if (++depth > 16 || ancestor.hasAttribute('contenteditable') || hasTextboxRole(ancestor)) return null;
    }
    // Bound traversal before inspecting content; no implicit ancestor grouping.
    const nodes: Element[] = [];
    const walker = doc.createTreeWalker(group, 1);
    while (walker.nextNode()) { nodes.push(walker.currentNode as Element); if (nodes.length > 16) return null; }
    const radios = nodes.filter(e => e.matches('input[type="radio"], [role="radio"]'));
    if (radios.length !== 2 || radios.some(e => !(e instanceof win.HTMLInputElement) || e.type !== 'radio')) return null;
    if (nodes.some(e => e.hasAttribute('aria-owns') || hasTextboxRole(e) || e.matches('fieldset, [role="radiogroup"], button, select, textarea, [contenteditable], [role="button"]'))) return null;
    if (group.closest('[aria-owns]')) return null;
    // Resolve all ownership references using attributes only, with strict bounds.
    // Unknown or ambiguous IDs cannot prove this group is exclusively owned.
    const ids = new Map<string, Element>();
    const references: string[] = [];
    const documentWalker = doc.createTreeWalker(doc, 1);
    let count = 0, owners = 0;
    while (documentWalker.nextNode()) {
      if (++count > 4000) return null;
      const element = documentWalker.currentNode as Element;
      const id = element.getAttribute('id');
      if (id) {
        if (id.length > 256 || ids.has(id)) return null;
        ids.set(id, element);
      }
      const owns = element.getAttribute('aria-owns');
      if (owns !== null) {
        if (++owners > 128 || owns.length > 8192) return null;
        const tokens = owns.trim() ? owns.trim().split(/\s+/) : [];
        references.push(...tokens);
        if (references.length > 128 || tokens.some(token => token.length > 256)) return null;
      }
    }
    for (const id of references) {
      const target = ids.get(id);
      if (!target || target.contains(group) || group.contains(target)) return null;
    }
    if (group.matches('fieldset') && (group as HTMLFieldSetElement).disabled) return null;
    if (group.matches('fieldset') && !Array.from(group.children).some(e => e.tagName === 'LEGEND' && !!e.textContent?.trim())) return null;
    const inputs = radios as HTMLInputElement[];
    // Native grouping uses the actual form owner, including explicit overrides.
    // Two standalone null owners are valid; null is never a checkout form.
    const formOwners = inputs.map(input => input.form);
    if (formOwners[0] !== formOwners[1]) return null;
    if (!inputs[0].name || inputs[0].name !== inputs[1].name || inputs.some(e => e.disabled || e.matches(':disabled'))) return null;
    const labels: string[] = [], labelElements: Element[] = [], boxes: number[][] = [];
    const unsafeStyle = (el: Element): boolean => {
      const s = win.getComputedStyle(el);
      return s.display === 'none' || s.visibility !== 'visible' || Number(s.opacity) !== 1 || s.transform !== 'none' || s.translate !== 'none' || s.rotate !== 'none' || s.scale !== 'none' || s.perspective !== 'none' || s.clipPath !== 'none' || s.clip !== 'auto' || s.filter !== 'none' || s.maskImage !== 'none' || s.borderRadius !== '0px' || s.overflowX !== 'visible' || s.overflowY !== 'visible' || s.contentVisibility === 'hidden';
    };
    for (const input of inputs) {
      const label = input.parentElement;
      if (!label || label.tagName !== 'LABEL' || !group.contains(label) || input.labels?.length !== 1 || input.labels[0] !== label) return null;
      if (input.hasAttribute('aria-label') || input.hasAttribute('aria-labelledby') || label.hasAttribute('aria-label') || label.hasAttribute('aria-labelledby')) return null;
      // No descendant markup, nested/foreign labels, borrowed text or field values.
      if (label.children.length !== 1 || label.firstElementChild !== input) return null;
      if (label.closest('[hidden], [inert], [aria-hidden="true"], [contenteditable]')) return null;
      for (let el: Element | null = label; el; el = el.parentElement) {
        if (unsafeStyle(el) || el.hasAttribute('hidden') || el.hasAttribute('inert') || el.getAttribute('aria-hidden') === 'true') return null;
      }
      if (unsafeStyle(input) || input.closest('[hidden], [inert], [aria-hidden="true"], [contenteditable]')) return null;
      const textNodes = Array.from(label.childNodes).filter(n => n.nodeType === 3);
      if (textNodes.length !== 1) return null;
      const text = textNodes[0].textContent ?? '';
      if (!text || text !== text.trim() || text.length > 2048 || /[\p{Cc}\p{Cf}“”]/u.test(text) || hasSensitiveEvidence(text) || hasUnsafeFindingEvidenceUrlText(text)) return null;
      const textStyle = win.getComputedStyle(label);
      if (!(parseFloat(textStyle.fontSize) > 0) || !hasOpaqueGlyphFill(textStyle)) return null;
      if (['::before', '::after'].some(pseudo => !['none', 'normal'].includes(win.getComputedStyle(label, pseudo).content))) return null;
      const rect = label.getBoundingClientRect();
      const box = [rect.left, rect.top, rect.right, rect.bottom];
      if (!box.every(Number.isFinite) || rect.width <= 0 || rect.height <= 0 || rect.left < 0 || rect.top < 0 || rect.right > win.innerWidth || rect.bottom > win.innerHeight) return null;
      const range = doc.createRange();
      range.selectNodeContents(textNodes[0]);
      const textRects = Array.from(range.getClientRects());
      const eps = win.devicePixelRatio > 1 ? 1 / win.devicePixelRatio : 0;
      if (!textRects.length || textRects.some(r => r.width <= 0 || r.height <= 0 || r.left < rect.left - eps || r.right > rect.right + eps || r.top < rect.top - eps || r.bottom > rect.bottom + eps)) return null;
      const dx = Math.min(1, rect.width / 4), dy = Math.min(1, rect.height / 4);
      const points = [[(rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2], [rect.left + dx, rect.top + dy], [rect.right - dx, rect.top + dy], [rect.left + dx, rect.bottom - dy], [rect.right - dx, rect.bottom - dy]];
      if (points.some(([x, y]) => { const hit = hitOutsidePanel(doc, x, y); return !hit || !(hit === label || label.contains(hit)); })) return null;
      labels.push(text); labelElements.push(label); boxes.push(box);
    }
    if (labels[0] === labels[1]) return null;
    const [a, b] = boxes;
    if (a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]) return null;
    return { formOwners, labels, labelElements, boxes, viewport: [win.innerWidth, win.innerHeight, win.devicePixelRatio, win.scrollX, win.scrollY, win.visualViewport?.scale ?? 1], identities: [group, ...nodes], groupSignature: JSON.stringify([group.tagName, group.getAttribute('role'), inputs[0].name, inputs[1].name]) };
  };
  try {
    const snapshots = await new Promise<[Snapshot, Snapshot] | null>(resolve => {
      let frame = 0, settled = false;
      const deadline = win.performance.now() + 300;
      const finish = (value: [Snapshot, Snapshot] | null) => {
        if (settled) return;
        settled = true;
        win.cancelAnimationFrame(frame);
        win.clearTimeout(timer);
        doc.removeEventListener('visibilitychange', onVisibility);
        win.removeEventListener('pagehide', onPageHide);
        resolve(value);
      };
      const onVisibility = () => { if (doc.visibilityState !== 'visible') finish(null); };
      const onPageHide = () => finish(null);
      const timer = win.setTimeout(() => finish(null), 300);
      doc.addEventListener('visibilitychange', onVisibility);
      win.addEventListener('pagehide', onPageHide);
      if (doc.visibilityState !== 'visible') { finish(null); return; }
      try {
        frame = win.requestAnimationFrame(() => {
          try {
            if (win.performance.now() >= deadline) { finish(null); return; }
            const first = getSnapshot();
            if (!first) { finish(null); return; }
            frame = win.requestAnimationFrame(() => {
              try {
                if (win.performance.now() >= deadline) { finish(null); return; }
                const second = getSnapshot();
                finish(second && win.performance.now() < deadline ? [first, second] : null);
              } catch { finish(null); }
            });
          } catch { finish(null); }
        });
      } catch { finish(null); }
    });
    if (!snapshots) return null;
    const [first, second] = snapshots;
    if (!first || !second || first.groupSignature !== second.groupSignature || first.formOwners.some((owner, i) => owner !== second.formOwners[i]) || first.identities.length !== second.identities.length || first.identities.some((v, i) => v !== second.identities[i]) || first.labels.some((v, i) => v !== second.labels[i]) || first.viewport.some((v, i) => v !== second.viewport[i]) || first.boxes.some((box, i) => box.some((edge, j) => Math.abs(edge - second.boxes[i][j]) > 0.25))) return null;
    const [a, b] = second.boxes;
    const [firstA, firstB] = first.boxes;
    if (!compareChoiceAreas(firstA[2] - firstA[0], firstA[3] - firstA[1], firstB[2] - firstB[0], firstB[3] - firstB[1]) || !compareChoiceAreas(a[2] - a[0], a[3] - a[1], b[2] - b[0], b[3] - b[1])) return null;
    const firstLarger = (a[2] - a[0]) * (a[3] - a[1]) > (b[2] - b[0]) * (b[3] - b[1]);
    if (((firstA[2] - firstA[0]) * (firstA[3] - firstA[1]) > (firstB[2] - firstB[0]) * (firstB[3] - firstB[1])) !== firstLarger) return null;
    const excerpt = `“${second.labels[firstLarger ? 0 : 1]}” has at least twice the visible label area of “${second.labels[firstLarger ? 1 : 0]}”.`;
    if (excerpt.length > 160) return null;
    const observation: ChoiceSizeObservation = { category: 'visible-choice-imbalance', reason: 'measured-choice-size-difference', excerpt };
    provenance.set(observation, second.labelElements.map((element, i) => ({ element, source: second.labels[i] })));
    return observation;
  } catch { return null; }
}
