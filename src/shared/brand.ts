/**
 * Shared inline brand mark and compact consumer-facing UI helpers.
 * Intentionally omits any XML namespace URI so static asset policy stays clean.
 */
export const CLEARCHOICE_MARK_SVG =
  '<svg class="cc-mark" width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">'
  + '<path d="M10 1.75L16.5 4.25V9.5C16.5 13.5 13.75 16.9 10 18.25C6.25 16.9 3.5 13.5 3.5 9.5V4.25L10 1.75Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>'
  + '<path d="M7.25 10.1L9.1 11.95L13 8.05" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>'
  + '</svg>';

/**
 * Extracts a short, already-screened figure cue (price/cadence, fee, or countdown)
 * to help consumers distinguish findings at a glance in collapsed rows.
 * Operates strictly on presentation text — never alters wire payloads or storage.
 */
export function extractSummaryCue(kind: string, screenedText: string): string | null {
  if (!screenedText) return null;
  if (kind === 'recurring-charge') {
    const withCadence = screenedText.match(/(?:[$€£]\s*\d+(?:[.,]\d{1,2})?|\b\d+(?:[.,]\d{1,2})?\s*(?:USD|EUR|GBP))\s*(?:\/\s*(?:mo|month|week|year)\b|\bper\s+(?:week|month|year)\b)/i);
    if (withCadence) {
      return withCadence[0]
        .replace(/\s+/g, ' ')
        .replace(/\s*(?:per month|\/month)\b/i, '/mo')
        .replace(/\s*(?:per week|\/week)\b/i, '/wk')
        .replace(/\s*(?:per year|\/year)\b/i, '/yr')
        .replace(/\s*\/\s*/g, '/')
        .trim();
    }
    const price = screenedText.match(/[$€£]\s*\d+(?:[.,]\d{1,2})?|\b\d+(?:[.,]\d{1,2})?\s*(?:USD|EUR|GBP)\b/i);
    if (price) return price[0].replace(/\s+/g, ' ').trim();
    return null;
  }
  if (kind === 'preselected-addon' || kind === 'disclosed-fee') {
    const price = screenedText.match(/[$€£]\s*\d+(?:[.,]\d{1,2})?|\b\d+(?:[.,]\d{1,2})?\s*(?:USD|EUR|GBP)\b/i);
    return price ? price[0].replace(/\s+/g, ' ').trim() : null;
  }
  if (kind === 'deadline-countdown-message') {
    const structuredDuration = screenedText.match(/^Deadline or countdown message detected \(([1-9]\d{0,3} (?:seconds?|minutes?|hours?|days?))\)\.$/);
    if (structuredDuration) return structuredDuration[1];
    const span = screenedText.match(/\b(?:in\s+[1-9]\d{0,3}\s+(?:seconds?|minutes?|hours?|days?)|today)\b/i);
    if (span) return span[0].replace(/^in\s+/i, '').trim();
    const date = screenedText.match(/\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+(?:[1-9]|[12]\d|3[01])\b/i);
    return date ? date[0].trim() : null;
  }
  return null;
}

/** Concise one-line plain consumer labels for finding kinds. */
export const consumerFindingTitles: Record<string, string> = {
  'recurring-charge': 'Recurring charge',
  'preselected-addon': 'Selected paid option',
  'cancellation-restriction': 'Cancellation condition',
  'disclosed-fee': 'Additional fee',
  'deadline-countdown-message': 'Deadline or countdown',
  'visible-choice-imbalance': 'Choice size difference',
};
