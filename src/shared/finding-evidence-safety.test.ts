import { describe, expect, it } from 'vitest';
import { hasSensitiveDisplayData } from '../core/sensitive';
import { hasUnsafeUrlText, isFindingDto, isScreenedCandidate, MAX_EXCERPT_LENGTH } from './finding-dto';
import { isFindingRecord, isSubscription } from './models';
import { hasUnsafeFindingEvidenceUrlText as unsafe, MAX_FINDING_EVIDENCE_SOURCE_LENGTH } from './finding-evidence-safety';

// Test-only composition: the new leaf is not an integrated producer or control guard.
const unsafeControl = (text: string) => Array.from(text).some((c) => {
  const n = c.codePointAt(0)!;
  return /\p{Cf}/u.test(c) || (n < 32 && n !== 9 && n !== 10 && n !== 13)
    || (n >= 127 && n <= 159) || n === 0x2028 || n === 0x2029;
});
const screened = (text: string) => !unsafe(text) && !unsafeControl(text) && !hasSensitiveDisplayData(text);

describe('finding-only evidence URL screening', () => {
  it('rejects over-limit complete sources before screening and preserves the cap boundary', () => {
    const cap = MAX_FINDING_EVIDENCE_SOURCE_LENGTH;
    expect(unsafe(`$8/mo${' '.repeat(cap - 5)}`)).toBe(false);
    expect(unsafe(`$8/mo${' '.repeat(cap - 4)}`)).toBe(true);
    expect(unsafe('a'.repeat(cap))).toBe(false);
    expect(unsafe('a'.repeat(cap + 1))).toBe(true);
    expect(unsafe(`${'a'.repeat(cap - 5)} /private`)).toBe(true);
    const oversizedLateUnsafe = `${'$8/mo '}${'a'.repeat(cap)} /private`;
    for (let i = 0; i < 5; i += 1) expect(unsafe(oversizedLateUnsafe)).toBe(true);
    expect(unsafe('$8/mo')).toBe(false);
  });

  it.each(['$8/mo', '$8/month', '$19.99/month', '$0.01/mo', '$0.1/mo', '$999999999999999999999999999999999999/mo',
    'Price $8/mo today', 'Price ($8/month) today', 'Price $8/mo, next $19.99/month.', '$8/mo\n$9/month'])('accepts exact isolated cadence: %s', (text) => {
    expect(unsafe(text)).toBe(false);
    expect(hasUnsafeUrlText(text)).toBe(true);
  });
  it.each(['/mo', '/month', '$8/month/private', '$8/mo?token', '$8/mo#fragment', '$8/mo%2f', '$8/mo\\private',
    'x$8/mo', '$8/more', '$8/monthly', '$8/MO', '$08/mo', '$0/mo', '$0.00/mo', '$0.001/mo', '$1.234/mo',
    '$1,000/mo', '$8//mo'])('rejects invalid slash token: %s', (text) => {
    expect(unsafe(text)).toBe(true);
  });
  it.each(['$8/mo.example', 'example.com $8/mo', '$8/mo example.com', 'https://example.test $8/mo', '$8/mo https://example.test',
    '/private $8/mo', '$8/mo /private', '$8/mo ?token', '$8/mo /other', '$8/mo %2fprivate', '$8/mo %252fprivate', '$8/mo \\private', '$8/mo ＄8／mo', '$8/mo \u202e', '$8/mo\u200b', '\u200b$8/mo',
    'é$8/mo', '$8/moé', '（$8/mo）', '$8/mo。', '$8/mo\u202e', '$8/mo%2fprivate', '$8/mo%252fprivate', '$8/mo\\private',
    '($8/mo), next', '$8/mo;next', '$8/mo.next', '$8/mo)next'])('rejects adjacency or additional URL material: %s', (text) => {
    expect(unsafe(text)).toBe(true);
  });
  it.each(['$8/mo.', '$8/mo,', '$8/mo;', '$8/mo)', '($8/mo)', '$8/mo; next'])('accepts reviewed punctuation: %s', (text) => {
    expect(unsafe(text)).toBe(false);
  });
  it('preserves strict legacy lexical results for synthetic text without exemptions', () => {
    const parts = ['', 'hello', '/mo', '/private', '?key', 'example.test', 'https://example.test', 'foo/bar', '$0/mo', '$08/month', '$8/mo?x', 'normal text', '100.00', 'a。test', '\\server', '%252f'];
    for (const left of parts) for (const right of parts) {
      const text = `${left} ${right}`;
      expect(unsafe(text), text).toBe(hasUnsafeUrlText(text));
    }
  });
  it.each(['account number 12345678', 'card xxxx 1234', '**** 1234', '4111 1111 1111 1111', 'routing number 123456789', 'cvv 123', 'synthetic@example.test'])('preserves independent sensitive fence: %s', (sensitive) => {
    expect(hasSensitiveDisplayData(sensitive)).toBe(true);
    expect(screened(`$8/mo ${sensitive}`)).toBe(false);
    expect(screened(`${sensitive} $8/mo`)).toBe(false);
  });
  it.each(['/private', 'example.test', 'account number 12345678', '\u202e'])('checks the complete source beyond excerpt cutoff: %s', (tail) => {
    const source = `$8/mo ${'a'.repeat(MAX_EXCERPT_LENGTH)} ${tail}`;
    expect(screened(source.slice(0, MAX_EXCERPT_LENGTH))).toBe(true);
    expect(screened(source)).toBe(false);
  });
  it('does not change legacy wire v1 or v2 excerpt validation', () => {
    const candidate = { version: 2, requestId: 'request', kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: '$8/mo' };
    expect(isScreenedCandidate(candidate)).toBe(false);
    expect(isFindingDto({ ...candidate, version: 1, opaqueFingerprint: '0'.repeat(64), ordinal: 1 })).toBe(false);
    const subscription = { id: 'sub-1', merchant: 'Example Market', amount: '12.50', currency: 'USD', cadence: 'monthly',
      createdAt: '2026-09-28T12:00:00.000Z', updatedAt: '2026-09-28T12:00:00.000Z' };
    expect(isSubscription(subscription)).toBe(true);
    expect(isSubscription({ ...subscription, notes: '$8/mo' })).toBe(false);
    expect(isSubscription({ ...subscription, merchant: '$8/mo' })).toBe(false);
    expect(isSubscription({ ...subscription, cadence: 'custom', customDescription: '$8/mo' })).toBe(false);
    const record = { id: 'finding-1', origin: 'https://example.com', kind: 'recurring-charge', reason: 'price-cadence',
      screenedExcerpt: 'Monthly plan $10.00', opaqueFingerprint: 'a'.repeat(64), ordinal: 1,
      firstSeen: '2026-09-28T12:00:00.000Z', latestSeen: '2026-09-28T12:01:00.000Z', status: 'needs-review' };
    expect(isFindingRecord(record)).toBe(true);
    expect(isFindingRecord({ ...record, screenedExcerpt: '$8/mo' })).toBe(false);
  });
});
