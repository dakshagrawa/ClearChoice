import { isFilePortRequestV2, isFilePortResponseV2, isFileExtractionV2, isFileExtractRequestV2 } from './messages';
import { expect, it } from 'vitest';
import { isFilePortRequest, isFilePortResponse, isFileExtraction, isFileInvalidation, isFileAdmission, isFileValidation, isWorkerRequest, isContentRequest } from './messages';
const intentId = 'a'.repeat(32);
it('keeps the exact file protocol separate from persistent/generic worker requests', () => {
 for (const request of [{ type: 'FILE_PREPARE', version: 1 }, { type: 'FILE_APPROVE', version: 1, intentId }, { type: 'FILE_REVOKE', version: 1, intentId }]) {
  expect(isFilePortRequest(request)).toBe(true); expect(isWorkerRequest(request)).toBe(false);
  for (const invalid of [{ ...request, path: '/private' }, { ...request, version: 2 }, { ...request, intentId: 'bad' }]) expect(isFilePortRequest(invalid)).toBe(false);
 }
 const extraction = { type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, requestId: 'scan', epoch: 0 };
 expect(isContentRequest(extraction)).toBe(true); expect(isWorkerRequest(extraction)).toBe(false);
 expect(isContentRequest({ ...extraction, title: 'forbidden' })).toBe(false);
 for (const epoch of [-1, 1.5, Infinity, '0']) expect(isContentRequest({ ...extraction, epoch })).toBe(false);
 expect(isFileInvalidation({ type: 'CLEARCHOICE_FILE_INVALIDATE', version: 1, requestId: 'scan' })).toBe(true);
 expect(isFileInvalidation({ type: 'CLEARCHOICE_FILE_INVALIDATE', version: 1, requestId: 'scan', url: 'forbidden' })).toBe(false);
 const admission = { type: 'CLEARCHOICE_FILE_ADMIT', version: 1, requestId: 'scan' };
 expect(isFileAdmission(admission)).toBe(true); expect(isWorkerRequest(admission)).toBe(false); expect(isContentRequest(admission)).toBe(false);
 for (const invalid of [{ ...admission, url: 'forbidden' }, { ...admission, version: 2 }, { ...admission, requestId: '' }]) expect(isFileAdmission(invalid)).toBe(false);
 const validation = { type: 'CLEARCHOICE_FILE_VALIDATE', version: 1, requestId: 'scan' };
 expect(isFileValidation(validation)).toBe(true); expect(isWorkerRequest(validation)).toBe(false); expect(isContentRequest(validation)).toBe(false);
 for (const invalid of [{ ...validation, path: '/private' }, { ...validation, version: 2 }, { ...validation, requestId: '' }]) expect(isFileValidation(invalid)).toBe(false);
 for (const request of [{ type: 'CLEARCHOICE_FILE_PUBLISH', version: 1, requestId: 'scan' }, { type: 'CLEARCHOICE_FILE_CLEAR', version: 1, requestId: 'scan' }, { type: 'CLEARCHOICE_FILE_CLEAR_ALL', version: 1, epoch: 100 }]) {
  expect(isContentRequest(request)).toBe(true); expect(isWorkerRequest(request)).toBe(false);
  expect(isContentRequest({ ...request, path: '/private' })).toBe(false);
  expect(isContentRequest({ ...request, version: 2 })).toBe(false);
 }
});
it('validates matching accepted counts and rejects unsafe/surplus popup output', () => {
 const finding = { kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: 'Recurring charge detected ($12 per month).' };
 const result = { type: 'FILE_RESULT', version: 1, intentId, status: 'supported', findingCount: 1, findings: [finding] };
 expect(isFilePortResponse(result)).toBe(true);
 for (const invalid of [{ ...result, findingCount: 0 }, { ...result, path: 'secret' }, { ...result, findings: [{ ...finding, screenedExcerpt: 'file:///private/secret' }] }, { ...result, findings: [{ ...finding, screenedExcerpt: 'Renews at $12 per month C:\\Users\\Private' }] }, { ...result, findings: [{ ...finding, id: 'persistent' }] }]) expect(isFilePortResponse(invalid)).toBe(false);
 const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 2, requestId: 'scan', findings: [{ ...finding, version: 2, requestId: 'scan' }] };
 const extracted = { type: 'CLEARCHOICE_FILE_EXTRACT', version: 1, requestId: 'scan', status: 'supported', batch };
 expect(isFileExtraction(extracted)).toBe(true);
 expect(isFileExtraction({ ...extracted, requestId: 'different' })).toBe(false);
 expect(isFileExtraction({ ...extracted, status: 'unsupported-context' })).toBe(false);
 expect(isFileExtraction({ ...extracted, batch: { ...batch, version: 1 } })).toBe(false);
});

