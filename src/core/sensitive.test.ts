import { describe, expect, it } from 'vitest';

import { hasSensitiveDisplayData, hasSensitiveEvidence, hasSensitiveSourceEvidence } from './sensitive';

describe('hasSensitiveDisplayData', () => {
  it('recognizes a displayed CVV2 value', () => {
    expect(hasSensitiveDisplayData('CVV2: 123')).toBe(true);
  });

  it('recognizes a displayed security-code value', () => {
    expect(hasSensitiveDisplayData('security code 123')).toBe(true);
  });

  it('does not treat bare security-code wording as displayed data', () => {
    expect(hasSensitiveDisplayData('A security code is needed to sign in')).toBe(false);
  });

  it.each([
    '**** 4242',
    'Card **** 4242',
    'Card:**** 4242',
    'Card ending:•••• 4242',
    'Card (**** 4242)',
    'Card [**** 4242]',
    '(•••• 4242)',
    '[•••• 4242]',
    'Payment card:xxxx 4242',
    'Card ending:XXXX 4242',
    'Payment xxxx 4242',
    'Payment:xxxx 4242',
    'Payment (xxxx 4242)',
    'Payment method: XXXX 4242',
  ])('recognizes a masked card with an allowed prefix context: %s', (text) => {
    expect(hasSensitiveDisplayData(text)).toBe(true);
  });

  it.each([
    'SKU-xxxx 4242',
    'SKU:xxxx 4242',
    'https://example.test/xxxx 4242',
    'note/xxxx 4242',
  ])('does not mistake ordinary punctuation text for a masked card: %s', (text) => {
    expect(hasSensitiveDisplayData(text)).toBe(false);
  });
});

describe('complete-source sensitive labels', () => {
  it.each([
    'License code: [AB12] renews with this plan at $18 per month',
    'Account number=({AB12}) renews with this plan at $18 per month',
    'Password # «AB12» renews with this plan at $18 per month',
    'Access token: — [AB12] renews with this plan at $18 per month',
    'License code: （AB12） renews with this plan at $18 per month',
  ])('withholds an explicit value introduced by punctuation: %s', (source) => {
    expect(hasSensitiveSourceEvidence(source)).toBe(true);
  });

  it('keeps a punctuated dangling label fail-closed for associated sources only', () => {
    expect(hasSensitiveSourceEvidence('Account number: [', true)).toBe(true);
    expect(hasSensitiveSourceEvidence('Account number: [')).toBe(false);
  });

  it('preserves delimiter-free disclosures and legacy evidence decoding', () => {
    expect(hasSensitiveSourceEvidence('License code included (optional) at $18 per month')).toBe(false);
    expect(hasSensitiveEvidence('License code: [AB12] renews with this plan at $18 per month')).toBe(false);
  });
});

describe('complete-source opaque token boundaries', () => {
  it.each([
    'Ref(CUST-918273)',
    'Ref[CUST-918273],included',
    'Ref{CUST-918273};included',
    'Ref“CUST-918273”',
    'Ref:CUST-918273,included',
    'Ref.CUST-918273',
    'Ref—CUST-918273',
    'Ref(sk_test_9a8b7c6d5e4f3g2h)',
    'Ref(dG9rZW5fMTIzNDU2Nzg=)',
    'Ref(Q4M8-V9P2-K7R1)',
  ])('withholds an opaque token next to ordinary punctuation: %s', (source) => {
    expect(hasSensitiveSourceEvidence(source)).toBe(true);
  });

  it.each([
    'Plan(Annual-Plan-Blue)',
    'Plan[iPhone15Pro/Max], starts 2026-09-28',
    'Plan(256GB; USB-C), $24.00/month',
    'Plan — Save20Now, includes 1080P',
    'Order2026A, MONTH-TO-MONTH',
    'Totals: ($12345678.90) and ($12345678,90)',
  ])('admits legitimate near-neighbor text: %s', (source) => {
    expect(hasSensitiveSourceEvidence(source)).toBe(false);
  });
});
