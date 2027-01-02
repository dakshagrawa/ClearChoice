import { groupLiveCheckoutFindings } from '../core/checkout-group';
import { checkoutSourcesMatch } from '../core/checkout-selection-index';
import { findingSourceElements, findingSources } from '../core/source-provenance';
import { classifyCheckoutContext } from '../core/context';
import { CLEARCHOICE_FILE_EXTRACT, CLEARCHOICE_FILE_ADMIT, CLEARCHOICE_FILE_VALIDATE, CLEARCHOICE_FILE_INVALIDATE, CLEARCHOICE_FILE_PUBLISH, CLEARCHOICE_FILE_CLEAR, CLEARCHOICE_FILE_CLEAR_ALL, isFileEvidenceSafe } from '../shared/messages';
import { removeFileCard, renderFileCard } from './file-card';
import type { FileFinding } from '../shared/messages';
import { detectCheckoutScan } from '../core/detector';
import type { AnalysisResult, Finding } from '../core/types';
import {
  CLEARCHOICE_DISMISSED_GET,
  CLEARCHOICE_AUTO_SUBMIT,
  CLEARCHOICE_AUTO_STATUS,
  CLEARCHOICE_AUTO_DOCUMENT_STATUS,
  isAutomaticDocumentStatus,
  CLEARCHOICE_AUTO_START,
  CLEARCHOICE_FINDINGS_CHALLENGE,
  CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE,
  isAutomaticObservation,
  CLEARCHOICE_DISABLE,
  CLEARCHOICE_DISMISSED_SET,
  CLEARCHOICE_RESTORE,
  CLEARCHOICE_SUBMIT,
  isContentRequest,
} from '../shared/messages';
import type {
  AnalyzeResponse,
  AutomaticDocumentStatus,
  FindingsBatchRequest,
  RestoreResponse,
} from '../shared/messages';
import { buildFindingBatchWithSources, buildLiveFindingBatchWithSources, createScanRequestId } from './candidates';
import { isLiveReceipt } from '../shared/live-findings';
import { observeCheckout } from './observations';
import type { ViewFinding, ViewResult } from './observations';
import { clearSourceActions, createSourceActions } from './source-actions';
import type { LiveBatch, LiveReceipt } from '../shared/live-findings';
const manualLiveRequests = new Map<string, () => boolean>();
import { isOwnedPanelMutation, removePanel, renderAutomaticDiagnostic, renderPanel } from './panel';

const contentSentinel = '__clearchoiceContentListenerInstalled__';
// Retired observers cannot attest a pending worker challenge or occupy a slot.
const automaticRequestIds = new Map<string, { live: () => boolean }>();
const automaticStatusIds = new Map<string, { live: () => boolean }>();
const maxPendingAutomaticRequests = 2;
// Shared with manual Analyze: a queued SPA/DOM revision invalidates old display work.
let documentRevision = 0;
let localPageOnlyDismissed = false;
const fileMode = location.protocol === 'file:';
let fileScan: { requestId: string; revision: number; expires: number; findings?: FileFinding[]; sources?: ViewFinding[]; batch?: LiveBatch; status?: 'supported' | 'unsupported-context' } | undefined;
let fileDisplayId: string | undefined;
// Ephemeral content-side admission slots are invalidated by lifecycle/clear.
const fileAdmissions = new Map<string, symbol>();
const fileCleanupDeadlineMs = 1_000;
const pendingFileCleanups = new Set<() => void>();
function validateFileForCleanup(requestId: string): Promise<unknown> {
  return new Promise(resolve => {
    const finish = (response?: unknown) => {
      if (!pendingFileCleanups.delete(cancel)) return;
      clearTimeout(timer);
      resolve(response);
    };
    const cancel = () => finish();
    const timer = setTimeout(cancel, fileCleanupDeadlineMs);
    pendingFileCleanups.add(cancel);
    try {
      void chrome.runtime.sendMessage({ type: CLEARCHOICE_FILE_VALIDATE, version: 1, requestId }).then(finish, cancel);
    } catch { cancel(); }
  });
}
function invalidateFile(): void {
  clearSourceActions();
  documentRevision++;
  fileAdmissions.clear();
  for (const cancel of pendingFileCleanups) cancel();
  const requestId = fileScan?.requestId ?? fileDisplayId; fileScan = undefined; fileDisplayId = undefined;
  removeFileCard();
  if (requestId) void chrome.runtime.sendMessage({ type: CLEARCHOICE_FILE_INVALIDATE, version: 1, requestId }).catch(() => undefined);
}
const fileScanLive = (requestId: string): boolean => fileMode && fileScan?.requestId === requestId
  && fileScan.revision === documentRevision && Date.now() < fileScan.expires;

