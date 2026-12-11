import { recordSources } from './source-provenance';
import { makeFinding } from './dedupe';
import { hasSensitiveEvidence } from './sensitive';
import { billingReason } from './checkout-billing';
import { indexCheckout, type CheckoutIndex } from './checkout-selection-index';
import { selectedOffers } from './checkout-selection';
import type { Finding } from './types';

const RECURRING_SELECTOR = 'form, section, aside, label, p, span, div, li';
const recurringTitle = 'Possible recurring charge';
const recurringExplanation = 'This page includes language that may describe a charge that repeats. Check the schedule and amount before continuing.';

/** Internal per-scan records; elements never enter transport or storage. */
export function recurringRecords(root: Element, index: CheckoutIndex = indexCheckout(root)): { finding: Finding; element: Element }[] {
  if (!index.valid) return [];
  const matching = new Map<number, NonNullable<ReturnType<typeof billingReason>>>();
  index.nodes.forEach((node, i) => {
    if (!node.element.matches(RECURRING_SELECTOR) || !node.text || hasSensitiveEvidence(node.text)) return;
    const match = billingReason(node.text); if (match) matching.set(i, match);
  });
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
  const recurring = recurringRecords(root, index);
  return { findings: [...recurring.map(({ finding }) => finding), ...offers.map(({ finding }) => finding)], withheld };
}
