import { recordSources } from './source-provenance';
import { makeFinding } from './dedupe';
import { hasSensitiveEvidence, hasSensitiveSourceEvidence } from './sensitive';
import { hasUnsafeFindingEvidenceUrlText } from '../shared/finding-evidence-safety';
import { billingReason, hasLiteralPositiveAmount } from './checkout-billing';
import { indexCheckout, type CheckoutIndex } from './checkout-selection-index';
import { selectedOffers } from './checkout-selection';
import type { Finding } from './types';

const RECURRING_SELECTOR = 'form, section, aside, label, p, span, div, li';
const recurringTitle = 'Possible recurring charge';
const recurringExplanation = 'This page includes language that may describe a charge that repeats. Check the schedule and amount before continuing.';

/** Internal per-scan records; elements never enter transport or storage. */
export function recurringRecords(
  root: Element,
  index: CheckoutIndex = indexCheckout(root),
  withheld?: ReadonlySet<Element>,
): { finding: Finding; element: Element }[] {
  if (!index.valid) return [];
  const matching = new Map<number, NonNullable<ReturnType<typeof billingReason>>>();
  index.nodes.forEach((node, i) => {
    if (!node.element.matches(RECURRING_SELECTOR) || !node.text || hasSensitiveEvidence(node.text)) return;
    const match = billingReason(node.text); if (match) matching.set(i, match);
  });
  // Keep a privacy-clean <p> intact when its only matching descendants are inline <span>s
  // representing a single offer (no withheld #757 descendants, no extra URLs/terms text,
  // and at most one priced matching span). If a <p> itself contains sensitive evidence,
  // also withhold its inline <span> children.
  const paragraphWithNonSpanMatch = new Set<number>();
  const paragraphWithSpanMatch = new Map<number, number[]>();
  const paragraphWithWithheldDescendant = new Set<number>();
  const sensitiveParagraphs = new Set<number>();
  index.nodes.forEach((node, i) => {
    if (node.element.tagName === 'P' && node.text && hasSensitiveEvidence(node.text)) {
      sensitiveParagraphs.add(i);
    }
    if (withheld?.has(node.element)) {
      let parent = node.parent;
      while (parent >= 0) {
        if (index.nodes[parent].element.tagName === 'P') paragraphWithWithheldDescendant.add(parent);
        parent = index.nodes[parent].parent;
      }
    }
  });
  const suppressedByParagraph = new Set<number>();
  for (const j of matching.keys()) {
    const isSpan = index.nodes[j].element.tagName === 'SPAN';
    let parent = index.nodes[j].parent;
    while (parent >= 0) {
      if (index.nodes[parent].element.tagName === 'P') {
        if (isSpan && sensitiveParagraphs.has(parent)) {
          suppressedByParagraph.add(j);
        } else if (matching.has(parent)) {
          if (isSpan) {
            const list = paragraphWithSpanMatch.get(parent);
            if (list) list.push(j); else paragraphWithSpanMatch.set(parent, [j]);
          } else {
            paragraphWithNonSpanMatch.add(parent);
          }
        }
      }
      parent = index.nodes[parent].parent;
    }
  }
  for (const [paragraph, spans] of paragraphWithSpanMatch) {
    const pNode = index.nodes[paragraph];
    const pricedSpanCount = spans.filter((j) => hasLiteralPositiveAmount(index.nodes[j].text)).length;
    const safeToPromote = !paragraphWithNonSpanMatch.has(paragraph)
      && !paragraphWithWithheldDescendant.has(paragraph)
      && pNode.raw !== null
      && !hasSensitiveSourceEvidence(pNode.raw, true)
      && !hasUnsafeFindingEvidenceUrlText(pNode.text)
      && pricedSpanCount <= 1;
    if (safeToPromote) {
      for (const j of spans) suppressedByParagraph.add(j);
    } else {
      // Do not drop clean inline spans when parent paragraph fails promotion safety.
      suppressedByParagraph.add(paragraph);
    }
  }
  for (const j of suppressedByParagraph) matching.delete(j);
  const hasMatchingChild = new Set<number>();
  for (const i of matching.keys()) {
    let parent = index.nodes[i].parent;
    while (parent >= 0) { hasMatchingChild.add(parent); parent = index.nodes[parent].parent; }
  }
  const records = Array.from(matching, ([i, match]) => ({ i, match }))
    .filter(({ i }) => !hasMatchingChild.has(i))
    .map(({ i, match }) => {
      const node = index.nodes[i];
      return { element: node.element, finding: recordSources(makeFinding('recurring-charge', match.reason, match.severity, recurringTitle, recurringExplanation, node.text, node.path), [node.raw], [node.element]) };
    });
  return records;
}
export function detectRecurringCharges(root: Element): Finding[] {
  return recurringRecords(root).map(({ finding }) => finding);
}
export function detectPreselectedAddons(root: Element): Finding[] {
  return selectedOffers(root).map(({ finding }) => finding);
}

/** Share the original scan index and exact withheld source identities across consumer paths. */
export function detectCheckoutScan(root: Element): { findings: Finding[]; withheld: ReadonlySet<Element> } {
  const index = indexCheckout(root);
  const withheld = new Set<Element>();
  const offers = selectedOffers(root, index, withheld);
  const recurring = recurringRecords(root, index, withheld);
  return { findings: [...recurring.map(({ finding }) => finding), ...offers.map(({ finding }) => finding)], withheld };
}
