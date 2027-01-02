import type { Finding } from '../core/types';
import { detectCheckoutObservations, getCheckoutObservationProvenance } from '../core/checkout-observations';
import { recordSources } from '../core/source-provenance';
import type { LiveKind, LiveReason } from '../shared/live-findings';
export type ViewFinding = Omit<Finding, 'kind' | 'reason'> & { kind: LiveKind; reason: LiveReason };
export type ViewResult = { findings: ViewFinding[] };
export const liveTitles: Record<LiveKind, string> = {
  'recurring-charge': 'Possible recurring charge', 'preselected-addon': 'Preselected paid option',
  'cancellation-restriction': 'Stated cancellation condition', 'disclosed-fee': 'Disclosed fee',
  'deadline-countdown-message': 'Visible deadline or countdown', 'visible-choice-imbalance': 'Visible choice size difference',
};
export const liveReasons: Record<LiveReason, string> = {
  'price-cadence': 'It includes a price together with a repeating billing cadence.',
  'renewal-language': 'It uses language about automatic renewal or recurring billing.',
  'subscription-language': 'It mentions a subscription, so confirm whether any charge repeats.',
  'checked-paid-control': 'It was already selected and describes a paid option.',
  'stated-cancellation-condition': 'The checkout states a condition for cancelling this offer or plan.',
  'stated-additional-fee': 'The checkout states an additional fee for this offer or order.',
  'visible-deadline-or-countdown': 'The checkout displays a deadline or countdown message.',
  'measured-choice-size-difference': 'One visible choice label has at least twice the area of the other.',
};
export async function observeCheckout(root: Element, signal?: AbortSignal): Promise<ViewFinding[]> {
  const observations = await detectCheckoutObservations(root, signal);
  return observations.flatMap((observation, index) => {
    const source = getCheckoutObservationProvenance(observation);
    if (!source?.length) return [];
    const finding: ViewFinding = { ...observation, id: `local-observation-${index}`, severity: 'info', title: liveTitles[observation.kind], explanation: liveReasons[observation.reason], selector: '' };
    return [recordSources(finding, source.map(item => item.source), source.map(item => item.element))];
  });
}