function legacyFileSourcesStillCurrent(sources: readonly ViewFinding[]): boolean {
  const expected = new Map<Element, string>();
  for (const finding of sources) {
    const raw = findingSources(finding);
    const elements = findingSourceElements(finding);
    if (!raw?.length || !elements || raw.length !== elements.length) return false;
    for (const [i, element] of elements.entries()) {
      const text = raw[i];
      if (text == null || (expected.has(element) && expected.get(element) !== text)) return false;
      expected.set(element, text);
    }
  }
  return checkoutSourcesMatch(document.documentElement, expected);
}

export async function submitAutomaticStatus(generation: number, status: AutomaticDocumentStatus['status'], signal?: AbortSignal, live: () => boolean = () => true): Promise<void> {
  const requestId = createScanRequestId();
  const request = { type: CLEARCHOICE_AUTO_DOCUMENT_STATUS, version: 1, generation, requestId, status };
  if (signal?.aborted || !live() || automaticStatusIds.size >= maxPendingAutomaticRequests || !isAutomaticDocumentStatus(request)) throw new Error('Automatic status unavailable');
  const entry = { live };
  automaticStatusIds.set(requestId, entry);
  const retire = () => { if (automaticStatusIds.get(requestId) === entry) automaticStatusIds.delete(requestId); };
  signal?.addEventListener('abort', retire, { once: true });
  try {
    let reply: unknown;
    try { reply = await chrome.runtime.sendMessage(request); }
    catch { if (signal?.aborted || !live()) return; throw new AutomaticObservationFailure(true); }
    if (signal?.aborted || !live()) return; // A superseding DOM revision owns the next scan.
    if (typeof reply === 'object' && reply !== null && Object.keys(reply).length === 2
      && 'ok' in reply && reply.ok === false && 'error' in reply
      && (reply.error === 'retryable-failure' || reply.error === 'request-failed'))
      throw new AutomaticObservationFailure(reply.error === 'retryable-failure');
    if (typeof reply !== 'object' || reply === null || Object.keys(reply).length !== 1 || !('ok' in reply) || reply.ok !== true)
      throw new AutomaticObservationFailure(false);
  } finally { retire(); signal?.removeEventListener('abort', retire); }
}

export class AutomaticObservationFailure extends Error {
  constructor(readonly retryable: boolean) { super('Automatic observation refused'); }
}

