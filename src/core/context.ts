import { hasTextboxRole } from './editable-role';
import { hasSensitiveEvidence } from './sensitive';
import type { ContextStatus } from './types';

export interface CheckoutContextAssessment {
  status: 'supported' | 'uncertain' | 'unsupported';
  reason: 'transaction' | 'partial_evidence' | 'inaccessible' | 'language' | 'limit' | 'no_evidence';
  cues: { action: boolean; summary: boolean; option: boolean };
  nodesVisited: number;
  textCharacters: number;
  operations: number;
}

const NODE_LIMIT = 4000;
const TEXT_LIMIT = 32000;
const UNIT_LIMIT = 2048;
const OPERATION_LIMIT = 100000;
const CUE_LIMIT = 32;
const REGION_DEPTH_LIMIT = 32;
const ACTION = /\b(?:place\s+(?:your\s+)?order|complete\s+(?:(?:your|secure)\s+)?(?:order|purchase)|confirm\s+(?:your\s+)?(?:order|purchase)|pay\s+now|buy\s+(?:now|securely)|purchase\s+now|checkout|check\s+out|submit\s+order)\b/i;
const SUMMARY = /\b(?:order\s+summary|order\s+total|subtotal|total|amount\s+due)\b/i;
const OPTION = /\b(?:choose|select)\s+(?:an?\s+)?(?:offer|option|plan)\b/i;
const HEADING = /\b(?:checkout|check\s+out|review\s+(?:your\s+)?(?:order|purchase)|secure\s+order)\b/i;
const AMOUNT = /(?:[$€£]\s*\d|\b\d+(?:[.,]\d{2})?\s*(?:usd|eur|gbp)\b)/i;
const BLOCK = /^(?:P|H1|H2|H3|H4|H5|H6|LI|LABEL|BUTTON|DIV|SECTION|MAIN|ARTICLE|FORM|ASIDE|FIELDSET|TD|TH)$/;
const EXCLUDED = /^(?:SCRIPT|STYLE|TEMPLATE|TEXTAREA|SELECT|OPTION|NOSCRIPT|BLOCKQUOTE|PRE|CODE)$/;
const SPLIT_WORDS = new Set(['checkout', 'subtotal']);

type RecordNode = {
  el: Element; parent: number; text: string; inAction: boolean; action: boolean; disabled: boolean;
  summary: boolean; amount: boolean; heading: boolean; anyHeading: boolean;
  end: number; regionRoot: number; nearestForm: number; associatedForm: number; refs: number[]; matchedAction: boolean;
  summaries: number[]; amounts: number[]; headings: number[]; overflow: boolean; sensitiveSubtree: boolean;
};

// Join inline fragments without losing either split words or phrase boundaries.
function joinText(left: string, right: string): string {
  if (!left || !right || /\s$/.test(left) || /^\s/.test(right)) return left + right;
  const a = left.match(/[a-z]+$/i)?.[0] ?? '';
  const b = right.match(/^[a-z]+/i)?.[0] ?? '';
  return left + (a && b && !SPLIT_WORDS.has((a + b).toLowerCase()) ? ' ' : '') + right;
}

