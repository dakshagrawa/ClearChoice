import { recordSources } from './source-provenance';
import { makeFinding } from './dedupe';
import { hasSensitiveEvidence, hasSensitiveSourceEvidence } from './sensitive';
import { hasUnsafeUrlText } from '../shared/finding-dto';
import { hasLiteralPositiveAmount } from './checkout-billing';
import { indexCheckout, type CheckoutIndex } from './checkout-selection-index';
import type { Finding } from './types';

const paidSignal = /(?:[$€£]\s*\d+(?:[.,]\d{1,2})?|\b(?:paid|premium|protection|membership)\b)/i;
const freeOption = /^(?:free (?:premium )?(?:protection|membership)(?:,? no additional cost)?|(?:premium )?(?:protection|membership) at no additional cost)[.!]?$/i;
const zeroOption = /^(?:(?:gift wrapping|(?:premium )?(?:protection|membership)|premium)\s*[:—-]?\s*)?[$€£]\s*0(?:[.,]0{1,2})?(?:,? free)?[!]?$/i;
function legacyPaid(text: string): boolean {
  if (!paidSignal.test(text)) return false;
  const amounts = text.match(/[$€£]\s*\d[\d.,]*/g) ?? [];
  if (amounts.length) return hasLiteralPositiveAmount(text);
  return !freeOption.test(text) && !zeroOption.test(text);
}
function safe(text: string, borrowed = false): boolean {
  if (!text || hasSensitiveEvidence(text)) return false;
  if (!borrowed || !hasUnsafeUrlText(text)) return true;
  // Literal monetary slash tokens may establish a raw association. The original
  // complete source still goes through toScreenedCandidate and is withheld there.
  const tokens = text.split(/\s+/);
  return tokens.every((token, i) => {
    if (!hasUnsafeUrlText(token)) return true;
    const match = token.match(/^([$€£])?\d+(?:[.,]\d{1,2})?\/(?:mo|month|week|year)[.,;:!)]?$/i);
    return !!match && (!!match[1] || /^[$€£]$/.test(tokens[i - 1] ?? ''));
  });
}
export interface SelectedOffer { finding: Finding; offer: Element; control: HTMLInputElement; regions: Element[]; }
export function selectedOffers(root: Element, index: CheckoutIndex = indexCheckout(root), withheld?: Set<Element>): SelectedOffer[] {
  if (!index.valid) return [];
  const allIds = new Map<string, number>();
  const owners = new Map<string, Set<Element>>(); const labelsById = new Map<string, HTMLLabelElement[]>(); let refWork = 0;
  const idScope = root.isConnected ? root.ownerDocument : root;
  const idWalker = root.ownerDocument.createTreeWalker(idScope, NodeFilter.SHOW_ELEMENT);
  let idElement = idScope instanceof Element ? idScope : idWalker.nextNode() as Element | null;
  let idNodes = 0;
  while (idElement) {
    if (++idNodes > 4000) return [];
    const id = idElement.getAttribute('id');
    if (id) allIds.set(id, (allIds.get(id) ?? 0) + 1);
    if (idElement instanceof HTMLLabelElement) {
      const target = idElement.getAttribute('for');
      if (target) { if ((refWork += target.length) > 32000) return []; const labels = labelsById.get(target); if (!labels) labelsById.set(target, [idElement]); else if (labels.length < 2) labels.push(idElement); }
    }
    if (idElement instanceof HTMLInputElement && /^(checkbox|radio)$/i.test(idElement.type)) {
      for (const attr of ['aria-labelledby', 'aria-describedby']) {
        const raw = idElement.getAttribute(attr) ?? ''; if ((refWork += raw.length) > 32000) return [];
        for (const ref of raw.trim().split(/\s+/).filter(Boolean)) { let set = owners.get(ref); if (!set) { set = new Set(); owners.set(ref, set); } set.add(idElement); }
      }
    }
    idElement = idWalker.nextNode() as Element | null;
  }
  // Different references can overlap even when their IDs are individually unique.
  const overlapping = new Set<string>();
  for (const node of index.nodes) {
    const id = node.element.id; const own = owners.get(id);
    if (!id || !own) continue;
    let parent = node.parent;
    while (parent >= 0) {
      const ancestor = index.nodes[parent]; const otherId = ancestor.element.id; const other = owners.get(otherId);
      if (other && (own.size !== 1 || other.size !== 1 || [...own][0] !== [...other][0])) {
        overlapping.add(id); overlapping.add(otherId);
      }
      parent = ancestor.parent;
    }
  }
  const result: SelectedOffer[] = [];
  for (const node of index.nodes) {
    const control = node.element;
    if (!(control instanceof HTMLInputElement) || !/^(checkbox|radio)$/.test(control.type) || !control.checked) continue;
    if (control.id && allIds.get(control.id) !== 1) continue;
    const labels = [...(labelsById.get(control.id) ?? [])];
    const wrapper = control.closest('label');
    if (wrapper && (!wrapper.hasAttribute('for') || wrapper.getAttribute('for') === control.id) && !labels.includes(wrapper)) labels.push(wrapper);
    if (labels.length > 1 || labels.some(label => !index.byElement.has(label))) continue;
    const label = labels[0];
    if (label && (index.nodes[index.byElement.get(label)!].controls > 1 || label.querySelector('label,p,div,section,article,li,ul,ol,br'))) continue;
    if (label && label.getAttribute('for') && (!control.id || allIds.get(control.id) !== 1)) continue;
    const rawSources: (string | null)[] = label ? [index.nodes[index.byElement.get(label)!].raw] : [];
    const rawElements: Element[] = label ? [label] : [];
    let text = label ? index.nodes[index.byElement.get(label)!].text : '';
    let offer: Element = label ?? control;
    let sourceTextSafe = true;
    const names = (control.getAttribute('aria-labelledby') ?? '').trim().split(/\s+/).filter(Boolean);
    if (new Set(names).size !== names.length || names.some(id => allIds.get(id) !== 1 || index.ids.get(id)?.length !== 1 || owners.get(id)?.size !== 1 || overlapping.has(id))) continue;
    if (names.length) {
      if (names.some(id => { const el = index.ids.get(id)![0]; return index.nodes[index.byElement.get(el)!].controls > 0 || (el.matches('label') && el !== label) || !!el.querySelector('label,p,div,section,article,li,ul,ol,br'); })) continue;
      rawElements.push(...names.map(id => index.ids.get(id)![0]));
      rawSources.push(...names.map(id => index.nodes[index.byElement.get(index.ids.get(id)![0])!].raw));
      const namesText = names.map(id => index.nodes[index.byElement.get(index.ids.get(id)![0])!].text);
      sourceTextSafe = !namesText.some(item => !safe(item, true));
      text = [text, ...namesText].filter(Boolean).join(' ');
    }
    const refs = (control.getAttribute('aria-describedby') ?? '').trim().split(/\s+/).filter(Boolean);
    if (new Set(refs).size !== refs.length || refs.some(id => allIds.get(id) !== 1 || index.ids.get(id)?.length !== 1 || owners.get(id)?.size !== 1 || overlapping.has(id))) continue;
    if (refs.length) {
      if (refs.some(id => { const el = index.ids.get(id)![0]; return index.nodes[index.byElement.get(el)!].controls > 0 || (el.matches('label') && el !== label) || !!el.querySelector('label,p,div,section,article,li,ul,ol,br'); })) continue;
      rawElements.push(...refs.map(id => index.ids.get(id)![0]));
      rawSources.push(...refs.map(id => index.nodes[index.byElement.get(index.ids.get(id)![0])!].raw));
      const descriptions = refs.map(id => index.nodes[index.byElement.get(index.ids.get(id)![0])!].text);
      sourceTextSafe &&= !descriptions.some(item => !safe(item, true));
      text = [text, ...descriptions].filter(Boolean).join(' ');
      let candidate = control.parentElement;
      while (candidate && index.byElement.has(candidate)) {
        const ci = index.byElement.get(candidate)!;
        if (index.nodes[ci].controls === 1 && refs.every(id => candidate!.contains(index.ids.get(id)![0]))) {
          if (!/^(BODY|MAIN|FORM|SECTION)$/.test(candidate.tagName)) offer = candidate;
          break;
        }
        candidate = candidate.parentElement;
      }
    }
    if (withheld && rawSources.length > 1 && (rawSources.some(source => source === null)
        || rawSources.reduce<number>((n, source) => n + (source?.length ?? 0), 0) > 2048
        || rawSources.some(source => source !== null && hasSensitiveSourceEvidence(source, true)))) {
      // The already-validated source association remains authoritative even when no offer finding is emitted.
      for (const element of rawElements) withheld.add(element);
    }
    if (!sourceTextSafe || !safe(text)) continue;
    const amounts = text.match(/(?:[$€£]\s*\d[\d.,]*|(?<![\d.,])\b\d[\d.,]*\s*(?:USD|EUR|GBP)\b)/gi) ?? [];
    if (amounts.filter(amount => hasLiteralPositiveAmount(amount)).length > 1) continue;
    if (!safe(text) || (!legacyPaid(text) && !hasLiteralPositiveAmount(text))) continue;
    const regions = refs.length ? (offer !== control && offer !== label ? refs.map(id => index.ids.get(id)![0]) : []) : [offer];
    result.push({ control, offer, regions, finding: recordSources(makeFinding('preselected-addon', 'checked-paid-control', 'notice', 'Currently selected paid option', 'This option is currently selected and may add a cost. Review it before continuing.', text, node.path), rawSources, rawElements) });
  }
  return result;
}
