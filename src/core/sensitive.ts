const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const PAN = /\b(?:\d[ -]?){12,19}\b/;
const SYMBOL_MASKED_CARD = /(?:^|(?<=\s)|(?<=:)|(?<=[([]))[*•]{4,}(?:[ -]?[*•]{2,4}){0,3}[ -]?\d{2,4}\b/;
const CARD_CONTEXT_X_MASKED_CARD = /\b(?:(?:(?:payment|credit|debit)\s+)?card(?:\s+(?:ending|number))?|payment(?:\s+method)?)(?:\s*[:([]\s*|\s+)[xX]{4,}(?:[ -]?[xX]{2,4}){0,3}[ -]?\d{2,4}\b/i;
const ACCOUNT_NUMBER = /\b(?:account|acct)\s*(?:number|no\.?|#)?\s*[:#-]?\s*\d(?:[ -]?\d){3,}\b/i;
const BANK_OR_ROUTING_NUMBER = /\b(?:bank|routing)\s*(?:account\s*)?(?:number|no\.?)?\s*[:#-]?\s*\d(?:[ -]?\d){3,}\b/i;
const SECURITY_CODE = /\b(?:cvv2?|cvc|security[\s-]*code)\b\s*(?:[:#-]\s*)?\d{3,4}\b/i;

// Only explicit labels plus delimiters are in scope. Inspect one complete,
// bounded identifier-like value, not an arbitrary span of visible prose.
function hasLabeledPrivateValue(text: string, completeSource = false, rejectDanglingCredentialLabel = false): boolean {
  const labels = /\b(access\s+token|password|account\s+number|license\s+code)\s*[:=#]/gi;
  const word = (c: string) => /^[a-z0-9]$/i.test(c);
  const part = (c: string) => /^[a-z0-9_+/=-]$/i.test(c);
  const space = (c: string) => /^\s$/.test(c);
  const terminal = (c: string) => /^[.,;:!?\])}]$/.test(c);
  const quotes: Record<string, string> = { '"': '"', "'": "'", '“': '”', '‘': '’' };
  for (const match of text.matchAll(labels)) {
    let i = match.index! + match[0].length;
    while (i < text.length && space(text[i])) i++;
    const close = quotes[text[i]];
    if (close) i++;
    if (rejectDanglingCredentialLabel && match[1] && (i === text.length || (close && !text.slice(i).trim()))) return true;
    if (i >= text.length || !part(text[i])) continue;
    let length = 0;
    let hasWord = false;
    while (i < text.length && (part(text[i]) || (text[i] === '.' && word(text[i + 1] ?? '')))) {
      if (++length > 128) return true; // Reject oversized values, never truncate.
      hasWord ||= word(text[i]);
      i++;
    }
    if (!hasWord) continue;
    if (completeSource && match[1]) return true;
    if (close && text[i] === close) return true;
    else if (close && /["'“”‘’]/.test(text[i] ?? '')) return true;
    else if (close && i < text.length && !space(text[i]) && !terminal(text[i])) continue;
    while (i < text.length && space(text[i])) i++;
    if (i === text.length || terminal(text[i])) return true;
  }
  return false;
}

/**
 * Returns true when a static-text candidate could expose display-sensitive data.
 * Callers must discard the complete candidate rather than redact or retain it.
 */
export function hasSensitiveDisplayData(text: string): boolean {
  return EMAIL.test(text)
    || PAN.test(text)
    || SYMBOL_MASKED_CARD.test(text)
    || CARD_CONTEXT_X_MASKED_CARD.test(text)
    || ACCOUNT_NUMBER.test(text)
    || BANK_OR_ROUTING_NUMBER.test(text)
    || SECURITY_CODE.test(text);
}


/** Strict admission for new evidence; historical decoding remains unchanged. */
export function hasSensitiveEvidence(text: string): boolean {
  return hasSensitiveDisplayData(text) || hasLabeledPrivateValue(text);
}

/** Screen authoritative raw sources before either DTO builder, including prose after any explicit private label. */
export function hasSensitiveSourceEvidence(text: string, hasOtherSources = false): boolean {
  // Do not combine recorded sources. A dangling explicit label makes the association uncertain.
  return hasSensitiveDisplayData(text) || hasLabeledPrivateValue(text, true, hasOtherSources);
}
