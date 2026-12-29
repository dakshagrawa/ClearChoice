import { normalizeVisibleText } from '../core/normalize';
import { hasSensitiveEvidence, hasSensitiveSourceEvidence } from '../core/sensitive';
import { buildStructuredSummary, isStructuredSummary } from '../core/structured-summary';
import type { FindingKind, FindingReason } from '../core/types';
import { isValidFindingPair, isValidRequestId, isScreenedCandidate, MAX_EXCERPT_LENGTH, MAX_FINDING_BATCH } from './finding-dto';
import type { ScreenedCandidate } from './finding-dto';
import { hasUnsafeFindingEvidenceUrlText, MAX_FINDING_EVIDENCE_SOURCE_LENGTH } from './finding-evidence-safety';

export type LiveKind = FindingKind | 'cancellation-restriction' | 'disclosed-fee' | 'deadline-countdown-message' | 'visible-choice-imbalance';
export type LiveReason = FindingReason | 'stated-cancellation-condition' | 'stated-additional-fee' | 'visible-deadline-or-countdown' | 'measured-choice-size-difference';
export function isLivePair(kind: unknown, reason: unknown): boolean {
  return isValidFindingPair(kind, reason)
    || (kind === 'cancellation-restriction' && reason === 'stated-cancellation-condition')
    || (kind === 'disclosed-fee' && reason === 'stated-additional-fee')
    || (kind === 'deadline-countdown-message' && reason === 'visible-deadline-or-countdown')
    || (kind === 'visible-choice-imbalance' && reason === 'measured-choice-size-difference');
}
export type LiveCandidate = { version: 3; requestId: string; kind: LiveKind; reason: LiveReason; screenedExcerpt: string };
export type LiveBatch = { type: 'CLEARCHOICE_FINDINGS_BATCH'; version: 3; requestId: string; findings: LiveCandidate[] };
export type LiveReceipt = { ok: true; version: 3; requestId: string; findingCount: number; savedCount: number; pageOnlyIndices: number[] };
function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
// Deliberate parity with the private legacy control guard; do not widen that boundary.
function safe(text: string): boolean {
  if (text.length > MAX_FINDING_EVIDENCE_SOURCE_LENGTH) return false;
  const unsafeControl = Array.from(text).some(character => {
    const code = character.codePointAt(0)!;
    return /\p{Cf}/u.test(character) || (code < 32 && code !== 9 && code !== 10 && code !== 13)
      || (code >= 127 && code <= 159) || code === 0x2028 || code === 0x2029;
  });
  return !unsafeControl && !hasSensitiveEvidence(text) && !hasUnsafeFindingEvidenceUrlText(text);
}
export function isLiveCandidate(value: unknown): value is LiveCandidate {
  return exact(value, ['version', 'requestId', 'kind', 'reason', 'screenedExcerpt']) && value.version === 3
    && isValidRequestId(value.requestId) && isLivePair(value.kind, value.reason)
    && typeof value.screenedExcerpt === 'string' && value.screenedExcerpt.length > 0
    && value.screenedExcerpt.length <= MAX_EXCERPT_LENGTH && safe(value.screenedExcerpt)
    && normalizeVisibleText(value.screenedExcerpt) === value.screenedExcerpt
    && isStructuredSummary(value.screenedExcerpt, value.kind as LiveKind, value.reason as LiveReason);
}
export function toLiveCandidate(raw: { evidence: string; kind: LiveKind; reason: LiveReason }, requestId: string): LiveCandidate | null {
  if (!isValidRequestId(requestId) || !isLivePair(raw.kind, raw.reason)) return null;
  if (typeof raw.evidence !== 'string' || !safe(raw.evidence) || hasSensitiveSourceEvidence(raw.evidence)) return null;
  const normalized = normalizeVisibleText(raw.evidence);
  if (!normalized || !safe(normalized) || hasSensitiveSourceEvidence(normalized)) return null;
  const truncated = normalized.slice(0, MAX_EXCERPT_LENGTH).trim();
  if (!truncated || !safe(truncated)) return null;
  const candidate: LiveCandidate = {
    version: 3,
    requestId,
    kind: raw.kind,
    reason: raw.reason,
    screenedExcerpt: buildStructuredSummary(raw.kind, raw.reason, normalized),
  };
  return isLiveCandidate(candidate) ? candidate : null;
}
export function isLiveBatch(value: unknown): value is LiveBatch {
  return exact(value, ['type', 'version', 'requestId', 'findings']) && value.type === 'CLEARCHOICE_FINDINGS_BATCH'
    && value.version === 3 && isValidRequestId(value.requestId) && Array.isArray(value.findings)
    && value.findings.length <= MAX_FINDING_BATCH && Array.from(value.findings).every(isLiveCandidate)
    && value.findings.every(item => item.requestId === value.requestId);
}
export function partitionLiveBatch(batch: LiveBatch): { retained: ScreenedCandidate[]; pageOnlyIndices: number[] } {
  const retained: ScreenedCandidate[] = []; const pageOnlyIndices: number[] = [];
  batch.findings.forEach((item, index) => {
    const legacy = { ...item, version: 2 };
    if (isScreenedCandidate(legacy)) retained.push(legacy); else pageOnlyIndices.push(index);
  });
  return { retained, pageOnlyIndices };
}
export function isLiveReceipt(value: unknown, batch: LiveBatch): value is LiveReceipt {
  if (!exact(value, ['ok', 'version', 'requestId', 'findingCount', 'savedCount', 'pageOnlyIndices'])) return false;
  const expected = partitionLiveBatch(batch);
  return value.ok === true && value.version === 3 && value.requestId === batch.requestId
    && value.findingCount === batch.findings.length && value.savedCount === expected.retained.length
    && Array.isArray(value.pageOnlyIndices) && value.pageOnlyIndices.length === expected.pageOnlyIndices.length
    && Array.from(value.pageOnlyIndices).every((item, index) => item === expected.pageOnlyIndices[index]);
}
