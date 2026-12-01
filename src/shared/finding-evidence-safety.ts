// Deliberately duplicated from finding-dto.ts until the protocol owner can refactor
// the strict shared rule without changing legacy wire and storage behavior.
const URL = /(?:\b[a-z][a-z0-9+.-]*:\/\/|[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?(?:[.。．｡][\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?)*[.。．｡](?:\p{L}{2,}|xn--[a-z0-9-]*[a-z0-9])(?![\p{L}\p{N}-]))/iu;
const RELATIVE_URL = /(?:\/[^\s/?]|\?[^\s/?])/gu;
const MONEY = /\$(?:[1-9][0-9]*(?:\.[0-9]{1,2})?|0\.(?:0[1-9]|[1-9][0-9]?))\/(?:month|mo)/gy;

/** Maximum complete evidence source; oversized inputs are rejected, never truncated. */
export const MAX_FINDING_EVIDENCE_SOURCE_LENGTH = 2048;

/** URL/path screening only; callers must independently screen sensitive data and controls. */
export function hasUnsafeFindingEvidenceUrlText(text: string): boolean {
  // Bound work before URL regexes, Sets, iteration, or other per-character allocations.
  if (text.length > MAX_FINDING_EVIDENCE_SOURCE_LENGTH) return true;
  if (URL.test(text)) return true;
  const allowedSlashes = new Set<number>();
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== '$') continue;
    MONEY.lastIndex = i;
    const match = MONEY.exec(text);
    if (!match) continue;
    const end = i + match[0].length;
    const before = i === 0 || /[ \t\r\n\f\v(]/u.test(text[i - 1]);
    const after = end === text.length || /[ \t\r\n\f\v]/u.test(text[end])
      || (/[),;.]/u.test(text[end]) && (end + 1 === text.length || /[ \t\r\n\f\v]/u.test(text[end + 1])));
    if (before && after) allowedSlashes.add(i + match[0].indexOf('/'));
  }
  // Fail closed on encoded, escaped or non-ASCII material in an exempted input.
  // Without an exemption retain the strict legacy URL predicate's exact behavior.
  if (allowedSlashes.size > 0 && (/[%\\]/u.test(text)
    || Array.from(text).some((character) => character.codePointAt(0)! > 127))) return true;
  RELATIVE_URL.lastIndex = 0;
  for (const match of text.matchAll(RELATIVE_URL)) {
    if (!allowedSlashes.has(match.index)) return true;
  }
  return false;
}
