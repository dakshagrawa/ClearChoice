import { BETA_BUILD_ID, BETA_TELEMETRY_ENABLED } from '../shared/beta-telemetry-config';
import {
  BETA_TELEMETRY_STORAGE_KEY,
  acceptBetaTelemetryConsent,
  hasAcceptedCurrentBetaTelemetry,
  loadBetaTelemetryConsent,
  type BetaTelemetryConsent,
} from '../shared/beta-telemetry';
import {
  isBetaConsentAcceptRequest,
  isBetaConsentGetRequest,
  isTelemetryFeedbackOpenedRequest,
} from '../shared/messages';
import { sendBetaTelemetry } from './telemetry';
import { hasSensitiveEvidence } from '../core/sensitive';
import { buildStructuredSummary, isStructuredSummary } from '../core/structured-summary';
import { isFilePortRequestV2, isFileExtractionV2 } from '../shared/messages';
import { isLiveBatch, partitionLiveBatch } from '../shared/live-findings';
import { isLiveAnalyzeResponse } from '../shared/messages';
import { CLEARCHOICE_ANALYZE, CLEARCHOICE_DISMISSED_GET, CLEARCHOICE_DISMISSED_SET, CLEARCHOICE_RESTORE, CLEARCHOICE_SUBMIT, CLEARCHOICE_SITE_STATUS, CLEARCHOICE_SITE_ENABLE, CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION, CLEARCHOICE_SITE_REVOKE, CLEARCHOICE_FINDINGS_CHALLENGE, CLEARCHOICE_AUTO_STATUS, CLEARCHOICE_AUTO_DOCUMENT_STATUS, isAutomaticDocumentStatus, CLEARCHOICE_AUTO_SUBMIT, CLEARCHOICE_AUTO_START, CLEARCHOICE_REVIEW_LIST, CLEARCHOICE_REVIEW_MARK, CLEARCHOICE_REVIEW_DELETE, CLEARCHOICE_REVIEW_RETENTION, isAnalyzeResponse, isAutomaticObservation, isFindingsChallengeResponse, isRestoreResponse, isWorkerRequest } from '../shared/messages';
import { consentDecision } from '../shared/consent-policy';
import { CLEARCHOICE_DISABLE, CLEARCHOICE_POLICY_GET, CLEARCHOICE_POLICY_SET, isPolicyRequest, CLEARCHOICE_BROWSER_ACCESS_STATUS, CLEARCHOICE_BROWSER_ACCESS_REQUEST } from '../shared/messages';
import { resolveCancellationGuide } from '../shared/guide-catalog';
import { CLEARCHOICE_SUBSCRIPTION_HELP, CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING, CLEARCHOICE_SUBSCRIPTION_LIST, CLEARCHOICE_SUBSCRIPTION_CREATE, CLEARCHOICE_SUBSCRIPTION_UPDATE, CLEARCHOICE_SUBSCRIPTION_DELETE } from '../shared/messages';
import { canonicalOrigin } from '../shared/models';
import { getDismissed, setDismissed, loadGrantState } from '../shared/storage';
import { isCurrentActiveTab, isEnableTargetTabActive, queryActiveBrowserTab } from '../shared/tab-analysis';
import { createWorkerStore, NonRetryableFindingError, ScanAuthorizationError } from './store';
import { createGrantManager } from './grants';
import { createTabBadges } from './badge';

import { FILE_SESSION_PORT, POPUP_SESSION_PORT, FILE_CARD_ALIVE_PORT, CLEARCHOICE_FILE_EXTRACT, CLEARCHOICE_FILE_PUBLISH, CLEARCHOICE_FILE_CLEAR, CLEARCHOICE_FILE_CLEAR_ALL, isFilePortRequest, isFileExtraction, isFileInvalidation, isFileAdmission, isFileValidation } from '../shared/messages';
import type { FilePortResponse, FilePortResponseV2 } from '../shared/messages';

// Module-private, popup-owned authority. No URL, origin, filename, storage or receipt.
type FileOwner = { version: 1 | 2; port: chrome.runtime.Port; connected: boolean; intentId: string; used: boolean;
  tabId?: number; windowId?: number; documentId?: string; generation?: number; requestId?: string; admissionUsed?: boolean;
  expires: number; timer: ReturnType<typeof setTimeout> };
