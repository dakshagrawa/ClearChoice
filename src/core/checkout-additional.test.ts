import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import * as evidenceSafety from '../shared/finding-evidence-safety';
import * as sensitive from './sensitive';
import { parseAdditionalObservationText } from './checkout-additional';

type Fixture = { category: string; label: string; source: string };
const cases = JSON.parse(readFileSync('qa/billing/additional-text/fixtures.json', 'utf8')) as Fixture[];
const kinds: Record<string, string> = { cancellation: 'cancellation-restriction', fee: 'disclosed-fee', urgency: 'deadline-countdown-message' };
const reasons: Record<string, string> = { cancellation: 'stated-cancellation-condition', fee: 'stated-additional-fee', urgency: 'visible-deadline-or-countdown' };
for (const category of ['cancellation', 'fee', 'urgency']) {
  describe(category, () => {
    for (const row of cases.filter(item => item.category === category)) {
      it(`${row.label}: ${row.source}`, () => {
        expect(parseAdditionalObservationText(row.source)).toEqual(row.label === 'positive' ? [{ kind: kinds[category], reason: reasons[category], evidence: row.source }] : []);
      });
    }
  });
}


describe('complete-source safety and boundary', () => {
  const source = 'To cancel this offer, contact support.';
  it('keeps the original exact evidence at the 2048 limit', () => {
    const bounded = source + ' '.repeat(2048 - source.length);
    expect(parseAdditionalObservationText(bounded)).toEqual([{ kind: 'cancellation-restriction', reason: 'stated-cancellation-condition', evidence: bounded }]);
    expect(parseAdditionalObservationText(bounded + ' ')).toEqual([]);
  });
  it('bounds before calling any screen', () => {
    const url = vi.spyOn(evidenceSafety, 'hasUnsafeFindingEvidenceUrlText');
    const secret = vi.spyOn(sensitive, 'hasSensitiveEvidence');
    parseAdditionalObservationText('x'.repeat(2049));
    expect(url).not.toHaveBeenCalled();
    expect(secret).not.toHaveBeenCalled();
    url.mockRestore(); secret.mockRestore();
  });
  it('passes complete unmodified input to both independent screens', () => {
    const url = vi.spyOn(evidenceSafety, 'hasUnsafeFindingEvidenceUrlText');
    const secret = vi.spyOn(sensitive, 'hasSensitiveEvidence');
    const text = source + ' '.repeat(180);
    parseAdditionalObservationText(text);
    expect(url).toHaveBeenCalledWith(text);
    expect(secret).toHaveBeenCalledWith(text);
    expect(url).toHaveBeenCalledTimes(1);
    expect(secret).toHaveBeenCalledTimes(1);
    url.mockRestore(); secret.mockRestore();
  });
  it.each([
    source + ' '.repeat(170) + ' card number 4111 1111 1111 1111',
    source + ' '.repeat(170) + ' person@example.com',
    source + ' '.repeat(170) + ' /account',
    source + ' '.repeat(170) + ' https://example.com',
    source + '\u200b', source + '\u0000', source + '\u2028',
    source + ' $5/month /account', source + ' $5/month %2Faccount',
  ])('rejects unsafe complete source: %s', text => {
    expect(parseAdditionalObservationText(text)).toEqual([]);
  });
  it('preserves permitted ASCII and Unicode whitespace literally', () => {
    const text = '\t' + source + '\u00a0';
    expect(parseAdditionalObservationText(text)[0]?.evidence).toBe(text);
  });
  it('does not infer a fee or currency from a bare number', () => {
    expect(parseAdditionalObservationText('A 5 processing fee applies to this offer.')).toEqual([]);
  });
  it.each([
    'This offer includes a $5 processing fee already included in the quoted price.',
    'This order includes a €3 additional fee already included in the base price.',
    'The price includes all taxes and fees.',
    'This offer includes no processing fee.',
    'This offer includes a waived $5 processing fee.',
    'This offer includes a $0 processing fee.',
    'This offer might include a $5 processing fee.',
    'This other offer includes a $5 processing fee.',
  ])('does not disclose a fee from included-price, waived, zero, or ambiguous wording: %s', text => {
    expect(parseAdditionalObservationText(text)).toEqual([]);
  });
});

describe('frozen exposed-development clause matrix', () => {
  const matrix = JSON.parse(readFileSync('qa/billing/t07-coverage/labels.json', 'utf8')) as { label: string; source: string; count: number }[];
  for (const row of matrix) it(`${row.label}: ${row.source}`, () => {
    expect(parseAdditionalObservationText(row.source)).toHaveLength(row.count);
  });
  it('keeps legacy single-source evidence and exact matched clauses for multiple claims', () => {
    const source = 'Cancellation requires contacting support. Service fee $3. Offer ends today.';
    expect(parseAdditionalObservationText(source).map(o => o.evidence)).toEqual(['Cancellation requires contacting support.', 'Service fee $3.', 'Offer ends today.']);
  });
});