it('rejects unscoped, malformed or non-finite cleanup epochs', () => {
 for (const epoch of [undefined, 0, -1, NaN, Infinity, '100']) expect(isContentRequest({ type: 'CLEARCHOICE_FILE_CLEAR_ALL', version: 1, epoch })).toBe(false);
 expect(isContentRequest({ type: 'CLEARCHOICE_FILE_CLEAR_ALL', version: 1 })).toBe(false);
});

it('v2 has separate exact live file wire shapes and preserves strict v1', () => {
 const finding = { kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: 'Recurring charge detected ($12 per month).' };
 const result = { type: 'FILE_RESULT', version: 2, intentId, status: 'supported', findingCount: 1, findings: [finding] };
 const batch = { type: 'CLEARCHOICE_FINDINGS_BATCH', version: 3, requestId: 'scan', findings: [{ ...finding, version: 3, requestId: 'scan' }] };
 const extracted = { type: 'CLEARCHOICE_FILE_EXTRACT', version: 2, requestId: 'scan', status: 'supported', batch };
 expect(isFilePortRequestV2({ type: 'FILE_PREPARE', version: 2 })).toBe(true);
 expect(isFilePortRequest({ type: 'FILE_PREPARE', version: 2 })).toBe(false);
 expect(isFileExtractRequestV2({ type: 'CLEARCHOICE_FILE_EXTRACT', version: 2, requestId: 'scan', epoch: 0 })).toBe(true);
 expect(isFileExtractionV2(extracted)).toBe(true); expect(isFileExtraction(extracted)).toBe(false);
 expect(isFilePortResponseV2(result)).toBe(true); expect(isFilePortResponse(result)).toBe(false);
 // V2 findings must be dense: every position is validated, not just present elements.
 const sparseMiddle: unknown[] = Array(2); sparseMiddle[1] = finding;
 const sparseWhole: unknown[] = Array(3);
 const sparseTail: unknown[] = [finding, finding, undefined]; delete sparseTail[2];
 for (const sparse of [Array(1), sparseMiddle, sparseWhole, sparseTail]) {
  const sparseResult = { ...result, findingCount: sparse.length, findings: sparse };
  expect(isFilePortResponseV2(sparseResult)).toBe(false);
 }
 expect(isFilePortResponseV2({ ...result, findings: [finding] })).toBe(true);
 expect(isFilePortResponseV2({ ...result, findingCount: 2 })).toBe(false);
 // Keep the legacy v1 predicate's historical behavior unchanged.
 expect(isFilePortResponse({ ...result, version: 1, findings: Array(1) })).toBe(true);
 for (const invalid of [{ ...result, path: 'private' }, { ...result, findingCount: 0 }, { ...result, status: 'unsupported-context' }, { ...result, findings: [{ ...finding, screenedExcerpt: '$12/mo C:\\private' }] }, { ...result, findings: [{ ...finding, id: 'private' }] }]) expect(isFilePortResponseV2(invalid)).toBe(false);
 for (const invalid of [{ ...extracted, requestId: 'other' }, { ...extracted, status: 'unsupported-context' }, { ...extracted, batch: { ...batch, version: 2 } }, { ...extracted, path: 'private' }]) expect(isFileExtractionV2(invalid)).toBe(false);
});