const fileOwners = new Set<FileOwner>();
const fileDisplays = new Map<number, { documentId: string; requestId: string; generation: number }>();
function clearFileDisplay(tabId: number, documentId: string, requestId: string): void {
  void chrome.tabs.sendMessage(tabId, { type: CLEARCHOICE_FILE_CLEAR, version: 1, requestId }, { documentId }).catch(() => undefined);
}
function filePost(owner: FileOwner, response: FilePortResponse | FilePortResponseV2): void {
  if (owner.connected) { try { owner.port.postMessage(response); } catch { retireFile(owner); } }
}
function retireFile(owner: FileOwner, status: 'approval-required' | 'file-access-required' | 'unavailable' = 'approval-required'): void {
  if (!fileOwners.delete(owner)) return;
  clearTimeout(owner.timer);
  if (owner.tabId !== undefined && owner.documentId && owner.requestId) clearFileDisplay(owner.tabId, owner.documentId, owner.requestId);
  filePost(owner, { type: 'FILE_CLEAR', version: owner.version, status });
}
function clearFiles(tabId?: number): void {
  for (const owner of fileOwners) if (tabId === undefined || owner.tabId === undefined || owner.tabId === tabId) retireFile(owner);
  for (const [id, display] of fileDisplays) if (tabId === undefined || id === tabId) { fileDisplays.delete(id); clearFileDisplay(id, display.documentId, display.requestId); }
}
// Broadcast is merely a cleanup trigger, never an ordering authority. No storage writes.
function clearAllFileDocuments(): void {
  void chrome.tabs.query({}).then(tabs => Promise.allSettled(tabs.filter(tab => tab.id !== undefined).map(tab =>
    chrome.tabs.sendMessage(tab.id!, { type: CLEARCHOICE_FILE_CLEAR_ALL, version: 1, epoch: 1 }, { frameId: 0 })))).catch(() => undefined);
}
function fileLive(owner: FileOwner): boolean {
  return owner.connected && fileOwners.has(owner) && Date.now() < owner.expires && !grants.scanningOff();
}
let betaConsentKnown = !BETA_TELEMETRY_ENABLED;
async function hasAcceptedBetaTelemetry(): Promise<boolean> {
  if (!BETA_TELEMETRY_ENABLED) return true;
  try {
    return hasAcceptedCurrentBetaTelemetry(await loadBetaTelemetryConsent());
  } catch {
    return false;
  }
}
const isFile = (url: unknown): boolean => typeof url === 'string' && /^file:\/\//i.test(url);
async function fileCheckpoint(owner: FileOwner): Promise<boolean> {
  if (!fileLive(owner) || !(await hasAcceptedBetaTelemetry())) return false;
  const policy = await grants.policy();
  if (!fileLive(owner) || policy.global === 'off' || policy.generation !== owner.generation) return false;
  const tab = await queryActiveBrowserTab().then(entry => entry ? { id: entry.id, windowId: entry.windowId } : undefined);
  if (!fileLive(owner) || !tab || tab.id !== owner.tabId || tab.windowId !== owner.windowId) return false;
  const current = await chrome.tabs.get(owner.tabId!).then(({ id, windowId, url }) => ({ id, windowId, file: isFile(url) }));
  if (!fileLive(owner) || current.id !== owner.tabId || current.windowId !== owner.windowId || !current.file) return false;
  const allowed = await chrome.extension.isAllowedFileSchemeAccess();
  if (!fileLive(owner) || !allowed) return false;
  const latest = await grants.policy();
  return fileLive(owner) && latest.global !== 'off' && latest.generation === owner.generation;
}
async function fileProbe(owner: FileOwner): Promise<string | undefined> {
  if (!await fileCheckpoint(owner)) return undefined;
  const results = await chrome.scripting.executeScript({ target: { tabId: owner.tabId! }, func: () => document.contentType === 'text/html' && window.top === window });
  if (!await fileCheckpoint(owner)) return undefined;
  const top = results.filter(entry => entry.frameId === 0 && entry.result === true && typeof entry.documentId === 'string' && entry.documentId.length > 0);
  return top.length === 1 ? top[0].documentId : undefined;
}
async function prepareFile(owner: FileOwner): Promise<void> {
  // Check session availability without reading or changing legacy epoch state.
  await chrome.storage.session.get([]);
  if (!await ensureReady() || !fileLive(owner)) throw new Error('Unavailable');
  if (!(await hasAcceptedBetaTelemetry())) { retireFile(owner, 'unavailable'); return; }
  const policy = await grants.policy();
  if (!fileLive(owner) || policy.global === 'off') throw new Error('Paused');
  owner.generation = policy.generation;
  const tab = await queryActiveBrowserTab().then(entry => entry ? { id: entry.id, windowId: entry.windowId } : undefined);
  if (!fileLive(owner) || tab?.id === undefined || tab.windowId === undefined) throw new Error('No target');
  owner.tabId = tab.id; owner.windowId = tab.windowId;
  for (const other of fileOwners) if (other !== owner && other.tabId === owner.tabId) retireFile(other);
  if (!await chrome.extension.isAllowedFileSchemeAccess()) { retireFile(owner, 'file-access-required'); return; }
  if (!fileLive(owner)) return;
  owner.documentId = await fileProbe(owner);
  if (!owner.documentId || !await fileCheckpoint(owner)) throw new Error('No current document');
  filePost(owner, { type: 'FILE_READY', version: owner.version, intentId: owner.intentId });
}
async function approveFile(owner: FileOwner): Promise<void> {
  if (!(await hasAcceptedBetaTelemetry())) { retireFile(owner, 'unavailable'); return; }
  if (!owner.documentId || !await fileCheckpoint(owner) || await fileProbe(owner) !== owner.documentId
    || !await fileCheckpoint(owner)) throw new Error('Document changed');
  await chrome.scripting.executeScript({ target: { tabId: owner.tabId!, documentIds: [owner.documentId] }, files: ['content.js'] });
  if (!await fileCheckpoint(owner)) throw new Error('Cancelled');
  const epoch = 0;
  if (!fileLive(owner)) throw new Error('Cancelled');
  owner.requestId = token();
  const extracted: unknown = await chrome.tabs.sendMessage(owner.tabId!, {
    type: CLEARCHOICE_FILE_EXTRACT, version: owner.version, requestId: owner.requestId, epoch,
  }, { documentId: owner.documentId });
  if (!await fileCheckpoint(owner) || !((owner.version === 1 && isFileExtraction(extracted)) || (owner.version === 2 && isFileExtractionV2(extracted))) || extracted.requestId !== owner.requestId) throw new Error('Extraction refused');
  // Both exact-document and current-top-frame challenges are required: a retained
  // BFCache document alone cannot attest the current page. No hashes/IDs are needed.
  if (!await liveChallenge(owner.tabId!, owner.documentId, owner.requestId, () => fileCheckpoint(owner)) || !await fileCheckpoint(owner)
    || await fileProbe(owner) !== owner.documentId || !await fileCheckpoint(owner)) throw new Error('Stale result');
  const findings = extracted.batch.findings.map(({ kind, reason, screenedExcerpt }) => ({ kind, reason, screenedExcerpt }));
  if (!fileLive(owner)) throw new Error('Cancelled');
  const reply: unknown = await chrome.tabs.sendMessage(owner.tabId!, { type: CLEARCHOICE_FILE_PUBLISH, version: 1, requestId: owner.requestId }, { documentId: owner.documentId });
  if (!await fileCheckpoint(owner) || typeof reply !== 'object' || reply === null || Object.keys(reply).length !== 2 || !('ok' in reply) || reply.ok !== true || !('requestId' in reply) || reply.requestId !== owner.requestId) throw new Error('Display refused');
  fileDisplays.set(owner.tabId!, { documentId: owner.documentId, requestId: owner.requestId, generation: owner.generation! });
  fileOwners.delete(owner); clearTimeout(owner.timer);
  filePost(owner, { type: 'FILE_RESULT', version: owner.version, intentId: owner.intentId, status: extracted.status, findingCount: findings.length, findings });
  void sendBetaTelemetry('file_scan', { findingCount: Math.min(100, Math.max(0, findings.length)) });
}
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === FILE_CARD_ALIVE_PORT) {
    if (port.sender?.id !== chrome.runtime.id) { port.disconnect(); return; }
    // Silent lifetime channel: no messages processed and no storage writes.
    return;
  }
  if (port.name === POPUP_SESSION_PORT) {
    if (!port.sender || !popupSender(port.sender)) { port.disconnect(); return; }
    // Read-only keepalive: warm readiness on connect and ping without mutating grants or storage.
    void ensureReady();
    port.onMessage?.addListener(() => { void ensureReady(); });
    return;
  }
  if (port.name !== FILE_SESSION_PORT || !port.sender || !popupSender(port.sender)) { port.disconnect(); return; }
  let owner: FileOwner | undefined;
  let connected = true;
  // Install cancellation BEFORE readiness, permissions, tab resolution or probing.
  port.onDisconnect.addListener(() => { connected = false; if (owner) { owner.connected = false; retireFile(owner); } });
  port.onMessage.addListener((message: unknown) => {
    if (!connected) return;
    if (!isFilePortRequest(message) && !isFilePortRequestV2(message)) { if (owner) retireFile(owner, 'unavailable'); return; }
    if (message.type === 'FILE_PREPARE') {
      if (owner) retireFile(owner);
      if (fileOwners.size >= 8) { port.postMessage({ type: 'FILE_CLEAR', version: message.version, status: 'unavailable' }); return; }
      const next: FileOwner = { version: message.version, port, connected, intentId: token(), used: false, expires: Date.now() + 30_000,
        timer: setTimeout(() => retireFile(next), 30_000) };
      owner = next; fileOwners.add(next);
      void prepareFile(next).catch(() => retireFile(next, 'unavailable'));
    } else if (owner && fileOwners.has(owner)) {
      const current = owner;
      if (message.version !== current.version || message.intentId !== current.intentId || message.type === 'FILE_REVOKE' || current.used) { retireFile(current); return; }
      current.used = true; // Consume before any await; never replay approval.
      void approveFile(current).catch(() => retireFile(current, 'unavailable'));
    }
  });
});

const badges = createTabBadges();