/** Task 10 will call this only after its opt-in checkout observer screens a batch. */
export function submitAutomaticObservation(generation: number, batch: LiveBatch, signal?: AbortSignal, live?: () => boolean): Promise<LiveReceipt>;
export function submitAutomaticObservation(generation: number, batch: FindingsBatchRequest, signal?: AbortSignal, live?: () => boolean): Promise<{ ok: true; findingCount: number }>;
export async function submitAutomaticObservation(generation: number, batch: FindingsBatchRequest | LiveBatch, signal?: AbortSignal, live: () => boolean = () => true): Promise<LiveReceipt | { ok: true; findingCount: number }> {
  const request = { type: CLEARCHOICE_AUTO_SUBMIT, version: batch.version === 3 ? 2 : 1, generation, batch };
  if (signal?.aborted || !live() || automaticRequestIds.size >= maxPendingAutomaticRequests || automaticRequestIds.has(batch.requestId)
    || !isAutomaticObservation(request)) throw new Error('Automatic observation unavailable');
  const pending = { live };
  automaticRequestIds.set(batch.requestId, pending);
  const retire = () => { if (automaticRequestIds.get(batch.requestId) === pending) automaticRequestIds.delete(batch.requestId); };
  signal?.addEventListener('abort', retire, { once: true });
  try {
    let reply: unknown;
    try { reply = await chrome.runtime.sendMessage(request); }
    catch { throw new AutomaticObservationFailure(true); }
    if (signal?.aborted || !live()) throw new Error('Automatic observation superseded');
    if (typeof reply === 'object' && reply !== null && Object.keys(reply).length === 2
      && 'ok' in reply && reply.ok === false && 'error' in reply
      && (reply.error === 'retryable-failure' || reply.error === 'request-failed')) {
      throw new AutomaticObservationFailure(reply.error === 'retryable-failure');
    }
    if (batch.version === 3) {
      if (!isLiveReceipt(reply, batch)) throw new Error('Automatic observation refused');
      return reply;
    }
    if (typeof reply !== 'object' || reply === null || Object.keys(reply).length !== 2
      || !('ok' in reply) || reply.ok !== true || !('findingCount' in reply)
      || reply.findingCount !== batch.findings.length) throw new Error('Automatic observation refused');
    return { ok: true, findingCount: batch.findings.length };
  } finally { retire(); signal?.removeEventListener('abort', retire); }
}

async function getDismissed(): Promise<boolean> {
  const response: unknown = await chrome.runtime.sendMessage({ type: CLEARCHOICE_DISMISSED_GET });
  if (typeof response !== 'object' || response === null || Object.keys(response).length !== 2
    || !('ok' in response) || response.ok !== true || !('dismissed' in response)
    || typeof response.dismissed !== 'boolean') throw new Error('Dismissed read refused');
  return response.dismissed;
}
async function setDismissed(dismissed: boolean): Promise<void> {
  const response: unknown = await chrome.runtime.sendMessage({ type: CLEARCHOICE_DISMISSED_SET, dismissed });
  if (typeof response !== 'object' || response === null || Object.keys(response).length !== 1
    || !('ok' in response) || response.ok !== true) throw new Error('Dismissed write refused');
}

type ClearChoiceWindow = Window & { [contentSentinel]?: true };

function inDomOrder(left: Finding, right: Finding): number {
  const leftElement = document.querySelector(left.selector);
  const rightElement = document.querySelector(right.selector);
  if (!leftElement || !rightElement || leftElement === rightElement) return left.id.localeCompare(right.id);
  return leftElement.compareDocumentPosition(rightElement) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
}

function analyzePage(): AnalysisResult & { withheld: ReadonlySet<Element> } {
  const { findings, withheld } = detectCheckoutScan(document.documentElement);
  return { findings: removeWithheldSources(findings, withheld).sort(inDomOrder), withheld };
}

function removeWithheldSources<T extends ViewFinding>(findings: readonly T[], withheld: ReadonlySet<Element>): T[] {
  return findings.filter(finding => !findingSourceElements(finding)?.some(element => withheld.has(element)));
}

async function analyzeLivePage(signal?: AbortSignal): Promise<ViewResult> {
  const { findings: legacy, withheld } = analyzePage();
  const additional = await observeCheckout(document.documentElement, signal);
  return { findings: [...legacy, ...removeWithheldSources(additional, withheld)].sort((left, right) => {
    const a = findingSourceElements(left)?.[0], b = findingSourceElements(right)?.[0];
    if (!a || !b || a === b) return left.id.localeCompare(right.id);
    return a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
  }) };
}

async function automaticGeneration(): Promise<number | undefined> {
  const response: unknown = await chrome.runtime.sendMessage({ type: CLEARCHOICE_AUTO_STATUS });
  if (typeof response !== 'object' || response === null || Object.keys(response).length !== 2
    || !('ok' in response) || response.ok !== true || !('generation' in response)
    || !Number.isSafeInteger(response.generation) || (response.generation as number) <= 0) return undefined;
  return response.generation as number;
}

