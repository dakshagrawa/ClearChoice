import { describe, expect, it } from 'vitest';
import type { Finding } from '../core/types';
import { isLiveBatch, isLiveCandidate, isLiveReceipt, partitionLiveBatch, toLiveCandidate } from './live-findings';
import { isScreenedCandidate } from './finding-dto';
import { isAnalyzeResponse, isContentRequest, isFindingsBatchRequest, isLiveAnalyzeResponse, isWorkerRequest } from './messages';
const finding = (evidence: string) => ({ kind: 'recurring-charge', reason: 'renewal-language', evidence } as Finding);
const candidate = toLiveCandidate(finding('Renews for $12/mo until cancelled.'), 'request')!;
const legacy = toLiveCandidate(finding('Renews every month for $12.'), 'request')!;
const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH' as const, version: 3 as const, requestId: 'request', findings: [candidate, legacy] };
describe('separate manual live boundary', () => {
  it('accepts live cadence without widening old DTOs or batches', () => {
    expect(isLiveCandidate(candidate)).toBe(true);
    expect(isScreenedCandidate({ ...candidate, version: 2 })).toBe(false);
    expect(isFindingsBatchRequest(batch)).toBe(false);
    expect(isLiveBatch(batch)).toBe(true);
    expect(partitionLiveBatch(batch)).toEqual({ retained: [{ ...legacy, version: 2 }], pageOnlyIndices: [0] });
  });
  it.each(['x'.repeat(2049), 'Renews for $12/mo. ' + 'safe '.repeat(40) + 'example.com/private', 'Renews for $12/mo.\u200b', 'Renews for $12/mo.\u0000', 'Renews for $12/mo. user@example.com', 'Renews for $12/mo. /private', 'Renews for $12/mo. ?token=private'])('screens the entire raw source: %s', source => {
    expect(toLiveCandidate(finding(source), 'request')).toBeNull();
  });
  it('rejects malformed leaves and batches', () => {
    for (const bad of [{ ...candidate, extra: true }, { ...candidate, version: 2 }, { ...candidate, reason: 'unknown' }, { ...candidate, screenedExcerpt: 'unsafe /private' }]) expect(isLiveCandidate(bad)).toBe(false);
    expect(isLiveBatch({ ...batch, findings: Array(1) })).toBe(false);
    for (const bad of [{ ...batch, extra: true }, { ...batch, requestId: 'other' }, { ...batch, findings: Array(101).fill(candidate) }]) expect(isLiveBatch(bad)).toBe(false);
  });
  it('checks exact correlated receipts including independently derived positions', () => {
    const receipt = { ok: true, version: 3, requestId: 'request', findingCount: 2, savedCount: 1, pageOnlyIndices: [0] };
    expect(isLiveReceipt({ ...receipt, pageOnlyIndices: Array(1) }, batch)).toBe(false);
    expect(isLiveReceipt(receipt, batch)).toBe(true);
    for (const change of [{ extra: true }, { requestId: 'other' }, { findingCount: 1 }, { savedCount: 2 }, { pageOnlyIndices: [1] }, { pageOnlyIndices: [0, 0] }, { pageOnlyIndices: [-1] }, { pageOnlyIndices: [] }]) expect(isLiveReceipt({ ...receipt, ...change }, batch)).toBe(false);
  });
  it('negotiates exact requests and counts, without admitting v3 through old branches', () => {
    expect(isWorkerRequest({ type: 'CLEARCHOICE_ANALYZE', version: 2 })).toBe(true);
    expect(isContentRequest({ type: 'CLEARCHOICE_ANALYZE', version: 2, requestId: 'request', nonce: 'nonce' })).toBe(true);
    expect(isContentRequest({ type: 'CLEARCHOICE_ANALYZE', version: 2 })).toBe(false);
    expect(isWorkerRequest({ type: 'CLEARCHOICE_SUBMIT', version: 2, nonce: 'nonce', batch })).toBe(true);
    expect(isWorkerRequest({ type: 'CLEARCHOICE_SUBMIT', nonce: 'nonce', batch })).toBe(false);
    const response = { ok: true, version: 2, status: 'supported', findingCount: 2, savedCount: 1, pageOnlyCount: 1 };
    expect(isLiveAnalyzeResponse(response)).toBe(true);
    expect(isAnalyzeResponse(response)).toBe(false);
    expect(isLiveAnalyzeResponse({ ...response, savedCount: 0 })).toBe(false);
    expect(isLiveAnalyzeResponse({ ...response, status: 'unsupported-context' })).toBe(false);
  });
});
