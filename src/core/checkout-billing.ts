import type { FindingReason, Severity } from './types';

// Literal English tokens only; commas are decimal separators, never inferred currencies.
const amount = String.raw`(?:[$€£]\s*\d+(?:[.,]\d{1,2})?|(?<![\d.,])\b\d+(?:[.,]\d{1,2})?\s*(?:USD|EUR|GBP)\b)`;
const cadence = String.raw`(?:\/\s*(?:mo|month|week|year)\b|\bper\s+(?:week|month|year)\b)`;
const priceCadence = new RegExp(`${amount}\\s*${cadence}`, 'i');
const renewal = /\b(?:billed|charged|renew(?:s|ed)?(?:\s+automatically)?)\b[^.]{0,80}\b(?:every|monthly|weekly|annually|yearly|month|week|year)\b/i;
const subscription = /\b(?:subscription|recurring payment|recurring (?:monthly |weekly |annual(?:ly)? |yearly )?charges?|auto-renew)\b/i;
const zeroCadence = /(?:[$€£]\s*0+(?:[.,]0{1,2})?|\b0+(?:[.,]0{1,2})?\s*(?:USD|EUR|GBP))\s*(?:\/\s*(?:mo|month|week|year)|per\s+(?:week|month|year))\b/i;
export function billingReason(text: string): { reason: FindingReason; severity: Severity } | null {
  // A transition explicitly starts a new billing assertion. Decimal punctuation
  // is not a sentence boundary; commas without a transition remain local.
  const laterCharge = new RegExp(`,\\s*(?=${amount}\\s*${cadence}\\s+thereafter\\b)`, 'i');
  const clauses = text.split(laterCharge).flatMap(part => part.split(/(?<!\d)[.!?;]|(?<=\d)[.!?;](?!\d)|\bthen\b/i));
  let fallback: { reason: FindingReason; severity: Severity } | null = null;
  for (const clause of clauses) {
    if (/\b(?:no\s+(?:(?:automatic\s+)?recurring\s+(?:(?:monthly|weekly|annual|yearly)\s+)?)?(?:charges?|payments?|cost)|without\s+(?:automatic\s+)?recurring|not\s+(?:billed|charged)|never\s+renew\w*|free\s+subscription|at\s+no\s+cost)\b/i.test(clause) || zeroCadence.test(clause)) continue;
    if (priceCadence.test(clause) && hasLiteralPositiveAmount(clause)) return { reason: 'price-cadence', severity: 'notice' };
    if (renewal.test(clause)) fallback = { reason: 'renewal-language', severity: 'notice' };
    else if (!fallback && subscription.test(clause)) fallback = { reason: 'subscription-language', severity: 'info' };
  }
  return fallback;
}
export function hasLiteralPositiveAmount(text: string): boolean {
  const tokens = text.match(/(?:[$€£]\s*\d[\d.,]*|(?<![\d.,])\b\d[\d.,]*\s*(?:USD|EUR|GBP)\b)/gi) ?? [];
  return tokens.some(raw => { const token = raw.replace(/[.,]$/, ''); return /[1-9]/.test(token) && /^(?:[$€£]\s*\d+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?\s*(?:USD|EUR|GBP))$/i.test(token); });
}