/** The worker grants this document a generation before any DOM observer is installed. */
function startAutomaticObserver(): { stop: () => void; restore: () => void; currentGeneration: () => number | undefined; ready: Promise<boolean> } {
  if (fileMode) return { stop: () => undefined, restore: () => undefined, currentGeneration: () => undefined, ready: Promise.resolve(false) };
  let active = true;
  const lifetime = new AbortController();
  let observer: MutationObserver | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  let running = false;
  let revision = 0;
  let firstChange = 0;
  let lastSignature: string | undefined;
  let autoPanel: HTMLElement | undefined;
  const removeAutomaticPanel = () => {
    if (autoPanel?.isConnected) removePanel();
    autoPanel = undefined;
  };
  let retries = 0;
  const initialOrigin = location.origin;
  let generation: number | undefined;
  const valid = () => active && location.origin === initialOrigin;
  const stop = () => {
    if (!active) return;
    active = false;
    lifetime.abort();
    observer?.disconnect();
    if (timer) clearTimeout(timer);
    window.removeEventListener('popstate', queue);
    window.removeEventListener('hashchange', queue);
    window.removeEventListener('pagehide', stop);
    removeAutomaticPanel();
  };
  const queue = () => {
    if (!valid()) { stop(); return; }
    dirty = true;
    revision++;
    documentRevision++;
    if (!firstChange) firstChange = Date.now();
    if (running) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = undefined; void scan(); }, Math.min(80, Math.max(0, 500 - (Date.now() - firstChange))));
  };
  const scan = async () => {
    if (!valid() || running || !dirty) return;
    running = true;
    dirty = false;
    firstChange = 0;
    const scanRevision = revision;
    const scanLive = () => {
      if (observer?.takeRecords().some(record => !isOwnedPanelMutation(record))) queue();
      return valid() && revision === scanRevision;
    };
    const reportStatus = async (status: AutomaticDocumentStatus['status']) => {
      // This live document is no longer displayable, regardless of whether
      // Analyze replaced the automatic panel and detached its saved reference.
      removePanel();
      autoPanel = undefined;
      if (lastSignature === status) return;
      // The worker may clear its count before this receipt arrives. A newer DOM
      // revision must republish even identical findings, not dedupe against them.
      lastSignature = undefined;
      await submitAutomaticStatus(generation!, status, lifetime.signal, scanLive);
      if (valid() && revision === scanRevision) { lastSignature = status; retries = 0; }
    };
    try {
      const currentGeneration = await automaticGeneration();
      if (!valid() || currentGeneration !== generation) { stop(); return; }
      if (classifyCheckoutContext(document.documentElement) === 'unsupported') {
        await reportStatus('unsupported-context');
        return;
      }
      const findings = (await analyzeLivePage(lifetime.signal)).findings;
      if (!findings.length) { await reportStatus('supported-zero'); return; }
      const { batch, eligibleFindings } = await buildLiveFindingBatchWithSources(findings, createScanRequestId());
      if (!valid() || revision !== scanRevision) return;
      if (!batch.findings.length) { await reportStatus('supported-zero'); return; }
      const signature = JSON.stringify(batch.findings.map(({ kind, reason, screenedExcerpt }) =>
        [kind, reason, screenedExcerpt]));
      if (signature === lastSignature) return;
      const receipt = await submitAutomaticObservation(generation!, batch, lifetime.signal, scanLive);
      if (!valid() || revision !== scanRevision) return;
      if (await automaticGeneration() !== generation) { stop(); return; }
      if (!valid() || revision !== scanRevision || classifyCheckoutContext(document.documentElement) === 'unsupported') {
        removeAutomaticPanel(); return;
      }
      lastSignature = signature;
      retries = 0;
      const dismissed = await getDismissed();
      if (await automaticGeneration() !== generation) { stop(); return; }
      if (!dismissed && !localPageOnlyDismissed && valid() && revision === scanRevision
        && classifyCheckoutContext(document.documentElement) === 'supported') {
        const groups = groupLiveCheckoutFindings(document.documentElement, eligibleFindings, batch);
        const actions = createSourceActions(eligibleFindings, () => valid() && revision === scanRevision);
        autoPanel = renderPanel({ findings: eligibleFindings.map((finding, index) => ({
          ...finding, evidence: batch.findings[index].screenedExcerpt,
        })) }, () => {
          if (receipt.savedCount === 0) localPageOnlyDismissed = true;
          else void setDismissed(true).catch(() => undefined);
        }, receipt.pageOnlyIndices, actions.show, actions.stop, groups);
      }
    } catch (error) {
      if (!valid() || revision !== scanRevision) return;
      removeAutomaticPanel();
      lastSignature = undefined;
      if (error instanceof Error && error.message === 'Finding batch exceeds 100 eligible items') {
        try {
          if (!valid() || revision !== scanRevision) return;
          await reportStatus('unavailable-overflow');
          if (valid() && revision === scanRevision && !(await getDismissed())
            && await automaticGeneration() === generation && valid() && revision === scanRevision) {
            autoPanel = renderAutomaticDiagnostic(() => { void setDismissed(true).catch(() => undefined); });
          }
        } catch (statusError) {
          if (statusError instanceof AutomaticObservationFailure && statusError.retryable && retries++ < 1 && valid()) {
            queue();
          } else {
            stop();
          }
        }
      } else if (error instanceof AutomaticObservationFailure && error.retryable && retries++ < 1 && valid()) {
        queue();
      } else {
        // Deterministic denial and malformed receipts do not trigger automatic retries.
        stop();
      }
    } finally {
      running = false;
      if (dirty && valid()) queue();
    }
  };
  window.addEventListener('pagehide', stop);
  const ready = automaticGeneration().then((allowed) => {
    if (!valid() || allowed === undefined) { stop(); return false; }
    generation = allowed;
    observer = new MutationObserver((records) => {
      if (records.some((record) => !isOwnedPanelMutation(record))) queue();
    });
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
    window.addEventListener('popstate', queue);
    window.addEventListener('hashchange', queue);
    queue();
    return true;
  }).catch(() => { stop(); return false; });
  return { stop, restore: () => { lastSignature = undefined; }, currentGeneration: () => active ? generation : undefined, ready };
}