const store = createWorkerStore();
const grants = createGrantManager(store);
// In-memory consent only: no startup replay, and at most 32 live attempts.
const enableOperations = new Map<number, { origin: string; epoch: number; expires: number; automatic?: boolean }>();
function cancelEnable(tabId: number): void {
  const operation = enableOperations.get(tabId);
  if (operation) operation.epoch++;
  enableOperations.delete(tabId);
}
function cancelOrigin(origin?: string): void {
  for (const [tabId, operation] of enableOperations) if (!origin || operation.origin === origin) cancelEnable(tabId);
}
// The event can rule out unrelated badges, not prove that a covered origin
// lost its last grant. Treat unrecognized patterns conservatively.
function possiblyRemoved(origin: string, patterns: readonly string[]): boolean {
  if (patterns.length === 0) return false;
  if (!canonicalOrigin(origin)) return true;
  const site = new URL(origin);
  return patterns.some(pattern => {
    if (pattern === '<all_urls>') return true;
    const parts = /^(https?|\*):\/\/(\*|(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.?)(?::\d+)?\/\*$/i.exec(pattern);
    if (!parts) return true;
    const scheme = parts[1].toLowerCase();
    if (scheme !== '*' && `${scheme}:` !== site.protocol) return false;
    const host = parts[2].toLowerCase().replace(/\.$/, '');
    const hostname = site.hostname.replace(/\.$/, '');
    if (host === '*') return true;
    if (!host.startsWith('*.')) return hostname === host;
    const suffix = host.slice(2);
    return hostname === suffix || hostname.endsWith(`.${suffix}`);
  });
}
async function retireStoredBadges(matchesOrigin: (origin: string) => boolean): Promise<void> {
  for (const [key, value] of Object.entries(await chrome.storage.session.get(null))) {
    const match = /^clearchoice\.badge\.(0|[1-9]\d{0,15})$/.exec(key);
    if (!match || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    const record = value as Record<string, unknown>;
    if (Object.keys(record).length !== 3 || !['documentId', 'generation', 'origin'].every(field => Object.hasOwn(record, field))
      || typeof record.documentId !== 'string' || !record.documentId
      || typeof record.generation !== 'number' || !Number.isSafeInteger(record.generation) || record.generation < 0
      || typeof record.origin !== 'string' || !canonicalOrigin(record.origin) || !matchesOrigin(record.origin)) continue;
    const tabId = Number(match[1]);
    if (Number.isSafeInteger(tabId)) void badges.clearRecovered(tabId).catch(() => undefined);
  }
}
chrome.permissions.onRemoved.addListener((removed) => {
  clearFiles();
  clearAllFileDocuments();
  // Invalidate before any asynchronous permission inspection or queue work.
  cancelOrigin();
  const patterns = removed.origins ?? [];
  const origins = badges.origins();
  const retiring = new Set(origins.filter(origin => possiblyRemoved(origin, patterns)));
  for (const origin of retiring) void badges.clearOrigin(origin).catch(() => undefined);
  // Badge recovery must never delay checking or persisting a real revocation.
  if (patterns.length > 0) void retireStoredBadges(origin => possiblyRemoved(origin, patterns)).catch(() => undefined);
  void (async () => {
    await Promise.allSettled(origins.map(async (origin) => {
      if (!retiring.has(origin) && canonicalOrigin(origin) && !await chrome.permissions.contains({ origins: [`${origin}/*`] }))
        await badges.clearOrigin(origin);
    }));
    await grants.onRemoved(patterns);
  })().catch(() => {
    // No authorization is granted from this event; the next startup retries reconciliation.
  });
});
// Fail closed: retry failed setup on the next request, but share each in-flight attempt.
let readinessKnown = false;
async function initialize(): Promise<boolean> {
  try {
    const access = await Promise.allSettled([
      chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
      chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
    ]);
    if (access.some((entry) => entry.status === 'rejected')) return false;
    await store.readHistory();
    await grants.reconcile();
    betaConsentKnown = await hasAcceptedBetaTelemetry();
    readinessKnown = true;
    return true;
  } catch { return false; }
}
let ready: Promise<boolean> | undefined;
function ensureReady(): Promise<boolean> {
  if (!ready) ready = initialize().then((ok) => { if (!ok) ready = undefined; return ok; });
  return ready;
}
chrome.runtime.onInstalled?.addListener(() => {
  if (!BETA_TELEMETRY_ENABLED) return;
  void (async () => {
    if (await hasAcceptedBetaTelemetry()) return;
    const url = chrome.runtime.getURL?.('onboarding/index.html');
    if (url) await chrome.tabs.create?.({ url });
  })().catch(() => undefined);
});
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area !== 'local' || !Object.hasOwn(changes, BETA_TELEMETRY_STORAGE_KEY)) return;
  const raw = changes[BETA_TELEMETRY_STORAGE_KEY]?.newValue;
  betaConsentKnown = !BETA_TELEMETRY_ENABLED || hasAcceptedCurrentBetaTelemetry((raw ?? null) as BetaTelemetryConsent | null);
});
void ensureReady();
const pending = new Map<string, { tabId: number; documentId: string; nonce: string; requestId: string; origin: string; policyGeneration: number; count?: number; savedCount?: number; pageOnlyCount?: number; version?: 2 }>();
const revoking = new Set<string>();
const pendingRevokes = new Map<string, { decision: Promise<void>; cancel: () => void }>();
const navigationEpochs = new Map<number, number>();
let admissionEpoch = 0;
function retireTab(tabId: number, preserveEnable = false): void {
  admissionEpoch++;
  clearFiles(tabId);
  navigationEpochs.set(tabId, (navigationEpochs.get(tabId) ?? 0) + 1);
  if (!preserveEnable) cancelEnable(tabId);
  for (const [id, scan] of pending) if (scan.tabId === tabId) pending.delete(id);
  void badges.clearTab(tabId).catch(() => undefined);
}
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === 'loading') {
    retireTab(tabId);
  } else if (change.url !== undefined) {
    const operation = enableOperations.get(tabId);
    const sameOriginReveal = !!operation && !operation.automatic && senderOrigin(change.url) === operation.origin;
    retireTab(tabId, sameOriginReveal);
  }
  if (change.status === 'complete') void enrollNavigation(tabId).catch(() => undefined);
});
chrome.tabs.onRemoved.addListener((tabId) => retireTab(tabId));
chrome.tabs.onActivated.addListener(({ tabId }) => {
  admissionEpoch++;
  for (const owner of fileOwners) if (owner.tabId !== tabId) retireFile(owner);
  for (const [pendingTab, operation] of enableOperations) if (pendingTab !== tabId && !operation.automatic) cancelEnable(pendingTab);
  void enrollNavigation(tabId).catch(() => undefined);
});
chrome.tabs.onReplaced?.addListener((_added, removed) => { retireTab(removed); });
const authorizationKey = (tabId: number): string => `clearchoice.document.${tabId}`;
async function authorizedDocument(tabId: number, documentId: string, origin: string): Promise<boolean> {
  const key = authorizationKey(tabId);
  const stored = (await chrome.storage.session.get(key))[key];
  return typeof stored === 'object' && stored !== null && !Array.isArray(stored)
    && Object.keys(stored).length === 3 && Object.keys(stored).every((field) => ['tabId', 'documentId', 'origin'].includes(field))
    && (stored as Record<string, unknown>).tabId === tabId
    && (stored as Record<string, unknown>).documentId === documentId
    && (stored as Record<string, unknown>).origin === origin;
}
function token(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
function senderOrigin(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  try {
    const origin = new URL(url).origin;
    return canonicalOrigin(origin) ? origin : undefined;
  } catch { return undefined; }
}
function contentSender(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && sender.tab?.id !== undefined && sender.frameId === 0
    && typeof sender.documentId === 'string' && sender.documentId.length > 0;
}
function popupSender(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && sender.tab === undefined
    && sender.url === `chrome-extension://${chrome.runtime.id}/popup/index.html`;
}
function onboardingSender(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id
    && (sender.tab === undefined ? sender.frameId === undefined || sender.frameId === 0 : sender.frameId === 0)
    && (sender.origin === undefined || sender.origin === `chrome-extension://${chrome.runtime.id}`)
    && sender.url === `chrome-extension://${chrome.runtime.id}/onboarding/index.html`;
}
async function liveChallenge(tabId: number, documentId: string, requestId: string, checkpoint?: () => Promise<boolean>): Promise<boolean> {
  try {
    // documentId can address a retained old document. frameId additionally asks
    // the CURRENT top frame to attest the same unpredictable in-flight ID.
    for (const target of [{ documentId }, { frameId: 0 }]) {
      if (checkpoint && !await checkpoint()) return false;
      const nonce = token();
      const response: unknown = await chrome.tabs.sendMessage(tabId, {
        type: CLEARCHOICE_FINDINGS_CHALLENGE, version: 1, requestId, nonce,
      }, target);
      if (checkpoint && !await checkpoint()) return false;
      if (!isFindingsChallengeResponse(response) || response.requestId !== requestId || response.nonce !== nonce) return false;
    }
    return true;
  } catch { return false; }
}
// Keep rollback and bootstrap in one per-origin sequence. Otherwise a newer
// attempt could reuse a generation which an older bootstrap is about to undo.
const enabling = new Map<string, Promise<unknown>>();
function enableSite(origin: string, tabId: number, currentSite: () => Promise<boolean>, automatic = false): Promise<unknown> {
  const previous = enabling.get(origin) ?? Promise.resolve();
  const completion = previous.catch(() => undefined).then(() => enableSiteNow(origin, tabId, currentSite, automatic));
  enabling.set(origin, completion);
  void completion.finally(() => { if (enabling.get(origin) === completion) enabling.delete(origin); }).catch(() => undefined);
  return completion;
}
async function enableSiteNow(origin: string, tabId: number, currentSite: () => Promise<boolean>, automatic = false): Promise<unknown> {
  const { generation, newlyEnabled } = await grants.enable(origin, currentSite, automatic);
  try {
    if (!await currentSite() || !await grants.isEnabled(origin, generation) || !await currentSite()) throw new Error('Bootstrap site changed');
    // An inert top-frame probe supplies the document ID; tabs.Tab has none.
    const probe = await chrome.scripting.executeScript({ target: { tabId }, func: () => undefined });
    const top = probe.find((entry) => entry.frameId === 0 && typeof entry.documentId === 'string' && entry.documentId.length > 0);
    if (!top || !await currentSite() || !await grants.isEnabled(origin, generation) || !await currentSite()) throw new Error('Bootstrap document unavailable');
    await chrome.scripting.executeScript({ target: { tabId, documentIds: [top.documentId!] }, files: ['content.js'] });
    if (!await currentSite() || !await grants.isEnabled(origin, generation) || !await currentSite()) throw new Error('Bootstrap site changed');
    const started: unknown = await chrome.tabs.sendMessage(tabId, { type: CLEARCHOICE_AUTO_START, version: 1, generation }, { documentId: top.documentId! });
    if (typeof started !== 'object' || started === null || Object.keys(started).length !== 1
      || !('ok' in started) || started.ok !== true || !await currentSite()
      || !await grants.isEnabled(origin, generation) || !await currentSite()) throw new Error('Bootstrap start refused');
    if (newlyEnabled) {
      await grants.completeEnable(origin, generation);
      void sendBetaTelemetry('site_enabled');
    }
  } catch {
    if (newlyEnabled) {
      try { await grants.rollbackEnable(origin, generation); }
      catch { return { ok: false, error: 'revocation-unsafe' }; }
      return { ok: false, error: 'request-failed' };
    }
    // A prior opt-in remains in force: report its actual state, not a revoked grant.
    if (!await currentSite() || !await grants.isEnabled(origin, generation) || !await currentSite()) return { ok: false, error: 'request-failed' };
    return { ok: true, enabled: true, permitted: true };
  }
  return { ok: true, enabled: true, permitted: true };
}
/** Chrome-owned event path only. Content status never invokes enrollment. */
async function enrollNavigation(tabId: number): Promise<void> {
  const epoch = navigationEpochs.get(tabId) ?? 0;
  if (!await ensureReady() || enableOperations.has(tabId) || enableOperations.size >= 32) return;
  if (!(await hasAcceptedBetaTelemetry())) return;
  const tab = await chrome.tabs.get(tabId);
  const origin = senderOrigin(tab.url);
  if (tab.id !== tabId || !origin || epoch !== (navigationEpochs.get(tabId) ?? 0)) return;
  const policy = await grants.policy();
  if (policy.global !== 'on' || consentDecision(policy, origin) !== 'allow') return;
  // Missing origins require the explicit future-site opt-in; existing allows resume too.
  const operation = { origin, epoch: 0, expires: Date.now() + 120_000, automatic: true };
  if (enableOperations.has(tabId) || epoch !== (navigationEpochs.get(tabId) ?? 0)) return;
  enableOperations.set(tabId, operation);
  const current = async (): Promise<boolean> => {
    if (enableOperations.get(tabId) !== operation || operation.epoch !== 0 || Date.now() >= operation.expires
      || epoch !== (navigationEpochs.get(tabId) ?? 0) || revoking.has(origin)) return false;
    const actual = await chrome.tabs.get(tabId);
    const latest = await grants.policy();
    return actual.id === tabId && senderOrigin(actual.url) === origin && latest.generation === policy.generation
      && consentDecision(latest, origin) === 'allow' && await chrome.permissions.contains({ origins: [`${origin}/*`] })
      && enableOperations.get(tabId) === operation && operation.epoch === 0
      && epoch === (navigationEpochs.get(tabId) ?? 0) && Date.now() < operation.expires;
  };
  try { if (await current()) await enableSite(origin, tabId, current, true); }
  finally { if (enableOperations.get(tabId) === operation) cancelEnable(tabId); }
}

async function handle(message: unknown, sender: chrome.runtime.MessageSender): Promise<unknown> {
  try {
    if (!(await ensureReady())) return (isAutomaticObservation(message) || isAutomaticDocumentStatus(message)) && contentSender(sender)
      ? { ok: false, error: 'retryable-failure' } : { ok: false, error: 'request-failed' };
    if (!isWorkerRequest(message)) return { ok: false, error: 'request-failed' };
    const request = message as Record<string, unknown>;
    const policyGeneration = (await grants.policy()).generation;
    if (request.type === CLEARCHOICE_AUTO_STATUS) {
      if (!(await hasAcceptedBetaTelemetry())) return { ok: false, error: 'request-failed' };
      // Read-only grant checks cannot wait on history's queue: its challenge may
      // be awaiting this very bootstrap. Tracking uses the independent UI queue.
      return await (async () => {
        if (!contentSender(sender)) return { ok: false, error: 'request-failed' };
        const origin = senderOrigin(sender.origin ?? sender.url);
        if (!origin || revoking.has(origin) || senderOrigin(sender.url) !== origin) return { ok: false, error: 'request-failed' };
        const tabId = sender.tab!.id!;
        const badge = badges.capture(tabId, origin);
        const tab = await chrome.tabs.get(tabId);
        if (tab.id !== tabId || senderOrigin(tab.url) !== origin) return { ok: false, error: 'request-failed' };
        const state = await loadGrantState();
        const grant = state.grants[origin];
        if (!grant?.enabled || !await grants.isEnabled(origin, grant.generation, policyGeneration)) return { ok: false, error: 'request-failed' };
        const current = await chrome.tabs.get(tabId);
        if (current.id !== tabId || senderOrigin(current.url) !== origin
          || !await grants.isEnabled(origin, grant.generation, policyGeneration)) return { ok: false, error: 'request-failed' };
        if (!await badges.trackAutomatic(badge, sender.documentId!) || !await grants.isEnabled(origin, grant.generation, policyGeneration)) return { ok: false, error: 'request-failed' };
        return { ok: true, generation: grant.generation };
      })();
    }
    if (request.type === CLEARCHOICE_AUTO_DOCUMENT_STATUS) {
      if (!isAutomaticDocumentStatus(message) || !contentSender(sender)) return { ok: false, error: 'request-failed' };
      if (!(await hasAcceptedBetaTelemetry())) return { ok: false, error: 'request-failed' };
      const origin = senderOrigin(sender.origin ?? sender.url);
      if (!origin || senderOrigin(sender.url) !== origin) return { ok: false, error: 'request-failed' };
      const tabId = sender.tab!.id!;
      const badge = badges.capture(tabId, origin);
      const checkpoint = async (): Promise<boolean> => {
        if (revoking.has(origin) || !badges.current(badge) || !await grants.isEnabled(origin, message.generation, policyGeneration)) return false;
        const tab = await chrome.tabs.get(tabId);
        return tab.id === tabId && senderOrigin(tab.url) === origin && await grants.isEnabled(origin, message.generation, policyGeneration);
      };
      if (!await checkpoint() || !await liveChallenge(tabId, sender.documentId!, message.requestId) || !await checkpoint())
        return { ok: false, error: 'request-failed' };
      // Challenge outside both queues. A revoked generation is rechecked under
      // the history/grant queue immediately before the short UI side effect.
      // Zero here is only the badge helper's blank sentinel, not a finding receipt.
      // Unavailable/overflow must never write history or claim zero findings.
      const published = await store.enqueue(async () => await checkpoint()
        && await badges.publish(badge, sender.documentId!, message.generation, 0));
      return published ? { ok: true } : { ok: false, error: 'request-failed' };
    }
    if (request.type === CLEARCHOICE_AUTO_SUBMIT) {
      if (!isAutomaticObservation(message) || !contentSender(sender)) return { ok: false, error: 'request-failed' };
      if (!(await hasAcceptedBetaTelemetry())) return { ok: false, error: 'request-failed' };
      const tabId = sender.tab!.id!;
      const documentId = sender.documentId!;
      const origin = senderOrigin(sender.origin ?? sender.url);
      if (!origin || senderOrigin(sender.url) !== origin) return { ok: false, error: 'request-failed' };
      const badge = badges.capture(tabId, origin);
      const checkpoint = async (): Promise<boolean> => {
        if (revoking.has(origin) || !badges.current(badge) || !await grants.isEnabled(origin, message.generation, policyGeneration)) return false;
        const tab = await chrome.tabs.get(tabId);
        return tab.id === tabId && senderOrigin(tab.url) === origin
          && await grants.isEnabled(origin, message.generation, policyGeneration);
      };
      const challenge = () => liveChallenge(tabId, documentId, message.batch.requestId);
      const checked = async (): Promise<'authorized' | 'denied' | 'retryable'> => {
        try { return await checkpoint() ? 'authorized' : 'denied'; }
        catch { return 'retryable'; }
      };
      const before = await checked();
      if (before !== 'authorized') return { ok: false, error: before === 'retryable' ? 'retryable-failure' : 'request-failed' };
      if (!await challenge()) return { ok: false, error: 'request-failed' };
      const after = await checked();
      if (after !== 'authorized') return { ok: false, error: after === 'retryable' ? 'retryable-failure' : 'request-failed' };
      let findingCount: number;
      let liveReceipt: { ok: true; version: 3; requestId: string; findingCount: number; savedCount: number; pageOnlyIndices: number[] } | undefined;
      try {
        const authorize = async () => await checkpoint() && await challenge() && await checkpoint();
        if (message.version === 2) {
          const { retained, pageOnlyIndices } = partitionLiveBatch(message.batch);
          if (retained.length) {
            const result = await store.upsertFindings({ type: 'CLEARCHOICE_FINDINGS_BATCH', version: 2, requestId: message.batch.requestId, findings: retained }, origin, authorize);
            if (result.ids.length !== retained.length) return { ok: false, error: 'request-failed' };
          } else if (!await store.enqueue(authorize)) return { ok: false, error: 'request-failed' };
          findingCount = message.batch.findings.length;
          liveReceipt = { ok: true, version: 3, requestId: message.batch.requestId, findingCount, savedCount: retained.length, pageOnlyIndices };
        } else {
          const result = await store.upsertFindings(message.batch, origin, authorize);
          findingCount = result.ids.length;
        }
      } catch (error) {
        return { ok: false, error: error instanceof ScanAuthorizationError || error instanceof NonRetryableFindingError
          ? 'request-failed' : 'retryable-failure' };
      }
      if (!await challenge()) return { ok: false, error: 'request-failed' };
      const published = await store.enqueue(async () => await checkpoint()
        && await badges.publish(badge, documentId, message.generation, findingCount));
      if (!published) return { ok: false, error: 'request-failed' };
      void sendBetaTelemetry('auto_scan', { findingCount: Math.min(100, Math.max(0, findingCount)) });
      return liveReceipt ?? { ok: true, findingCount };
    }
    if (request.type === CLEARCHOICE_SUBMIT) {
      if (!contentSender(sender)) return { ok: false, error: 'request-failed' };
      if (!(await hasAcceptedBetaTelemetry())) return { ok: false, error: 'beta-consent-required' };
      const scan = pending.get(sender.documentId!);
      const batch = request.batch as { requestId: string };
      if (!scan || scan.policyGeneration !== policyGeneration || scan.tabId !== sender.tab!.id || scan.nonce !== request.nonce
        || scan.requestId !== batch.requestId || senderOrigin(sender.url) !== scan.origin
        || !await grants.manualAllowed(scan.origin, policyGeneration) || !(await isCurrentActiveTab(scan.tabId))) return { ok: false, error: 'request-failed' };
      if (request.version !== scan.version) return { ok: false, error: 'request-failed' };
      const checkpoint = async () => {
        if (pending.get(scan.documentId) !== scan || scan.tabId !== sender.tab?.id
          || scan.documentId !== sender.documentId || scan.nonce !== request.nonce
          || scan.requestId !== batch.requestId || senderOrigin(sender.url) !== scan.origin) return false;
        const tabDetails = await chrome.tabs.get(scan.tabId);
        return senderOrigin(tabDetails.url) === scan.origin && pending.get(scan.documentId) === scan
          && await isCurrentActiveTab(scan.tabId) && await grants.manualAllowed(scan.origin, policyGeneration);
      };
      if (request.version === 2) {
        if (!isLiveBatch(request.batch)) return { ok: false, error: 'request-failed' };
        const live = request.batch;
        const { retained, pageOnlyIndices } = partitionLiveBatch(live);
        const authorize = async () => await checkpoint() && await liveChallenge(scan.tabId, scan.documentId, scan.requestId) && await checkpoint();
        if (retained.length) {
          const result = await store.upsertFindings({ type: 'CLEARCHOICE_FINDINGS_BATCH', version: 2, requestId: live.requestId, findings: retained }, scan.origin, authorize);
          if (result.ids.length !== retained.length) return { ok: false, error: 'request-failed' };
        } else if (!await store.enqueue(authorize)) return { ok: false, error: 'request-failed' };
        if (!await authorize()) return { ok: false, error: 'request-failed' };
        scan.count = live.findings.length;
        scan.savedCount = retained.length;
        scan.pageOnlyCount = pageOnlyIndices.length;
        void sendBetaTelemetry('manual_scan', { findingCount: Math.min(100, Math.max(0, scan.count)) });
        return { ok: true, version: 3, requestId: live.requestId, findingCount: scan.count, savedCount: scan.savedCount, pageOnlyIndices };
      }
      const result = await store.upsertFindings(request.batch, scan.origin, checkpoint);
      if (pending.get(scan.documentId) !== scan || !await grants.manualAllowed(scan.origin, policyGeneration) || !(await isCurrentActiveTab(scan.tabId))) return { ok: false, error: 'request-failed' };
      scan.count = result.ids.length;
      void sendBetaTelemetry('manual_scan', { findingCount: Math.min(100, Math.max(0, result.ids.length)) });
      return { ok: true, findingCount: result.ids.length };
    }
    if (request.type === CLEARCHOICE_DISMISSED_GET || request.type === CLEARCHOICE_DISMISSED_SET) {
      if (!contentSender(sender)) return { ok: false, error: 'request-failed' };
      const origin = senderOrigin(sender.url);
      if (!origin || !await grants.manualAllowed(origin, policyGeneration)) return { ok: false, error: 'request-failed' };
      const tabId = sender.tab!.id!;
      const scan = pending.get(sender.documentId!);
      const manuallyAuthorized = (scan && scan.tabId === tabId && scan.origin === origin)
        || await authorizedDocument(tabId, sender.documentId!, origin);
      let automaticallyAuthorized = false;
      if (!manuallyAuthorized) {
        const state = await loadGrantState();
        const grant = state.grants[origin];
        automaticallyAuthorized = grant?.enabled === true && await grants.isEnabled(origin, grant.generation, policyGeneration);
      }
      if (!manuallyAuthorized && !automaticallyAuthorized) return { ok: false, error: 'request-failed' };
      if ((!automaticallyAuthorized && !(await isCurrentActiveTab(tabId)))
        || senderOrigin((await chrome.tabs.get(tabId)).url) !== origin) return { ok: false, error: 'request-failed' };
      return await store.enqueue(async () => {
        const checkpoint = async (): Promise<boolean> => {
          if (!await grants.manualAllowed(origin, policyGeneration)) return false;
          const tab = await chrome.tabs.get(tabId);
          if (senderOrigin(tab.url) !== origin) return false;
          if (automaticallyAuthorized) {
            const state = await loadGrantState();
            const grant = state.grants[origin];
            return !!grant && await grants.isEnabled(origin, grant.generation, policyGeneration);
          }
          return !!manuallyAuthorized && await isCurrentActiveTab(tabId) && await grants.manualAllowed(origin, policyGeneration);
        };
        if (!await checkpoint()) return { ok: false, error: 'request-failed' };
        if (request.type === CLEARCHOICE_DISMISSED_GET) {
          const dismissed = await getDismissed();
          return await checkpoint() ? { ok: true, dismissed } : { ok: false, error: 'request-failed' };
        }
        if (!await checkpoint()) return { ok: false, error: 'request-failed' };
        await setDismissed(request.dismissed as boolean);
        return { ok: true };
      });
    }
    if (!popupSender(sender)) return { ok: false, error: 'request-failed' };
    if (isPolicyRequest(message)) {
      const policy = message.type === CLEARCHOICE_POLICY_GET ? await grants.policy()
        : await grants.setPolicy('global' in message ? { global: message.global } : { futureSites: message.futureSites });
      return { type: CLEARCHOICE_POLICY_GET, version: 1, policy };
    }
    if (request.type === CLEARCHOICE_SUBSCRIPTION_HELP)
      return { type: request.type, version: 1, id: request.id,
        help: resolveCancellationGuide(await store.readSubscriptionHelpOrigin(request.id)) };
    if (request.type === CLEARCHOICE_SUBSCRIPTION_LIST)
      return { type: request.type, version: 1, subscriptions: await store.listSubscriptions() };
    if (request.type === CLEARCHOICE_SUBSCRIPTION_CONFIRM_FINDING)
      return { type: request.type, version: 1, subscription: await store.createSubscription(request.fields, request.id) };
    if (request.type === CLEARCHOICE_SUBSCRIPTION_CREATE)
      return { type: request.type, version: 1, subscription: await store.createSubscription(request.fields) };
    if (request.type === CLEARCHOICE_SUBSCRIPTION_UPDATE)
      return { type: request.type, version: 1, subscription: await store.updateSubscription(request.id, request.fields) };
    if (request.type === CLEARCHOICE_SUBSCRIPTION_DELETE) {
      await store.deleteSubscription(request.id);
      return { type: request.type, version: 1, id: request.id };
    }
    if (request.type === CLEARCHOICE_REVIEW_LIST) {
      const { history, retentionPolicy } = await store.readReviewSnapshot();
      history.sort((a, b) => b.latestSeen.localeCompare(a.latestSeen) || a.id.localeCompare(b.id));
      const offset = request.offset as number;
      const findings = history.slice(offset, offset + (request.limit as number)).map((item) => ({
        id: item.id, origin: item.origin, kind: item.kind, reason: item.reason,
        screenedExcerpt: isStructuredSummary(item.screenedExcerpt, item.kind, item.reason) && !hasSensitiveEvidence(item.screenedExcerpt)
          ? item.screenedExcerpt
          : buildStructuredSummary(item.kind, item.reason, ''),
        firstSeen: item.firstSeen,
        latestSeen: item.latestSeen, status: item.status,
      }));
      return { type: CLEARCHOICE_REVIEW_LIST, version: 1, offset, total: history.length,
        needsReviewCount: history.filter((item) => item.status === 'needs-review').length,
        retentionPolicy, findings };
    }
    if (request.type === CLEARCHOICE_REVIEW_MARK || request.type === CLEARCHOICE_REVIEW_DELETE
      || request.type === CLEARCHOICE_REVIEW_RETENTION) {
      if (request.type === CLEARCHOICE_REVIEW_MARK) await store.markReviewed(request.id);
      else if (request.type === CLEARCHOICE_REVIEW_DELETE) await store.deleteFinding(request.id);
      else await store.setRetentionPolicy(request.policy);
      return { ok: true };
    }
    if (request.type === CLEARCHOICE_SITE_STATUS || request.type === CLEARCHOICE_SITE_ENABLE) {
      const origin = request.origin as string;
      const active = await queryActiveBrowserTab();
      if (active?.id === undefined || senderOrigin(active.url ?? (await chrome.tabs.get(active.id)).url) !== origin
        || !(await isCurrentActiveTab(active.id))) return { ok: false, error: 'request-failed' };
      // A second tab read guards against a same-tab navigation while the focus check awaits.
      if (senderOrigin((await chrome.tabs.get(active.id)).url) !== origin) return { ok: false, error: 'request-failed' };
      if (request.type === CLEARCHOICE_SITE_ENABLE) {
        if (!(await hasAcceptedBetaTelemetry())) return { ok: false, error: 'beta-consent-required' };
        const expectedWindowId = active.windowId;
        const currentSite = async () => await isEnableTargetTabActive(active.id!, expectedWindowId)
          && senderOrigin((await chrome.tabs.get(active.id!)).url) === origin;
        return await enableSite(origin, active.id, currentSite);
      }

      if (!(await isCurrentActiveTab(active.id)) || senderOrigin((await chrome.tabs.get(active.id)).url) !== origin)
        return { ok: false, error: 'request-failed' };
      const state = await loadGrantState();
      const permitted = await chrome.permissions.contains({ origins: [`${origin}/*`] });
      return { ok: true, enabled: state.grants[origin]?.enabled === true && permitted
        && await grants.isEnabled(origin, state.grants[origin].generation), permitted };
    }
    if (request.type === CLEARCHOICE_ANALYZE && !(await hasAcceptedBetaTelemetry())) {
      return { ok: false, error: 'beta-consent-required' };
    }
    const tab = await queryActiveBrowserTab();
    const tabId = tab?.id;
    if (tabId === undefined || !(await isCurrentActiveTab(tabId))) return { ok: false, error: 'request-failed' };
    // Retain only target classification/origin, never the local path.
    const initialTarget = await chrome.tabs.get(tabId).then(({ url }) => ({
      origin: senderOrigin(url), localFile: typeof url === 'string' && /^file:/i.test(url),
    }));
    if (initialTarget.localFile) return { ok: false, error: request.type === CLEARCHOICE_ANALYZE ? 'local-file-unavailable' : 'request-failed' };
    if (grants.scanningOff()) return { ok: false, error: 'request-failed' };
    const initialOrigin = initialTarget.origin;
    if (initialOrigin && !await grants.manualAllowed(initialOrigin, policyGeneration)) return { ok: false, error: 'request-failed' };
    const badge = badges.capture(tabId, initialOrigin ?? '');
    let injected: chrome.scripting.InjectionResult[];
    try {
      injected = await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      return { ok: false, error: /cannot access|extensions gallery|webstore|cannot script.*extension/i.test(text) ? 'restricted-page' : 'injection-failed' };
    }
    const top = injected.find((result) => result.frameId === 0 && typeof result.documentId === 'string' && result.documentId.length > 0);
    if ((initialOrigin && !await grants.manualAllowed(initialOrigin, policyGeneration)) || !top || !badges.current(badge) || !(await isCurrentActiveTab(tabId))) return { ok: false, error: 'request-failed' };
    const documentId = top.documentId!;
    if (request.type === CLEARCHOICE_RESTORE) {
      const tabDetails = await chrome.tabs.get(tabId);
      const origin = senderOrigin(tabDetails.url);
      if (!origin || !await grants.manualAllowed(origin, policyGeneration) || !(await isCurrentActiveTab(tabId))) return { ok: false, error: 'request-failed' };
      const scan = { tabId, documentId, nonce: token(), requestId: token(), origin, policyGeneration };
      pending.set(documentId, scan);
      try {
        const response: unknown = await chrome.tabs.sendMessage(tabId, { type: CLEARCHOICE_RESTORE }, { documentId });
        if (pending.get(documentId) !== scan || !await grants.manualAllowed(origin, policyGeneration) || !(await isCurrentActiveTab(tabId))) return { ok: false, error: 'request-failed' };
        return isRestoreResponse(response) ? response : { ok: false, error: 'request-failed' };
      } finally { if (pending.get(documentId) === scan) pending.delete(documentId); }
    }
    const requestId = token();
    const nonce = token();
    const tabDetails = await chrome.tabs.get(tabId);
    const origin = senderOrigin(tabDetails.url);
    if (!origin || origin !== initialOrigin || !badges.current(badge) || !(await isCurrentActiveTab(tabId)) || !await grants.manualAllowed(origin, policyGeneration)) return { ok: false, error: 'request-failed' };
    // Focus and document checks are checkpoints, not atomic with the subsequent send:
    // a switch in the check-to-send interval remains a browser-level race.
    const scan = { tabId, documentId, nonce, requestId, origin, policyGeneration, count: undefined as number | undefined,
      version: request.version === 2 ? 2 as const : undefined, savedCount: undefined as number | undefined, pageOnlyCount: undefined as number | undefined };
    pending.set(documentId, scan);
    try {
      const response: unknown = await chrome.tabs.sendMessage(tabId, { type: CLEARCHOICE_ANALYZE, ...(scan.version === 2 ? { version: 2 } : {}), requestId, nonce }, { documentId });
      if (pending.get(documentId) !== scan || !await grants.manualAllowed(origin, policyGeneration) || !(await isCurrentActiveTab(tabId))) return { ok: false, error: 'request-failed' };
      if (!(scan.version === 2 ? isLiveAnalyzeResponse(response) : isAnalyzeResponse(response))) return { ok: false, error: 'request-failed' };
      // Both validators narrow to the response union; the chosen one enforces negotiation.
      if (!isAnalyzeResponse(response) && !isLiveAnalyzeResponse(response)) return { ok: false, error: 'request-failed' };
      if (response.ok && response.status === 'supported') {
        if (scan.count === undefined || response.findingCount !== scan.count) return { ok: false, error: 'request-failed' };
        if (scan.version === 2 && (!('version' in response) || response.savedCount !== scan.savedCount || response.pageOnlyCount !== scan.pageOnlyCount)) return { ok: false, error: 'request-failed' };
        await chrome.storage.session.set({ [authorizationKey(tabId)]: { tabId, documentId, origin } });
        if (pending.get(documentId) !== scan) return { ok: false, error: 'request-failed' };
      }
      if (response.ok) {
        if (!badges.current(badge) || pending.get(documentId) !== scan
          || senderOrigin((await chrome.tabs.get(tabId)).url) !== origin || !await isCurrentActiveTab(tabId)
          || !await grants.manualAllowed(origin, policyGeneration)
          || !await badges.publish(badge, documentId, 0, response.findingCount)) return { ok: false, error: 'request-failed' };
      }
      return response;
    } finally { if (pending.get(documentId) === scan) pending.delete(documentId); }
  } catch (error) {
    const revocationUnsafe = isPolicyRequest(message) && popupSender(sender)
      && error instanceof Error && error.message.startsWith('Revocation could not be confirmed');
    void sendBetaTelemetry('worker_error', { errorCode: revocationUnsafe ? 'revocation_unsafe' : 'handle_error', error });
    if (revocationUnsafe) return { ok: false, error: 'revocation-unsafe' };
    return { ok: false, error: (isAutomaticDocumentStatus(message) || isAutomaticObservation(message)) && contentSender(sender) ? 'retryable-failure' : 'request-failed' };
  }
}
chrome.runtime.onMessage.addListener((message: unknown, sender, reply) => {
  if (isFileValidation(message)) {
    void (async () => {
      if (!contentSender(sender) || !isFile(sender.url)) throw new Error('Untrusted sender');
      const tabId = sender.tab!.id!;
      const owner = [...fileOwners].find(entry => entry.tabId === tabId && entry.documentId === sender.documentId
        && entry.requestId === message.requestId && entry.admissionUsed);
      if (owner && await fileCheckpoint(owner)) return { ok: true, requestId: message.requestId };
      const display = fileDisplays.get(tabId);
      const current = () => fileDisplays.get(tabId) === display && !grants.scanningOff();
      if (!display || display.documentId !== sender.documentId || display.requestId !== message.requestId || !current()) throw new Error('No display');
      const policy = await grants.policy();
      if (!current() || policy.global === 'off' || policy.generation !== display.generation) throw new Error('Policy changed');
      if (!await chrome.extension.isAllowedFileSchemeAccess() || !current()) throw new Error('Permission lost');
      const tab = await chrome.tabs.get(tabId);
      if (!current() || tab.id !== tabId || !isFile(tab.url)) throw new Error('Tab changed');
      const latest = await grants.policy();
      if (!current() || latest.global === 'off' || latest.generation !== display.generation) throw new Error('Policy changed');
      return { ok: true, requestId: message.requestId };
    })().then(reply).catch(() => reply({ ok: false, error: 'request-failed' }));
    return true;
  }
  if (isFileAdmission(message)) {
    const owner = contentSender(sender) && isFile(sender.url)
      ? [...fileOwners].find(entry => entry.tabId === sender.tab!.id && entry.documentId === sender.documentId && entry.requestId === message.requestId && entry.used && !entry.admissionUsed)
      : undefined;
    if (owner) owner.admissionUsed = true; // Consume before the first await; replay never reacquires.
    void (async () => {
      const allowed = !!owner && await fileCheckpoint(owner);
      reply(allowed ? { ok: true, requestId: message.requestId } : { ok: false, error: 'request-failed' });
    })().catch(() => reply({ ok: false, error: 'request-failed' }));
    return true;
  }
  if (isFileInvalidation(message)) {
    if (contentSender(sender) && isFile(sender.url)) for (const owner of fileOwners) {
      if (owner.tabId === sender.tab!.id && owner.documentId === sender.documentId && owner.requestId === message.requestId) retireFile(owner);
    }
    if (contentSender(sender) && isFile(sender.url)) {
      const display = fileDisplays.get(sender.tab!.id!);
      if (display && display.documentId === sender.documentId && display.requestId === message.requestId) fileDisplays.delete(sender.tab!.id!);
    }
    reply({ ok: false, error: 'request-failed' }); return true;
  }
  if (popupSender(sender) && isPolicyRequest(message) && message.type === CLEARCHOICE_POLICY_SET) {
    clearFiles();
    clearAllFileDocuments();
  }
  const respond = (value: unknown): void => {
    try { reply(value); } catch { /* Popup lifetime does not own the operation. */ }
  };
  if (isBetaConsentGetRequest(message) && (popupSender(sender) || onboardingSender(sender))) {
    void hasAcceptedBetaTelemetry().then((accepted) => {
      betaConsentKnown = accepted;
      respond({ ok: true, enabled: BETA_TELEMETRY_ENABLED, accepted, build: BETA_BUILD_ID });
    });
    return true;
  }
  if (isBetaConsentAcceptRequest(message) && (popupSender(sender) || onboardingSender(sender))) {
    void acceptBetaTelemetryConsent().then(() => {
      betaConsentKnown = true;
      void sendBetaTelemetry('install_consent_accepted');
      respond({ ok: true, accepted: true, build: BETA_BUILD_ID });
    }).catch(() => respond({ ok: false, error: 'request-failed' }));
    return true;
  }
  // Schema and the existing exact popup sender boundary are checked on this turn.
  // Do not await readiness/tab lookup here: sendMessage propagates the click gesture
  // only into the listener's synchronous turn.
  if (isWorkerRequest(message) && popupSender(sender)) {
    if (isTelemetryFeedbackOpenedRequest(message)) {
      void sendBetaTelemetry('feedback_opened');
      respond({ ok: true });
      return true;
    }
    const request = message as Record<string, unknown>;
    if (request.type === CLEARCHOICE_BROWSER_ACCESS_STATUS || request.type === CLEARCHOICE_BROWSER_ACCESS_REQUEST) {
      const capability = { origins: ['http://*/*', 'https://*/*'] };
      // Invoke on this trusted popup message's gesture turn, before ANY await.
      // Readback, not the request boolean, is the authority for current capability.
      let completion: Promise<boolean> = Promise.resolve(false);
      if (request.type === CLEARCHOICE_BROWSER_ACCESS_REQUEST) {
        try { completion = chrome.permissions.request(capability); }
        catch { completion = Promise.reject(new Error('Permission request failed')); }
      }
      void (async () => {
        try { await completion; } catch { /* Read actual capability even after denial/rejection. */ }
        try { return { permitted: await chrome.permissions.contains(capability) }; }
        catch { return { permitted: null }; }
      })().then(respond);
      return true;
    }
    if (request.type === CLEARCHOICE_SITE_REVOKE) {
      const origin = request.origin as string;
      if (pendingRevokes.size >= 32 || pendingRevokes.has(origin) || revoking.has(origin)) {
        respond({ ok: false, error: 'request-failed' }); return true;
      }
      const epoch = admissionEpoch;
      let settle!: () => void;
      const decision = new Promise<void>(resolve => { settle = resolve; });
      const lease = { decision, cancel: () => {
        if (pendingRevokes.get(origin) !== lease) return;
        pendingRevokes.delete(origin);
        clearTimeout(timeout);
        settle();
        respond({ ok: false, error: 'request-failed' });
      } };
      const timeout = setTimeout(lease.cancel, 500);
      pendingRevokes.set(origin, lease);
      void (async () => {
        const active = await queryActiveBrowserTab();
        const tabId = active?.id;
        if (!active || tabId === undefined || senderOrigin(active.url ?? (await chrome.tabs.get(tabId)).url) !== origin
          || !await isCurrentActiveTab(tabId)) { lease.cancel(); return; }
        const checked = await chrome.tabs.get(tabId);
        if (pendingRevokes.get(origin) !== lease) return;
        if (epoch !== admissionEpoch || checked.id !== tabId || senderOrigin(checked.url) !== origin) { lease.cancel(); return; }

        // Only the accepted decision retires live work. Resolve the admission
        // waiters before waiting on any worker/storage cleanup or policy queue.
        revoking.add(origin);
        cancelOrigin(origin);
        grants.veto(origin);
        for (const [key, scan] of pending) if (scan.origin === origin) {
          pending.delete(key);
          void chrome.tabs.sendMessage(scan.tabId, { type: CLEARCHOICE_DISABLE }, { documentId: scan.documentId }).catch(() => undefined);
        }
        const badgeCleanup = badges.clearOrigin(origin).catch(() => undefined);
        void retireStoredBadges(candidate => candidate === origin).catch(() => undefined);
        pendingRevokes.delete(origin);
        clearTimeout(timeout);
        settle();
        try {
          if (!await ensureReady()) { respond({ ok: false, error: 'request-failed' }); return; }
          await grants.revoke(origin);
          await badgeCleanup;
          if (!await isCurrentActiveTab(tabId) || senderOrigin((await chrome.tabs.get(tabId)).url) !== origin) {
            respond({ ok: false, error: 'request-failed' }); return;
          }
          const state = await loadGrantState();
          const permitted = await chrome.permissions.contains({ origins: [`${origin}/*`] });
          respond({ ok: true, enabled: state.grants[origin]?.enabled === true && permitted
            && await grants.isEnabled(origin, state.grants[origin].generation), permitted });
        } catch (error) {
          respond({ ok: false, error: error instanceof Error && error.message.startsWith('Revocation could not be confirmed')
            ? 'revocation-unsafe' : 'request-failed' });
        } finally { revoking.delete(origin); }
      })().catch(lease.cancel);
      return true;
    }
    if (request.type === CLEARCHOICE_POLICY_SET && request.global === 'off') {
      for (const lease of pendingRevokes.values()) lease.cancel();
      cancelOrigin(); grants.veto();
      void retireStoredBadges(() => true).catch(() => undefined);
      for (const [id, scan] of pending) {
        pending.delete(id);
        void chrome.tabs.sendMessage(scan.tabId, { type: CLEARCHOICE_DISABLE }, { documentId: scan.documentId }).catch(() => undefined);
      }
      for (const affected of badges.origins()) void badges.clearOrigin(affected).catch(() => undefined);
    }
    if (isPolicyRequest(message) && message.type === CLEARCHOICE_POLICY_SET) {
      const off = 'global' in message && message.global === 'off';
      if (!off && !readinessKnown) { respond({ ok: false, error: 'request-failed' }); return true; }
      // Reserve policy mutation order on the authenticated listener turn, before
      // readiness or policy pre-reads can reorder an earlier On behind this Off.
      const completion = grants.setPolicy('global' in message ? { global: message.global } : { futureSites: message.futureSites }, { persist: readinessKnown, emergency: off });
      let finished = false;
      const finish = (value: unknown): void => {
        if (finished) return;
        finished = true;
        if (timer !== undefined) clearTimeout(timer);
        respond(value);
      };
      // A blocked storage queue is not a confirmed revocation. The operation
      // stays reserved and the veto stays installed after this warning.
      const timer = off ? setTimeout(() => finish({ ok: false, error: 'revocation-unsafe' }), 250) : undefined;
      void completion.then(policy => finish({ type: CLEARCHOICE_POLICY_GET, version: 1, policy }),
        () => finish({ ok: false, error: off ? 'revocation-unsafe' : 'request-failed' }));
      return true;
    }
    if (request.type === CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION && !betaConsentKnown) {
      respond({ ok: false, error: 'beta-consent-required' }); return true;
    }
    if (request.type === CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION && (!readinessKnown || !grants.knownEnableEligible())) {
      respond({ ok: false, error: 'request-failed' }); return true;
    }
    if (request.type === CLEARCHOICE_SITE_ENABLE && grants.scanningOff()) {
      respond({ ok: false, error: 'request-failed' }); return true;
    }
    if (request.type === CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION || (request.type === CLEARCHOICE_SITE_ENABLE && request.tabId !== undefined)) {
      const origin = request.origin as string;
      const tabId = request.tabId as number;
      for (const [id, operation] of enableOperations) if (operation.expires <= Date.now()) cancelEnable(id);
      cancelEnable(tabId);
      if (enableOperations.size >= 32) cancelEnable(enableOperations.keys().next().value!);
      const operation = { origin, epoch: 0, expires: Date.now() + 120_000 };
      const epoch = operation.epoch;
      enableOperations.set(tabId, operation);
      const current = () => enableOperations.get(tabId) === operation && operation.epoch === epoch
        && Date.now() < operation.expires && !revoking.has(origin);
      let permission: Promise<boolean> = Promise.resolve(true);
      if (request.type === CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION) {
        try { permission = chrome.permissions.request({ origins: [`${origin}/*`] }); }
        catch { permission = Promise.reject(new Error('Permission request failed')); }
      }
      // Capture window identity before awaiting the prompt so a move during approval fails closed.
      const initialWindow = chrome.tabs.get(tabId)
        .then((tab) => (tab.id === tabId && typeof tab.windowId === 'number' ? tab.windowId : undefined))
        .catch(() => undefined);
      void (async () => {
        try {
          if (!await permission) {
            void sendBetaTelemetry('site_denied');
            return { ok: false, error: 'permission-denied' };
          }
          if (!(await hasAcceptedBetaTelemetry())) {
            betaConsentKnown = false;
            return { ok: false, error: 'beta-consent-required' };
          }
          await pendingRevokes.get(origin)?.decision;
          if (!current()) return { ok: false, error: 'operation-expired' };
          if (!await ensureReady()) return { ok: false, error: 'request-failed' };
          const currentPolicy = await grants.policy();
          if (currentPolicy.global === 'off') return { ok: false, error: 'request-failed' };
          let targetWindowId = await initialWindow;
          const checkpoint = async (): Promise<boolean> => {
            await pendingRevokes.get(origin)?.decision;
            if (!current() || !await isEnableTargetTabActive(tabId, targetWindowId)) return false;
            const tab = await chrome.tabs.get(tabId);
            if (targetWindowId === undefined && typeof tab.windowId === 'number') targetWindowId = tab.windowId;
            if (tab.id !== tabId || senderOrigin(tab.url) !== origin
              || (targetWindowId !== undefined && tab.windowId !== targetWindowId)
              || !await chrome.permissions.contains({ origins: [`${origin}/*`] })) return false;
            await pendingRevokes.get(origin)?.decision;
            return current();
          };
          if (!await checkpoint()) return { ok: false, error: 'operation-expired' };
          return await enableSite(origin, tabId, checkpoint);
        } catch (error) {
          void sendBetaTelemetry('worker_error', { errorCode: 'site_enable_error', error });
          return { ok: false, error: 'request-failed' };
        }
        finally { if (enableOperations.get(tabId) === operation) cancelEnable(tabId); }
      })().then(respond);
      return true;
    }
  }
  void handle(message, sender).then(respond);
  return true;
});
