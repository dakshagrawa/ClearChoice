import { hasSensitiveEvidence } from './sensitive';
import { hasUnsafeFindingEvidenceUrlText, MAX_FINDING_EVIDENCE_SOURCE_LENGTH } from '../shared/finding-evidence-safety';

export type AdditionalObservation =
  | { readonly kind: 'cancellation-restriction'; readonly reason: 'stated-cancellation-condition'; readonly evidence: string }
  | { readonly kind: 'disclosed-fee'; readonly reason: 'stated-additional-fee'; readonly evidence: string }
  | { readonly kind: 'deadline-countdown-message'; readonly reason: 'visible-deadline-or-countdown'; readonly evidence: string };

// Anchored literal statements only. Short clauses require the adapter to prove
// current transaction ownership; text alone proves neither visibility nor scope.
const CANCELLATION = /^(?:To cancel this (?:offer|subscription|plan), (?:contact|call) (?:customer )?support|Cancellation of this (?:offer|subscription|plan) requires (?:[1-9][0-9]{0,2} days notice|phone contact))\.$/i;

const FEE = /^(?:A (?:(?:[$€£](?:[1-9][0-9]{0,8}(?:\.[0-9]{1,2})?|0\.(?:0[1-9]|[1-9][0-9]?))) )?(?:processing fee|service fee|additional fee|surcharge) applies to this (?:offer|order)|This (?:offer|order) includes a [$€£](?:[1-9][0-9]{0,8}(?:\.[0-9]{1,2})?|0\.(?:0[1-9]|[1-9][0-9]?)) (?:processing fee|service fee|additional fee|surcharge))\.$/i;

const DEADLINE = /^(?:(?:This offer|Offer) (?:expires|ends) (?:on (?:January|February|March|April|May|June|July|August|September|October|November|December) (?:[1-9]|[12][0-9]|3[01])|in [1-9][0-9]{0,3} (?:seconds?|minutes?|hours?|days?))|This order deadline is (?:January|February|March|April|May|June|July|August|September|October|November|December) (?:[1-9]|[12][0-9]|3[01]))\.$/i;

function safe(text: string): boolean {
  if (text.length > MAX_FINDING_EVIDENCE_SOURCE_LENGTH) return false;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    if (/\p{Cf}/u.test(character) || (code < 32 && code !== 9 && code !== 10 && code !== 13)
      || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029) return false;
  }
  return !hasSensitiveEvidence(text) && !hasUnsafeFindingEvidenceUrlText(text);
}

export function parseAdditionalObservationText(unmodifiedSource: string): readonly AdditionalObservation[] {
  if (!safe(unmodifiedSource)) return [];
  const text = unmodifiedSource.trim();
  // Split only sentence terminators, never decimal amounts. Entire source was
  // bounded and privacy-screened above; every clause must be recognized.
  const clauses = text.split(/(?<=\.)(?=\s|$)/u).map(clause => clause.trim()).filter(Boolean);
  if (!clauses.length || clauses.length > 3) return [];
  const observations: AdditionalObservation[] = [];
  for (const clause of clauses) {
    const evidence = clauses.length === 1 ? unmodifiedSource : clause;
    let observation: AdditionalObservation;
    if (CANCELLATION.test(clause) || /^Cancellation requires contacting support\.$/i.test(clause)) observation = { kind: 'cancellation-restriction', reason: 'stated-cancellation-condition', evidence };
    else if (FEE.test(clause) || /^Service fee [$€£](?:[1-9][0-9]{0,8}(?:\.[0-9]{1,2})?|0\.(?:0[1-9]|[1-9][0-9]?))\.$/i.test(clause)) observation = { kind: 'disclosed-fee', reason: 'stated-additional-fee', evidence };
    else if (DEADLINE.test(clause) || /^Offer ends today\.$/i.test(clause)) observation = { kind: 'deadline-countdown-message', reason: 'visible-deadline-or-countdown', evidence };
    else return [];
    if (observations.some(existing => existing.kind === observation.kind)) return [];
    observations.push(observation);
  }
  return observations;
}