// This observer only invalidates an explicit manual operation; it never schedules scans.
let manualScopes = 0;
function startManualScope(onStop: () => void): { live: () => boolean; stop: () => void; signal: AbortSignal } {
  if (manualScopes >= 2) throw new Error('Manual analysis busy');
  manualScopes++;
  const controller = new AbortController();
  let active = true; let dirty = false;
  const initialUrl = location.href; const expires = Date.now() + 30_000;
  const invalidate = () => { if (active) { dirty = true; controller.abort(); } };
  const inspect = (records: MutationRecord[]) => { if (active && records.some(record => !isOwnedPanelMutation(record))) { dirty = true; controller.abort(); } };
  const observer = new MutationObserver(inspect);
  observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  for (const event of ['pagehide', 'popstate', 'hashchange']) window.addEventListener(event, invalidate);
  const stop = () => { if (!active) return; active = false; controller.abort(); clearTimeout(timer); observer.disconnect(); manualScopes--; onStop(); for (const event of ['pagehide', 'popstate', 'hashchange']) window.removeEventListener(event, invalidate); };
  const timer = setTimeout(stop, 30_000);
  return {
    signal: controller.signal,
    live: () => { inspect(observer.takeRecords()); return active && !dirty && location.href === initialUrl && Date.now() < expires; },
    stop,
  };
}

