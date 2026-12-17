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

function isOpaqueToken(tok: string): boolean {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tok)) return true;
  if (/^\d{3}-\d{2}-\d{4}$/.test(tok)) return true;
  if (/^\d{8,}$/.test(tok)) return true;
  if (/^[0-9a-f]{12,}$/i.test(tok) && /[a-f]/i.test(tok) && /\d/.test(tok)) return true;
  if (/^[A-Za-z0-9+/_-]{16,}={1,2}$/.test(tok) && /[A-Za-z]/.test(tok)
    && (/\d/.test(tok) || /[+/_-]/.test(tok) || (/[A-Z]/.test(tok) && /[a-z]/.test(tok)))) return true;
  if (/^[A-Za-z0-9]+_[A-Za-z0-9_]+$/.test(tok)
    && ((tok.length >= 10 && /\d/.test(tok)) || tok.length >= 16)) return true;
  if (/^[A-Z0-9]{3,}(?:-[A-Z0-9]{3,}){2,}$/.test(tok)) return true;
  if (/^[A-Z0-9]{2,}(?:-[A-Z0-9]{2,}){2,}$/.test(tok) && /\d/.test(tok)) return true;
  if (/^[A-Z0-9]{2,}-[A-Z0-9]{2,}$/.test(tok) && /[A-Z]/.test(tok)
    && (tok.match(/\d/g)?.length ?? 0) >= 4) return true;
  if (/^[A-Z0-9]{8,}$/.test(tok)
    && (tok.match(/[A-Z]/g)?.length ?? 0) >= 2 && (tok.match(/\d/g)?.length ?? 0) >= 3) return true;
  if (/^[A-Za-z0-9]{8,}$/.test(tok) && /[A-Z]/.test(tok) && /[a-z]/.test(tok) && /\d/.test(tok)
    && ((tok.match(/\d+/g)?.length ?? 0) >= 2 || tok.length >= 16)) return true;
  if (/^[A-Za-z0-9]{20,}$/.test(tok)) {
    if (/\d/.test(tok) && /[A-Za-z]/.test(tok)) return true;
    let caseTransitions = 0;
    for (let i = 1; i < tok.length; i++) {
      const prev = tok[i - 1], cur = tok[i];
      if ((/[A-Z]/.test(prev) && /[a-z]/.test(cur)) || (/[a-z]/.test(prev) && /[A-Z]/.test(cur))) caseTransitions++;
    }
    if (caseTransitions >= 8) return true;
  }
  return false;
}

const WRAP_PUNCT = /^[()[\]{}<>"'“”‘’,.;:!?]+|[()[\]{}<>"'“”‘’,.;:!?]+$/g;
const CURRENCY_TOKEN = /^[$€£]\d+(?:[.,]\d+)?(?:\/(?:mo|month|week|year))?$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Structural screen for unlabeled opaque identifiers in complete raw sources. */
function hasOpaqueUnlabeledToken(text: string): boolean {
  for (const raw of text.split(/\s+/)) {
    const cleaned = raw.replace(WRAP_PUNCT, '');
    if (!cleaned || CURRENCY_TOKEN.test(cleaned) || ISO_DATE.test(cleaned)) continue;
    const parts = cleaned.split(/[:=#]/);
    const candidates = parts.length > 1 ? [cleaned, ...parts] : [cleaned];
    for (const part of candidates) {
      const tok = part.replace(WRAP_PUNCT, '');
      if (!tok || CURRENCY_TOKEN.test(tok) || ISO_DATE.test(tok)) continue;
      if (isOpaqueToken(tok)) return true;
    }
  }
  return false;
}

/** Screen authoritative raw sources before either DTO builder, including prose after any explicit private label. */
export function hasSensitiveSourceEvidence(text: string, hasOtherSources = false): boolean {
  // Do not combine recorded sources. A dangling explicit label makes the association uncertain.
  return hasSensitiveDisplayData(text)
    || hasLabeledPrivateValue(text, true, hasOtherSources)
    || hasOpaqueUnlabeledToken(text);
}
