import { extractSummaryCue } from '../shared/brand';
import type { LiveKind, LiveReason } from '../shared/live-findings';

type CueRule = 'price-cadence' | 'price-only' | 'deadline' | 'none';

interface SummarySpec {
  base: string;
  cueRule: CueRule;
}

const SUMMARY_SPECS: Record<string, SummarySpec> = {
  'recurring-charge:price-cadence': {
    base: 'Recurring charge detected',
    cueRule: 'price-cadence',
  },
  'recurring-charge:renewal-language': {
    base: 'Automatic renewal language detected',
    cueRule: 'price-cadence',
  },
  'recurring-charge:subscription-language': {
    base: 'Subscription language detected',
    cueRule: 'price-cadence',
  },
  'preselected-addon:checked-paid-control': {
    base: 'Preselected paid option detected',
    cueRule: 'price-only',
  },
  'cancellation-restriction:stated-cancellation-condition': {
    base: 'Cancellation condition stated',
    cueRule: 'none',
  },
  'disclosed-fee:stated-additional-fee': {
    base: 'Additional fee disclosed',
    cueRule: 'price-only',
  },
  'deadline-countdown-message:visible-deadline-or-countdown': {
    base: 'Deadline or countdown message detected',
    cueRule: 'deadline',
  },
  'visible-choice-imbalance:measured-choice-size-difference': {
    base: 'Choice button size difference detected',
    cueRule: 'none',
  },
};

// Cap integer digits at 7 so 8+ digit opaque tokens and 12-19 digit PANs can never pass as prices.
const PRICE_CUE = /^(?:[$€£]\d{1,7}(?:[.,]\d{1,2})?|\d{1,7}(?:[.,]\d{1,2})? (?:USD|EUR|GBP))$/;
const PRICE_CADENCE_CUE = /^(?:[$€£]\d{1,7}(?:[.,]\d{1,2})?|\d{1,7}(?:[.,]\d{1,2})? (?:USD|EUR|GBP))(?: per (?:month|week|year))?$/;
const DEADLINE_CUE = /^(?:[1-9]\d{0,3} (?:seconds?|minutes?|hours?|days?)|today|(?:January|February|March|April|May|June|July|August|September|October|November|December) (?:[1-9]|[12]\d|3[01]))$/;

function isValidCue(cue: string, rule: CueRule): boolean {
  switch (rule) {
    case 'price-cadence':
      return PRICE_CADENCE_CUE.test(cue);
    case 'price-only':
      return PRICE_CUE.test(cue);
    case 'deadline':
      return DEADLINE_CUE.test(cue);
    case 'none':
      return false;
  }
}

function normalizeCue(rawCue: string, rule: CueRule): string | null {
  if (rule === 'none') return null;
  const trimmed = rawCue.replace(/\s+/g, ' ').trim();

  if (rule === 'price-only') {
    const normalized = trimmed
      .replace(/^([$€£])\s+/, '$1')
      .replace(/\s+(usd|eur|gbp)$/i, (_, code: string) => ` ${code.toUpperCase()}`);
    return isValidCue(normalized, rule) ? normalized : null;
  }

  if (rule === 'price-cadence') {
    const normalized = trimmed
      .replace(/\s*\/(?:mo|month)$/i, ' per month')
      .replace(/\s*\/(?:wk|week)$/i, ' per week')
      .replace(/\s*\/(?:yr|year)$/i, ' per year')
      .replace(/\s+per\s+(month|week|year)$/i, (_, unit: string) => ` per ${unit.toLowerCase()}`)
      .replace(/^([$€£])\s+/, '$1')
      .replace(/\s+(usd|eur|gbp)(?=(?: per (?:month|week|year))?$)/i, (_, code: string) => ` ${code.toUpperCase()}`);
    return isValidCue(normalized, rule) ? normalized : null;
  }

  if (/^today$/i.test(trimmed)) return 'today';

  const spanMatch = trimmed.match(/^([1-9]\d{0,3})\s+(seconds?|minutes?|hours?|days?)$/i);
  if (spanMatch) {
    const normalized = `${spanMatch[1]} ${spanMatch[2].toLowerCase()}`;
    return isValidCue(normalized, rule) ? normalized : null;
  }

  const dateMatch = trimmed.match(
    /^(January|February|March|April|May|June|July|August|September|October|November|December)\s+([1-9]|[12]\d|3[01])$/i,
  );
  if (dateMatch) {
    const month = dateMatch[1][0].toUpperCase() + dateMatch[1].slice(1).toLowerCase();
    const normalized = `${month} ${dateMatch[2]}`;
    return isValidCue(normalized, rule) ? normalized : null;
  }

  return null;
}

/**
 * Builds a privacy-safe, fixed-template finding summary with at most one strictly validated,
 * slash-free cue derived from raw evidence. Never echoes arbitrary prose or identifiers.
 */
export function buildStructuredSummary(kind: LiveKind, reason: LiveReason, rawEvidence: string): string {
  const key = `${String(kind)}:${String(reason)}`;
  if (!Object.hasOwn(SUMMARY_SPECS, key)) {
    throw new Error('Unsupported finding kind/reason pair');
  }
  const spec = SUMMARY_SPECS[key];
  if (spec.cueRule === 'none' || typeof rawEvidence !== 'string' || rawEvidence.length === 0) {
    return `${spec.base}.`;
  }

  const rawCue = extractSummaryCue(kind, rawEvidence);
  if (!rawCue) {
    return `${spec.base}.`;
  }

  const normalizedCue = normalizeCue(rawCue, spec.cueRule);
  return normalizedCue ? `${spec.base} (${normalizedCue}).` : `${spec.base}.`;
}

function matchesSpec(text: string, spec: SummarySpec): boolean {
  if (text === `${spec.base}.`) return true;
  if (spec.cueRule !== 'none' && text.startsWith(`${spec.base} (`) && text.endsWith(').')) {
    const cue = text.slice(spec.base.length + 2, -2);
    return isValidCue(cue, spec.cueRule);
  }
  return false;
}

/**
 * Returns true only when `text` matches a known fixed-template summary with an optional,
 * strictly formatted cue appropriate for that template and zero extra text or unsafe tokens.
 * When `kind` or `reason` is provided, requires an exact match for that pair's template.
 */
export function isStructuredSummary(text: string, kind?: LiveKind, reason?: LiveReason): boolean {
  if (typeof text !== 'string') return false;
  if (kind !== undefined || reason !== undefined) {
    const key = `${String(kind)}:${String(reason)}`;
    if (!Object.hasOwn(SUMMARY_SPECS, key)) return false;
    return matchesSpec(text, SUMMARY_SPECS[key]);
  }
  return Object.values(SUMMARY_SPECS).some((spec) => matchesSpec(text, spec));
}
