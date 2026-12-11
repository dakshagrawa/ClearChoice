import { findingSourceElements, findingSources } from '../core/source-provenance';
import { hasSensitiveSourceEvidence } from '../core/sensitive';
import type { Finding } from '../core/types';
import type { ViewFinding } from './observations';
import { toLiveCandidate, isLiveBatch } from '../shared/live-findings';
import type { LiveBatch } from '../shared/live-findings';
import { isValidRequestId, MAX_FINDING_BATCH, toScreenedCandidate } from '../shared/finding-dto';
import { CLEARCHOICE_FINDINGS_BATCH, isFindingsBatchRequest } from '../shared/messages';
import type { ScreenedFindingsBatchRequest } from '../shared/messages';

/** Create once per scan; pass the same ID to buildFindingBatch on retries. */
export function createScanRequestId(): string {
  if (typeof globalThis.crypto?.getRandomValues !== 'function') throw new Error('Web Crypto unavailable');
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// The checked-offer producer establishes ownership of its distinct sources.
// Keep this scan-local: never infer association from equal text or DOM proximity.
function ambiguousOfferSources(findings: readonly ViewFinding[]): Set<Element> {
  const withheld = new Set<Element>();
  for (const finding of findings) {
    if (finding.kind !== 'preselected-addon') continue;
    const sources = findingSources(finding), elements = findingSourceElements(finding);
    if (!sources || sources.length < 2 || !elements || elements.length !== sources.length) continue;
    if (sources.some(source => source !== null && hasSensitiveSourceEvidence(source, true))) {
      for (const element of elements) withheld.add(element);
    }
  }
  return withheld;
}

/** Preserve DOM order and source mapping; only the authorized worker owns hashes/ordinals. */
export async function buildFindingBatchWithSources(findings: readonly Finding[], requestId: string): Promise<{ batch: ScreenedFindingsBatchRequest; eligibleFindings: Finding[] }> {
  if (!isValidRequestId(requestId)) throw new Error('Invalid request ID');
  const withheld = ambiguousOfferSources(findings);
  const screened = findings.flatMap((finding) => {
    if (findingSourceElements(finding)?.some(element => withheld.has(element))) return [];
    const sources = findingSources(finding);
    if (!sources?.length || sources.some(source => source === null) || sources.reduce<number>((n, source) => n + (source?.length ?? 0), 0) > 2048) return [];
    // Screen each complete source separately, without fabricated separators.
    if (sources.some(source => !source || hasSensitiveSourceEvidence(source, sources.length > 1) || !toScreenedCandidate({ ...finding, evidence: source }, requestId))) return [];
    const dto = toScreenedCandidate(finding, requestId);
    return dto ? [{ dto, finding }] : [];
  });
  if (screened.length > MAX_FINDING_BATCH) throw new Error('Finding batch exceeds 100 eligible items');
  const batch: ScreenedFindingsBatchRequest = {
    type: CLEARCHOICE_FINDINGS_BATCH, version: 2, requestId, findings: screened.map(({ dto }) => dto),
  };
  if (!isFindingsBatchRequest(batch)) throw new Error('Invalid finding batch');
  return { batch, eligibleFindings: screened.map(({ finding }) => finding) };
}

export async function buildFindingBatch(findings: readonly Finding[], requestId: string): Promise<ScreenedFindingsBatchRequest> {
  return (await buildFindingBatchWithSources(findings, requestId)).batch;
}

export async function buildLiveFindingBatchWithSources(findings: readonly ViewFinding[], requestId: string): Promise<{ batch: LiveBatch; eligibleFindings: ViewFinding[] }> {
  if (!isValidRequestId(requestId)) throw new Error('Invalid request ID');
  const withheld = ambiguousOfferSources(findings);
  const screened = findings.flatMap(finding => {
    if (findingSourceElements(finding)?.some(element => withheld.has(element))) return [];
    const sources = findingSources(finding);
    if (!sources?.length || sources.some(source => source === null) || sources.reduce<number>((n, source) => n + (source?.length ?? 0), 0) > 2048) return [];
    // Screen each complete source separately, without fabricated separators.
    if (sources.some(source => !source || hasSensitiveSourceEvidence(source, sources.length > 1) || !toLiveCandidate({ ...finding, evidence: source }, requestId))) return [];
    const dto = toLiveCandidate(finding, requestId);
    return dto ? [{ dto, finding }] : [];
  });
  if (screened.length > MAX_FINDING_BATCH) throw new Error('Finding batch exceeds 100 eligible items');
  const batch: LiveBatch = { type: CLEARCHOICE_FINDINGS_BATCH, version: 3, requestId, findings: screened.map(item => item.dto) };
  if (!isLiveBatch(batch)) throw new Error('Invalid live finding batch');
  return { batch, eligibleFindings: screened.map(item => item.finding) };
}