export function assessCheckoutContext(root: Element): CheckoutContextAssessment {
  const cues = { action: false, summary: false, option: false };
  let nodesVisited = 0;
  let textCharacters = 0;
  let operations = 0;
  let limited = false;
  let inaccessible = false;
  let languageExcluded = false;
  const work = (n = 1) => { operations += n; if (operations > OPERATION_LIMIT) { operations = OPERATION_LIMIT; limited = true; } };
  const result = (status: CheckoutContextAssessment['status'], reason: CheckoutContextAssessment['reason']): CheckoutContextAssessment =>
    ({ status, reason, cues, nodesVisited, textCharacters, operations });
  function permitted(el: Element): boolean {
    work();
    const lang = el.getAttribute('lang')?.trim().toLowerCase();
    if (lang && !/^en(?:-|$)/.test(lang)) { languageExcluded = true; return false; }
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden')?.toLowerCase() === 'true' || el.hasAttribute('contenteditable') || hasTextboxRole(el) || el.hasAttribute('data-clearchoice-panel') || el.hasAttribute('inert') || EXCLUDED.test(el.tagName)) {
      inaccessible = true; return false;
    }
    try {
      const style = el.ownerDocument.defaultView?.getComputedStyle(el);
      if (!style || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || Number.parseFloat(style.opacity) === 0) {
        inaccessible = true; return false;
      }
    } catch { inaccessible = true; return false; }
    return true;
  }
  // Check exact root ancestors once, including the root itself.
  for (let ancestor: Element | null = root; ancestor; ancestor = ancestor.parentElement) {
    work();
    if (operations > NODE_LIMIT * 2) { limited = true; break; }
    if (!permitted(ancestor)) return result('uncertain', languageExcluded ? 'language' : 'inaccessible');
  }
  if (limited) return result('uncertain', 'limit');
  const records: RecordNode[] = [];
  const ids = new Map<string, number>();
  const duplicates = new Set<string>();
  const elementIndexes = new Map<Element, number>();
  type Frame = { node: Node; parent: number; exit: boolean };
  const stack: Frame[] = [{ node: root, parent: -1, exit: false }];
  while (stack.length && !limited) {
    work();
    const frame = stack.pop()!;
    if (frame.exit) {
      const rec = records[frame.parent];
      rec.end = records.length;
      const parent = rec.parent < 0 ? undefined : records[rec.parent];
      if (parent && !BLOCK.test(rec.el.tagName) && (!rec.action || parent.inAction)) {
        work(rec.text.length + 1);
        parent.text = joinText(parent.text, rec.text);
        if (parent.text.length > UNIT_LIMIT) limited = true;
      }
      continue;
    }
    if (++nodesVisited > NODE_LIMIT) { nodesVisited = NODE_LIMIT; limited = true; break; }
    if (frame.node.nodeType === Node.TEXT_NODE) {
      if (frame.parent < 0) continue;
      const value = frame.node.nodeValue ?? '';
      textCharacters += value.length;
      if (textCharacters > TEXT_LIMIT) { textCharacters = TEXT_LIMIT; limited = true; break; }
      const rec = records[frame.parent];
      work(value.length + 1);
      rec.text = joinText(rec.text, value);
      if (rec.text.length > UNIT_LIMIT) limited = true;
      continue;
    }
    if (frame.node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = frame.node as Element;
    if (el !== root && !permitted(el)) continue;
    if (/^(?:IFRAME|FRAME|CANVAS)$/.test(el.tagName) || el.shadowRoot) inaccessible = true;
    const parent = frame.parent < 0 ? undefined : records[frame.parent];
    const role = el.getAttribute('role')?.toLowerCase();
    const action = el.tagName === 'BUTTON' || (el.tagName === 'INPUT' && /^(?:submit|button)$/i.test(el.getAttribute('type') ?? '')) || role === 'button';
    const disabled = !!parent?.disabled || el.hasAttribute('disabled') || el.getAttribute('aria-disabled')?.toLowerCase() === 'true';
    const index = records.length;
    records.push({ el, parent: frame.parent, text: '', inAction: action || !!parent?.inAction, action, disabled, summary: false, amount: false, heading: false, anyHeading: false, end: 0, regionRoot: -1, nearestForm: el.tagName === 'FORM' ? index : parent?.nearestForm ?? -1, associatedForm: -1, refs: [], matchedAction: false, summaries: [], amounts: [], headings: [], overflow: false, sensitiveSubtree: false });
    elementIndexes.set(el, index);
    const id = el.tagName === 'INPUT' ? null : el.getAttribute('id');
    if (id && id.length <= UNIT_LIMIT) { if (ids.has(id)) duplicates.add(id); else ids.set(id, index); }
    stack.push({ node: el, parent: index, exit: true });
    // Field contents are never traversed; input value is never read.
    if (el.tagName === 'INPUT') continue;
    for (let child = el.lastChild; child; child = child.previousSibling) {
      work();
      if (limited || stack.length >= NODE_LIMIT) { limited = true; break; }
      stack.push({ node: child, parent: index, exit: false });
    }
  }
  if (limited) return result('uncertain', 'limit');
  for (let i = records.length - 1; i >= 0; i--) {
    const rec = records[i];
    work(rec.text.length + 1);
    rec.sensitiveSubtree ||= hasSensitiveEvidence(rec.text);
    if (rec.parent >= 0 && rec.sensitiveSubtree) records[rec.parent].sensitiveSubtree = true;
  }
  if (limited) return result('uncertain', 'limit');
  for (const rec of records) {
    work(rec.text.length + 1);
    if (limited) return result('uncertain', 'limit');
    const safe = !hasSensitiveEvidence(rec.text);
    if (!rec.inAction && safe) {
      if (SUMMARY.test(rec.text)) { rec.summary = true; cues.summary = true; }
      if (AMOUNT.test(rec.text)) rec.amount = true;
      if (/^H[1-6]$/.test(rec.el.tagName)) { rec.anyHeading = true; if (HEADING.test(rec.text)) rec.heading = true; }
      if (OPTION.test(rec.text)) cues.option = true;
    }
    if (!rec.action) continue;
    let label = rec.el.getAttribute('aria-label');
    const refs = rec.el.getAttribute('aria-labelledby');
    if (refs !== null) {
      label = '';
      if (refs.length > UNIT_LIMIT) { limited = true; break; }
      const tokens = refs.trim().split(/\s+/).filter(Boolean);
      if (tokens.length > 8) { limited = true; break; }
      for (const token of tokens) {
        work();
        const index = ids.get(token);
        if (index === undefined || duplicates.has(token)) { label = ''; break; }
        const text = records[index].text;
        if (!text || records[index].sensitiveSubtree) { label = ''; break; }
        rec.refs.push(index);
        label = joinText(label, text);
        if (label.length > UNIT_LIMIT) { limited = true; break; }
      }
    } else if (label === null) label = rec.text;
    if (label.length > UNIT_LIMIT) { limited = true; break; }
    work(label.length + 1);
    if (!hasSensitiveEvidence(label) && ACTION.test(label)) {
      cues.action = true;
      rec.matchedAction = true;
      if (rec.el.tagName === 'BUTTON' || rec.el.tagName === 'INPUT') {
        const nativeForm = (rec.el as HTMLButtonElement | HTMLInputElement).form;
        const formId = rec.el.getAttribute('form');
        const formIndex = nativeForm ? elementIndexes.get(nativeForm) : undefined;
        if (formIndex !== undefined && (formId === null || (formId.length <= UNIT_LIMIT && !duplicates.has(formId) && ids.get(formId) === formIndex))) rec.associatedForm = formIndex;
      } else {
        rec.associatedForm = rec.nearestForm;
      }
    }
  }
  if (limited) return result('uncertain', 'limit');
  // Index bounded cue candidates per region. A reference and a cue overlap if
  // either source subtree contains the other; no DOM containment walks are used.
  const merge = (target: number[], source: number[], parent: RecordNode) => {
    for (const index of source) {
      work();
      if (target.length >= CUE_LIMIT) { parent.overflow = true; break; }
      target.push(index);
    }
  };
  const boundary = (rec: RecordNode) => /^(?:SECTION|ARTICLE|MAIN)$/.test(rec.el.tagName)
    || (rec.el.tagName === 'DIV' && rec.anyHeading && !rec.heading);
  for (let i = records.length - 1; i >= 0; i--) {
    work();
    const rec = records[i];
    if (rec.summary) merge(rec.summaries, [i], rec);
    if (rec.amount) merge(rec.amounts, [i], rec);
    if (rec.heading) merge(rec.headings, [i], rec);
    if (rec.parent < 0) continue;
    const parent = records[rec.parent];
    if (boundary(rec)) continue;
    merge(parent.summaries, rec.summaries, parent);
    merge(parent.amounts, rec.amounts, parent);
    merge(parent.headings, rec.headings, parent);
    parent.overflow ||= rec.overflow;
    parent.heading ||= rec.heading;
    parent.anyHeading ||= rec.anyHeading;
  }
  if (limited) return result('uncertain', 'limit');
  for (let i = 0; i < records.length; i++) {
    work();
    const rec = records[i];
    rec.regionRoot = rec.parent < 0 || boundary(rec) ? i : records[rec.parent].regionRoot;
  }
  if (limited) return result('uncertain', 'limit');
  let incomplete = false;
  for (let actionIndex = 0; actionIndex < records.length; actionIndex++) {
    const action = records[actionIndex];
    if (!action.matchedAction) continue;
    const independent = (candidates: number[]) => {
      for (const candidate of candidates) {
        work();
        const cue = records[candidate];
        let overlaps = false;
        for (const ref of action.refs) {
          work();
          const source = records[ref];
          if (candidate < source.end && ref < cue.end) { overlaps = true; break; }
        }
        if (!overlaps) return true;
      }
      return false;
    };
    let region = action.parent;
    let depth = 0;
    while (region >= 0 && depth++ < REGION_DEPTH_LIMIT && !limited) {
      work();
      const current = records[region];
      const hasSummary = independent(current.summaries);
      let hasStructure = !action.disabled;
      if (action.disabled && hasSummary) {
        const form = action.associatedForm;
        const formInRegion = form >= region && form < current.end && records[form].regionRoot === action.regionRoot;
        hasStructure = independent(current.headings) || (formInRegion && independent(current.amounts));
      }
      if (limited) return result('uncertain', 'limit');
      if (hasSummary && hasStructure) return result('supported', 'transaction');
      if (current.overflow) incomplete = true;
      if (boundary(current)) break;
      region = current.parent;
    }
    if (region >= 0 && depth > REGION_DEPTH_LIMIT) incomplete = true;
    if (limited) return result('uncertain', 'limit');
  }
  if (incomplete) return result('uncertain', 'limit');
  if (languageExcluded) return result('uncertain', 'language');
  if (cues.action || cues.summary || cues.option) return result('uncertain', 'partial_evidence');
  return inaccessible ? result('uncertain', 'inaccessible') : result('unsupported', 'no_evidence');
}

export function classifyCheckoutContext(root: Element): ContextStatus {
  return assessCheckoutContext(root).status === 'supported' ? 'supported' : 'unsupported';
}