const pageWindow = window as ClearChoiceWindow;
if (!pageWindow[contentSentinel]) {
  pageWindow[contentSentinel] = true;
  if (fileMode) for (const event of ['pagehide', 'pageshow', 'popstate', 'hashchange']) window.addEventListener(event, invalidateFile);
  let automatic = startAutomaticObserver();
  const restartAutomatic = () => {
    if (automatic.currentGeneration() !== undefined) return;
    automatic.stop();
    automatic = startAutomaticObserver();
  };
  // BFCache retains the sentinel and listener; reauthorize before reinstalling one observer.
  const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) restartAutomatic(); };
  const onPageHide = (event: PageTransitionEvent) => {
    documentRevision++;
    if (!event.persisted) {
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('pagehide', onPageHide);
    }
  };
  window.addEventListener('pageshow', onPageShow);
  window.addEventListener('pagehide', onPageHide);
  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (!isContentRequest(message)) return;
    const request = message;

    void (async () => {
      if (request.type === CLEARCHOICE_FILE_EXTRACT) {
        if (!fileMode || sender.id !== chrome.runtime.id || sender.tab !== undefined || window.top !== window) throw new Error('File extraction refused');
        if (fileAdmissions.size >= 8 || fileAdmissions.has(request.requestId)) throw new Error('Stale or duplicate admission');
        // The worker must still own this exact popup-approved request. Snapshot the
        // document revision so intervening clear, dismissal or newer work wins.
        const revision = documentRevision;
        const slot = Symbol();
        fileAdmissions.set(request.requestId, slot);
        let admission: unknown;
        try { admission = await chrome.runtime.sendMessage({ type: CLEARCHOICE_FILE_ADMIT, version: 1, requestId: request.requestId }); }
        catch (error) { if (fileAdmissions.get(request.requestId) === slot) fileAdmissions.delete(request.requestId); throw error; }
        const current = fileAdmissions.get(request.requestId) === slot;
        if (current) fileAdmissions.delete(request.requestId);
        if (!current || revision !== documentRevision || typeof admission !== 'object' || admission === null
          || Object.keys(admission).length !== 2 || !('ok' in admission) || admission.ok !== true
          || !('requestId' in admission) || admission.requestId !== request.requestId) throw new Error('File admission refused');
        invalidateFile();
        const scan = { requestId: request.requestId, revision: documentRevision, expires: Date.now() + 30_000 };
        fileScan = scan;
        const scope = startManualScope(() => undefined);
        try {
          if (document.designMode?.toLowerCase() === 'on') throw new Error('File document is editable');
          const status = classifyCheckoutContext(document.documentElement);
          const result = status === 'supported' ? (request.version === 2 ? await analyzeLivePage(scope.signal) : analyzePage()) : { findings: [] };
          if (!scope.live() || document.designMode?.toLowerCase() === 'on') throw new Error('File source changed');
          const findings = result.findings.filter(finding => isFileEvidenceSafe(finding.evidence)
            && (request.version === 1 || findingSources(finding)?.every(source => source !== null && isFileEvidenceSafe(source))));
          const built = request.version === 2 ? await buildLiveFindingBatchWithSources(findings, request.requestId)
            : await buildFindingBatchWithSources(findings as Finding[], request.requestId);
          if (!scope.live() || fileScan !== scan || !fileScanLive(request.requestId)
              || document.designMode?.toLowerCase() === 'on') throw new Error('File scan superseded');
          fileScan.findings = built.batch.findings.map(({ kind, reason, screenedExcerpt }) => ({ kind, reason, screenedExcerpt }));
          fileScan.sources = built.eligibleFindings;
          fileScan.batch = built.batch.version === 3 ? built.batch : undefined;
          fileScan.status = status === 'supported' ? 'supported' : 'unsupported-context';
          sendResponse({ type: CLEARCHOICE_FILE_EXTRACT, version: request.version, requestId: request.requestId, status: status === 'supported' ? 'supported' : 'unsupported-context', batch: built.batch });
        } finally { scope.stop(); }
        return;
      }
      if (request.type === CLEARCHOICE_FILE_CLEAR_ALL) {
        if (!fileMode || sender.id !== chrome.runtime.id || sender.tab !== undefined || window.top !== window) throw new Error('File display refused');
        const captured = fileScan?.requestId ?? fileDisplayId;
        const revision = documentRevision;
        // Fence receipts without changing the captured display's revision.
        fileAdmissions.clear();
        if (!captured) documentRevision++;
        if (captured) {
          const response = await validateFileForCleanup(captured);
          const keep = typeof response === 'object' && response !== null && Object.keys(response).length === 2
            && 'ok' in response && response.ok === true && 'requestId' in response && response.requestId === captured;
          if (!keep && documentRevision === revision && (fileScan?.requestId ?? fileDisplayId) === captured) invalidateFile();
        }
        sendResponse({ ok: true }); return;
      }
      if (request.type === CLEARCHOICE_FILE_PUBLISH || request.type === CLEARCHOICE_FILE_CLEAR) {
        if (!fileMode || sender.id !== chrome.runtime.id || sender.tab !== undefined || window.top !== window) throw new Error('File display refused');
        if (request.type === CLEARCHOICE_FILE_CLEAR) {
          if (fileScan?.requestId === request.requestId || fileDisplayId === request.requestId) invalidateFile();
          else fileAdmissions.delete(request.requestId);
          sendResponse({ ok: true, requestId: request.requestId }); return;
        }
        if (!fileScanLive(request.requestId) || !fileScan?.findings || !fileScan.status) throw new Error('File display expired');
        if (document.designMode?.toLowerCase() === 'on') throw new Error('File document is editable');
        const sources = fileScan.sources ?? [];
        // Live grouping already rebinds its source identities. Legacy file publication must do so too.
        if (!fileScan.batch && !legacyFileSourcesStillCurrent(sources)) throw new Error('File source changed');
        const groups = fileScan.batch ? groupLiveCheckoutFindings(document.documentElement, sources, fileScan.batch) : undefined;
        const actions = createSourceActions(sources, () => fileDisplayId === request.requestId);
        renderFileCard(fileScan.findings, fileScan.status, invalidateFile, index => actions.show(sources[index]?.id), actions.stop, groups);
        fileDisplayId = request.requestId; fileScan = undefined;
        sendResponse({ ok: true, requestId: request.requestId }); return;
      }
      if (request.type === CLEARCHOICE_FINDINGS_CHALLENGE) {
        if (sender.id === chrome.runtime.id && (fileScanLive(request.requestId) || manualLiveRequests.get(request.requestId)?.() || automaticRequestIds.get(request.requestId)?.live() || automaticStatusIds.get(request.requestId)?.live())) {
          sendResponse({ type: CLEARCHOICE_FINDINGS_CHALLENGE_RESPONSE, version: 1,
            requestId: request.requestId, nonce: request.nonce });
        } else sendResponse({ ok: false, error: 'request-failed' });
        return;
      }
      // A file document can never fall through to panel/dismissal/automatic paths.
      if (fileMode) throw new Error('Explicit file approval required');
      if (request.type === CLEARCHOICE_AUTO_START) {
        if (sender.id !== chrome.runtime.id) { sendResponse({ ok: false, error: 'request-failed' }); return; }
        const allowed = await automaticGeneration();
        if (allowed !== request.generation) { sendResponse({ ok: false, error: 'request-failed' }); return; }
        await automatic.ready;
        if (automatic.currentGeneration() !== allowed) {
          automatic.stop();
          automatic = startAutomaticObserver();
          if (!await automatic.ready || automatic.currentGeneration() !== allowed) {
            sendResponse({ ok: false, error: 'request-failed' }); return;
          }
        }
        sendResponse({ ok: true });
        return;
      }
      if (request.type === CLEARCHOICE_DISABLE) {
        documentRevision++;
        automatic.stop();
        clearSourceActions();
        removePanel();
        sendResponse({ ok: true });
        return;
      }
      if (request.type === CLEARCHOICE_RESTORE) {
        removePanel();
        if (localPageOnlyDismissed) { localPageOnlyDismissed = false; automatic.restore(); }
        else await setDismissed(false);
        sendResponse({ ok: true } satisfies RestoreResponse);
        return;
      }

      if (sender.id !== chrome.runtime.id || sender.tab !== undefined || window.top !== window) throw new Error('Manual analysis refused');
      let registeredManual: (() => boolean) | undefined;
      const manualScope = startManualScope(() => { if (request.requestId && manualLiveRequests.get(request.requestId) === registeredManual) manualLiveRequests.delete(request.requestId); });
      try {
      if (classifyCheckoutContext(document.documentElement) === 'unsupported') {
        removePanel();
        sendResponse(request.version === 2 ? { ok: true, version: 2, status: 'unsupported-context', findingCount: 0, savedCount: 0, pageOnlyCount: 0 } : { ok: true, status: 'unsupported-context', findingCount: 0 } satisfies AnalyzeResponse);
        return;
      }

      const manualRevision = documentRevision;
      const stillCurrent = () => manualScope.live() && manualRevision === documentRevision
        && classifyCheckoutContext(document.documentElement) === 'supported';
      const result = request.version === 2 ? await analyzeLivePage(manualScope.signal) : analyzePage();
      if (!stillCurrent()) throw new Error('Analysis superseded');
      let acceptedSources: ViewFinding[] | undefined;
      let acceptedBatch: LiveBatch | undefined;
      let displayResult = result;
      let findingCount = result.findings.length;
      let savedCount = 0;
      let pageOnlyIndices: number[] = [];
      if (request.version === 2) {
        const { batch, eligibleFindings } = await buildLiveFindingBatchWithSources(result.findings, request.requestId);
        if (!stillCurrent()) throw new Error('Analysis superseded');
        registeredManual = stillCurrent;
        manualLiveRequests.set(request.requestId, stillCurrent);
        let receipt: unknown;
        try { receipt = await chrome.runtime.sendMessage({ type: CLEARCHOICE_SUBMIT, version: 2, nonce: request.nonce, batch }); }
        finally { if (manualLiveRequests.get(request.requestId) === stillCurrent) manualLiveRequests.delete(request.requestId); }
        if (!isLiveReceipt(receipt, batch)) throw new Error('Batch receipt refused');
        findingCount = receipt.findingCount;
        savedCount = receipt.savedCount;
        pageOnlyIndices = receipt.pageOnlyIndices;
        acceptedSources = eligibleFindings;
        acceptedBatch = batch;
        displayResult = { findings: eligibleFindings.map((finding, index) => ({ ...finding, evidence: batch.findings[index].screenedExcerpt })) };
      } else {
        const { batch, eligibleFindings } = await buildFindingBatchWithSources(result.findings as Finding[], request.requestId);
        if (!stillCurrent()) throw new Error('Analysis superseded');
        acceptedSources = eligibleFindings;
        displayResult = { findings: eligibleFindings };
        findingCount = batch.findings.length;
        const receipt: unknown = await chrome.runtime.sendMessage({ type: CLEARCHOICE_SUBMIT, nonce: request.nonce, batch });
        if (typeof receipt !== 'object' || receipt === null || Object.keys(receipt).length !== 2
          || !('ok' in receipt) || receipt.ok !== true || !('findingCount' in receipt)
          || receipt.findingCount !== batch.findings.length) throw new Error('Batch receipt refused');
      }
      if (!stillCurrent()) throw new Error('Analysis superseded');
      const dismissed = await getDismissed();
      if (!stillCurrent()) throw new Error('Analysis superseded');
      if (!displayResult.findings.length) removePanel();
      if (!dismissed && !localPageOnlyDismissed && displayResult.findings.length > 0) {
        const groups = acceptedSources && acceptedBatch ? groupLiveCheckoutFindings(document.documentElement, acceptedSources, acceptedBatch) : undefined;
        const actions = acceptedSources ? createSourceActions(acceptedSources, () => manualRevision === documentRevision) : undefined;
        renderPanel(displayResult, () => {
          if (request.version === 2 && savedCount === 0 && pageOnlyIndices.length > 0) localPageOnlyDismissed = true;
          else void setDismissed(true).catch(() => undefined);
        }, pageOnlyIndices, actions?.show, actions?.stop, groups);
      }
      sendResponse(request.version === 2 ? { ok: true, version: 2, status: 'supported', findingCount, savedCount, pageOnlyCount: pageOnlyIndices.length } : { ok: true, status: 'supported', findingCount } satisfies AnalyzeResponse);
      } finally { manualScope.stop(); }
    })().catch(() => {
      sendResponse({ ok: false, error: 'request-failed' } satisfies AnalyzeResponse | RestoreResponse);
    });

    return true;
  });
}
