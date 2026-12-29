import { describe, expect, it } from 'vitest';
import { extractSummaryCue } from '../shared/brand';
import { hasUnsafeUrlText } from '../shared/finding-dto';
import type { LiveKind, LiveReason } from '../shared/live-findings';
import { buildStructuredSummary, isStructuredSummary } from './structured-summary';

describe('structured-summary (#533)', () => {
  const baseCases: Array<{ kind: LiveKind; reason: LiveReason; expected: string }> = [
    { kind: 'recurring-charge', reason: 'price-cadence', expected: 'Recurring charge detected.' },
    { kind: 'recurring-charge', reason: 'renewal-language', expected: 'Automatic renewal language detected.' },
    { kind: 'recurring-charge', reason: 'subscription-language', expected: 'Subscription language detected.' },
    { kind: 'preselected-addon', reason: 'checked-paid-control', expected: 'Preselected paid option detected.' },
    { kind: 'cancellation-restriction', reason: 'stated-cancellation-condition', expected: 'Cancellation condition stated.' },
    { kind: 'disclosed-fee', reason: 'stated-additional-fee', expected: 'Additional fee disclosed.' },
    { kind: 'deadline-countdown-message', reason: 'visible-deadline-or-countdown', expected: 'Deadline or countdown message detected.' },
    { kind: 'visible-choice-imbalance', reason: 'measured-choice-size-difference', expected: 'Choice button size difference detected.' },
  ];

  it.each(baseCases)('builds exact base template for ($kind, $reason) without cues', ({ kind, reason, expected }) => {
    const summary = buildStructuredSummary(kind, reason, '');
    expect(summary).toBe(expected);
    expect(hasUnsafeUrlText(summary)).toBe(false);
    expect(isStructuredSummary(summary)).toBe(true);
  });

  const cueCases: Array<{ kind: LiveKind; reason: LiveReason; raw: string; expected: string; expectedPill?: string }> = [
    {
      kind: 'recurring-charge',
      reason: 'price-cadence',
      raw: 'Billed $12/mo until canceled',
      expected: 'Recurring charge detected ($12 per month).',
      expectedPill: '$12/mo',
    },
    {
      kind: 'recurring-charge',
      reason: 'renewal-language',
      raw: 'Renews automatically at $19.99/mo',
      expected: 'Automatic renewal language detected ($19.99 per month).',
      expectedPill: '$19.99/mo',
    },
    {
      kind: 'recurring-charge',
      reason: 'subscription-language',
      raw: 'Membership costs $5 per week',
      expected: 'Subscription language detected ($5 per week).',
      expectedPill: '$5/wk',
    },
    {
      kind: 'recurring-charge',
      reason: 'price-cadence',
      raw: 'Plan bills $5/week',
      expected: 'Recurring charge detected ($5 per week).',
      expectedPill: '$5/wk',
    },
    {
      kind: 'recurring-charge',
      reason: 'price-cadence',
      raw: 'Annual pass $99/year',
      expected: 'Recurring charge detected ($99 per year).',
      expectedPill: '$99/yr',
    },
    {
      kind: 'recurring-charge',
      reason: 'price-cadence',
      raw: 'Annual pass $99 per year',
      expected: 'Recurring charge detected ($99 per year).',
      expectedPill: '$99/yr',
    },
    {
      kind: 'recurring-charge',
      reason: 'price-cadence',
      raw: 'Charged 19.99 EUR/month',
      expected: 'Recurring charge detected (19.99 EUR per month).',
      expectedPill: '19.99 EUR/mo',
    },
    {
      kind: 'recurring-charge',
      reason: 'price-cadence',
      raw: 'Recurring total £14.50',
      expected: 'Recurring charge detected (£14.50).',
    },
    {
      kind: 'preselected-addon',
      reason: 'checked-paid-control',
      raw: 'Include shipping protection ($4)',
      expected: 'Preselected paid option detected ($4).',
    },
    {
      kind: 'disclosed-fee',
      reason: 'stated-additional-fee',
      raw: 'Processing fee of $4.99 applies at checkout',
      expected: 'Additional fee disclosed ($4.99).',
    },
    {
      kind: 'deadline-countdown-message',
      reason: 'visible-deadline-or-countdown',
      raw: 'Special offer expires in 15 minutes',
      expected: 'Deadline or countdown message detected (15 minutes).',
      expectedPill: '15 minutes',
    },
    {
      kind: 'deadline-countdown-message',
      reason: 'visible-deadline-or-countdown',
      raw: 'Hurry, sale ends in 2 hours',
      expected: 'Deadline or countdown message detected (2 hours).',
      expectedPill: '2 hours',
    },
    {
      kind: 'deadline-countdown-message',
      reason: 'visible-deadline-or-countdown',
      raw: 'Cart expires in 3 days',
      expected: 'Deadline or countdown message detected (3 days).',
      expectedPill: '3 days',
    },
    {
      kind: 'deadline-countdown-message',
      reason: 'visible-deadline-or-countdown',
      raw: 'Cart reserved for TODAY only',
      expected: 'Deadline or countdown message detected (today).',
      expectedPill: 'today',
    },
    {
      kind: 'deadline-countdown-message',
      reason: 'visible-deadline-or-countdown',
      raw: 'Deal ends may 12',
      expected: 'Deadline or countdown message detected (May 12).',
      expectedPill: 'May 12',
    },
    {
      kind: 'cancellation-restriction',
      reason: 'stated-cancellation-condition',
      raw: 'Cancel 7 days before May 12 or pay $50',
      expected: 'Cancellation condition stated.',
    },
    {
      kind: 'visible-choice-imbalance',
      reason: 'measured-choice-size-difference',
      raw: 'Primary accept button is larger than decline for $12/mo',
      expected: 'Choice button size difference detected.',
    },
  ];

  it.each(cueCases)('emits normalized slash-free cue for ($kind, $reason): $expected', ({ kind, reason, raw, expected, expectedPill }) => {
    const summary = buildStructuredSummary(kind, reason, raw);
    expect(summary).toBe(expected);
    expect(hasUnsafeUrlText(summary)).toBe(false);
    expect(isStructuredSummary(summary)).toBe(true);
    if (expectedPill) {
      expect(extractSummaryCue(kind, summary)).toBe(expectedPill);
    }
  });

  it('strips PII, tokens, and verbatim prose (Review Focus #1)', () => {
    const piiSummary = buildStructuredSummary(
      'recurring-charge',
      'renewal-language',
      'Your order for Jane Doe (code K9X4M / purple-tiger-42) renews at $19.99/mo',
    );
    expect(piiSummary).toBe('Automatic renewal language detected ($19.99 per month).');
    expect(piiSummary).not.toMatch(/Jane|Doe|K9X4M|purple-tiger-42/i);
    expect(hasUnsafeUrlText(piiSummary)).toBe(false);
    expect(isStructuredSummary(piiSummary)).toBe(true);

    for (const tokenRaw of [
      'Order AB12 renews every month',
      'Customer CUST-918273 charged $12/mo',
      'Invoice CUST-918273 adds $4 fee',
    ]) {
      const kind: LiveKind = tokenRaw.includes('fee') ? 'disclosed-fee' : 'recurring-charge';
      const reason: LiveReason = tokenRaw.includes('fee') ? 'stated-additional-fee' : 'renewal-language';
      const out = buildStructuredSummary(kind, reason, tokenRaw);
      expect(out).not.toMatch(/AB12|CUST-918273/);
      expect(hasUnsafeUrlText(out)).toBe(false);
      expect(isStructuredSummary(out)).toBe(true);
    }
  });

  it('rejects oversized numeric cues that could resemble account numbers or PANs', () => {
    const panSummary = buildStructuredSummary('recurring-charge', 'price-cadence', 'Card $4111111111111111/mo');
    expect(panSummary).toBe('Recurring charge detected.');
    expect(panSummary).not.toContain('4111');

    const longNumSummary = buildStructuredSummary('disclosed-fee', 'stated-additional-fee', 'Fee $12345678');
    expect(longNumSummary).toBe('Additional fee disclosed.');
    expect(longNumSummary).not.toContain('12345678');
  });

  it('fails closed on unknown or mismatched (kind, reason) pairs without echoing rawEvidence', () => {
    const secretEvidence = 'Jane Doe secret raw evidence $12/mo';
    const invalidPairs: Array<[unknown, unknown]> = [
      ['recurring-charge', 'checked-paid-control'],
      ['preselected-addon', 'price-cadence'],
      ['cancellation-restriction', 'price-cadence'],
      ['unknown-kind', 'price-cadence'],
      ['recurring-charge', 'unknown-reason'],
    ];

    for (const [kind, reason] of invalidPairs) {
      let caught: unknown;
      try {
        buildStructuredSummary(kind as LiveKind, reason as LiveReason, secretEvidence);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).not.toContain('Jane Doe');
      expect((caught as Error).message).not.toContain('secret raw evidence');
    }
  });

  it('strictly validates structured summaries and rejects unsafe or mismatched text', () => {
    const rejected = [
      '',
      '   ',
      'Recurring charge detected',
      'Recurring charge detected..',
      'Recurring charge detected ($12/mo).',
      'Automatic renewal language detected ($19.99/mo).',
      'Subscription language detected ($5/wk).',
      'Recurring charge detected ($99/yr).',
      'Recurring charge detected ($12 per month). Extra text.',
      ' Prefix Recurring charge detected ($12 per month).',
      'Recurring charge detected ($12 per month).\n',
      'Recurring charge detected ($12 per month).\u0000',
      'Recurring charge detected ($12 per month).\u202e',
      'Recurring charge detected ($12 per month).\u200b',
      'Recurring charge detected (Jane Doe).',
      'Recurring charge detected (K9X4M).',
      'Recurring charge detected (15 minutes).',
      'Recurring charge detected (May 12).',
      'Recurring charge detected ($4111111111111111 per month).',
      'Preselected paid option detected ($4 per month).',
      'Preselected paid option detected (15 minutes).',
      'Additional fee disclosed ($4 per week).',
      'Additional fee disclosed (May 12).',
      'Cancellation condition stated ($12).',
      'Cancellation condition stated (May 12).',
      'Choice button size difference detected ($12).',
      'Choice button size difference detected (15 minutes).',
      'Deadline or countdown message detected ($4).',
      'Deadline or countdown message detected ($12 per month).',
      'Your order for Jane Doe renews at $19.99/mo',
      'https://example.com/checkout',
      'example.com',
      'jane@example.com',
      'Recurring charge detected (jane@example.com).',
      'Recurring charge detected (https://example.com).',
    ];

    for (const sample of rejected) {
      expect(isStructuredSummary(sample)).toBe(false);
    }
    expect(isStructuredSummary(null as unknown as string)).toBe(false);
  });

  it('does not loosen raw-text deadline duration cue matching outside structured summaries', () => {
    expect(extractSummaryCue('deadline-countdown-message', 'Offer expires in 15 minutes')).toBe('15 minutes');
    expect(extractSummaryCue('deadline-countdown-message', 'Cancel 7 days before expiration')).toBeNull();
    expect(extractSummaryCue('deadline-countdown-message', 'Account locked (15 minutes)')).toBeNull();
  });

  it('enforces exact (kind, reason) template matching when kind and reason are supplied', () => {
    expect(isStructuredSummary('Recurring charge detected ($12 per month).', 'recurring-charge', 'price-cadence')).toBe(true);
    expect(isStructuredSummary('Preselected paid option detected ($5).', 'recurring-charge', 'price-cadence')).toBe(false);
    expect(isStructuredSummary('Choice button size difference detected.', 'recurring-charge', 'price-cadence')).toBe(false);
    expect(isStructuredSummary('Automatic renewal language detected ($12 per month).', 'recurring-charge', 'price-cadence')).toBe(false);
    expect(isStructuredSummary('Recurring charge detected ($12 per month).', 'recurring-charge', undefined)).toBe(false);
    expect(isStructuredSummary('Recurring charge detected ($12 per month).', undefined, 'price-cadence')).toBe(false);
  });
});
