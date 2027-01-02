import { expect, it } from 'vitest';
import { isAutomaticObservation } from './messages';

it('admits only the exact v2 automatic wrapper with a dense v3 batch', () => {
  const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 3, requestId: 'auto-live', findings: [
    { version: 3, requestId: 'auto-live', kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: 'Recurring charge detected ($12 per month).' },
  ] };
  const request = { type: 'CLEARCHOICE_AUTO_SUBMIT', version: 2, generation: 1, batch };
  expect(isAutomaticObservation(request)).toBe(true);
  expect(isAutomaticObservation({ ...request, extra: true })).toBe(false);
  expect(isAutomaticObservation({ ...request, version: 1 })).toBe(false);
  expect(isAutomaticObservation({ ...request, batch: { ...batch, findings: Array(1) } })).toBe(false);
  expect(isAutomaticObservation({ ...request, batch: { ...batch, findings: [{ ...batch.findings[0], requestId: 'other' }] } })).toBe(false);
});
