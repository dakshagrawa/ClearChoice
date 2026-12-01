import { mountReview } from './review';
import { mountFileAnalysis } from './file-session';
import { mountSubscriptions } from './subscriptions';
import type { AnalyzeResponse, SiteResponse } from '../shared/messages';
import { CLEARCHOICE_ANALYZE, CLEARCHOICE_RESTORE, CLEARCHOICE_SITE_STATUS, CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION, CLEARCHOICE_SITE_REVOKE, isLiveAnalyzeResponse, isRestoreResponse, isSiteResponse } from '../shared/messages';
import { CLEARCHOICE_BROWSER_ACCESS_STATUS, CLEARCHOICE_BROWSER_ACCESS_REQUEST, CLEARCHOICE_SITE_ENABLE, isBrowserAccessResponse } from '../shared/messages';
import { isGrantOrigin } from '../shared/storage';
import type { ConsentPolicy } from '../shared/consent-policy';
import type { PolicyRequest } from '../shared/messages';
import { CLEARCHOICE_POLICY_GET, CLEARCHOICE_POLICY_SET, isPolicyResponse } from '../shared/messages';

const app = document.querySelector<HTMLElement>('#app');

if (!app) throw new Error('ClearChoice popup root is missing.');

app.innerHTML = `
  <main>
    <header class="popup-header">
    <h1>ClearChoice</h1>
    <p>Review recurring charges and paid options. Accessible top-level English checkout text only.</p>
    </header>
    <div class="actions">
      <button type="button" data-action="analyze">Analyze</button>
    </div>
    <p data-analysis-status aria-live="polite" role="status">Analyze this tab locally.</p>
    <p data-critical-status data-policy-status role="status" aria-live="polite">Checking analysis settings…</p>
    <p data-site-status role="status" aria-live="polite">Checking this site…</p>
    <p data-browser-error role="status" aria-live="polite" hidden></p>
    <button type="button" data-action="open-settings">Settings</button>
    <details data-secondary-settings>
      <summary>Analysis, site and website access settings</summary>
      <button type="button" data-action="restore">Restore dismissed findings</button>
    <section class="site-detection policy-settings" aria-label="Analysis settings">
      <h2>Analysis settings</h2>

      <div class="site-actions">
        <button type="button" data-action="policy-on" disabled>Turn Global On</button>
        <button type="button" data-action="policy-off" disabled>Turn Global Off</button>
      </div>
      <p>Global Off pauses all automatic and manual analysis. Saved reviews and subscriptions remain available. Global On preserves site exclusions.</p>
      <details>
        <summary>Future site approval</summary>
        <label class="policy-opt-in"><input type="checkbox" data-policy-future disabled>Approve future sites automatically</label>
        <p>Explicit opt-in: all future browser-permitted HTTP(S) origins may be analyzed unattended. Chrome access alone is not ClearChoice consent. Turn Global On first to opt in. Returning to ask per site does not remove already approved sites.</p>
      </details>
      <p data-policy-site role="status" aria-live="polite"></p>
    </section>
    <section class="site-detection" aria-label="Site detection">
      <h2>Site detection</h2>
      <p data-site-origin></p>

      <div class="site-actions">
      <button type="button" data-action="site-enable" aria-label="Enable detection for this site" disabled>Enable</button>
      <button type="button" data-action="site-disable" aria-label="Disable detection for this site" disabled>Disable</button>
      <details>
        <summary>About site detection</summary>
      <p>Optional detection on supported English checkout pages only. Observations stay local; panels appear only after findings are saved. Enabling a site does not confirm a completed scan.</p>
      </details>
      </div>
    </section>
    <section class="site-detection" aria-label="Website access">
      <h2>Website access (optional)</h2>
      <p>Chrome website access is separate from ClearChoice approval. Use Enable for this site or explicitly opt in to future-site approval in Analysis settings.</p>
      <p data-browser-access-status role="status" aria-live="polite">Checking Chrome website access…</p>
      <button type="button" data-action="browser-access" disabled>Allow website access once</button>
      <details>
        <summary>About website access</summary>
        <p>Optional one-time Chrome permission request for HTTP and HTTPS websites only. This does not approve current or future sites for detection, run a scan, or save findings. Permission stays until removed in Chrome settings; “once” describes setup, not a temporary grant.</p>
      </details>
    </section>
    </details>
  </main>
`;

const reviewRoot = document.createElement('div');
const subscriptionsRoot = document.createElement('div');
const secondarySettings = app.querySelector<HTMLDetailsElement>('[data-secondary-settings]')!;
secondarySettings.before(reviewRoot, subscriptionsRoot);
const subscriptions = mountSubscriptions(subscriptionsRoot);
const review = mountReview(reviewRoot, (item, control) => subscriptions.reviewAsSubscription(item, control), subscriptions.invalidateSuggestion);

const analyzeButton = app.querySelector<HTMLButtonElement>('[data-action="analyze"]');
const restoreButton = app.querySelector<HTMLButtonElement>('[data-action="restore"]');
const status = app.querySelector<HTMLParagraphElement>('[data-analysis-status]');

if (!analyzeButton || !restoreButton || !status) throw new Error('ClearChoice popup controls are missing.');

const enableButton = app.querySelector<HTMLButtonElement>('[data-action="site-enable"]')!;
const disableButton = app.querySelector<HTMLButtonElement>('[data-action="site-disable"]')!;
const siteStatus = app.querySelector<HTMLParagraphElement>('[data-site-status]')!;
let site: { id: number; origin: string } | undefined;
// A settled unsupported/failed lookup can still reach the worker's denial flow.
// An in-flight or invalidated lookup cannot authorize manual dispatch.
let targetResolved = false;
let knownFile = false;
const fileRoot = document.createElement('div');
app.querySelector('[data-analysis-status]')!.after(fileRoot);
const fileAnalysis = mountFileAnalysis(fileRoot, () => analysisAllowed());
let initialTabId: number | undefined;
let busy = false;
let analysisPending = false;
let revision = 0;
let enabled = false;
let permitted = false;
let workerUnavailable = false;
const policyStatus = app.querySelector<HTMLElement>('[data-policy-status]')!;
const policySite = app.querySelector<HTMLElement>('[data-policy-site]')!;
const policyOn = app.querySelector<HTMLButtonElement>('[data-action="policy-on"]')!;
const policyOff = app.querySelector<HTMLButtonElement>('[data-action="policy-off"]')!;
const policyFuture = app.querySelector<HTMLInputElement>('[data-policy-future]')!;
let policy: ConsentPolicy | undefined;
let policyKnown = false;
let policyBusy = false;
let policyRevision = 0;
function policyCurrent(token: number): boolean { return app!.isConnected && token === policyRevision; }
function excluded(): boolean {
  const decision = site && policy?.sites[site.origin]?.decision;
  return decision === 'exclude' || decision === 'legacy-blocked';
}
function analysisAllowed(): boolean { return targetResolved && policyKnown && !policyBusy && policy?.global !== 'off' && !excluded(); }
function renderPolicy(): void {
  policyOn.disabled = policyBusy || busy || (policyKnown && policy?.global === 'on');
  policyOff.disabled = policyBusy || busy || (policyKnown && policy?.global === 'off');
  policyFuture.checked = policy?.futureSites === 'approve';
  policyFuture.disabled = policyBusy || busy || !policyKnown || policy?.global !== 'on';
  const decision = site && policy?.sites[site.origin]?.decision;
  policySite.textContent = !policyKnown ? 'Site approval is unavailable until settings can be confirmed.'
    : decision === 'exclude' ? 'Excluded from analysis. Use Enable for deliberate fresh approval when Global Off is not active.'
      : decision === 'legacy-blocked' ? 'Legacy approval blocked: unfinished or uncertain setup. Use Enable for deliberate fresh approval when Global Off is not active.' : '';
}
function policyUnavailable(unsafe = false): void {
  policyKnown = false;
  status!.textContent = 'Analysis settings unavailable; analysis is paused in this popup until settings are confirmed.';
  status!.hidden = true;
  policyStatus.textContent = unsafe
    ? 'Analysis settings are unsafe; durable Global Off could not be confirmed. Remove website access in Chrome settings before restarting the browser.'
    : 'Analysis settings unavailable; completion is unknown. Analysis is paused in this popup. Reopen to check settings; the last confirmed preference is retained below.';
}
function publishPolicy(value: ConsentPolicy): void {
  policy = value; policyKnown = true;
  status!.hidden = value.global === 'off';
  if (value.global === 'off') status!.textContent = 'Global Off pauses all automatic and manual analysis. Turn Global On to resume.';
  else if (status!.textContent?.startsWith('Global Off') || status!.textContent?.startsWith('Analysis settings unavailable')) status!.textContent = 'Analyze this tab locally.';
  policyStatus.textContent = value.global === 'off' ? 'Global Off — all automatic and manual analysis is paused.'
    : value.global === 'unset' ? 'Not set up — ask per site by default. This is not Global Off.'
      : `Global On — ${value.futureSites === 'approve' ? 'future browser-permitted sites approved automatically' : 'ask per site'}. Site exclusions are preserved.`;
}
async function readPolicy(): Promise<void> {
  const token = ++policyRevision;
  try {
    const result: unknown = await chrome.runtime.sendMessage({ type: CLEARCHOICE_POLICY_GET, version: 1 });
    if (!policyCurrent(token)) return;
    if (isPolicyResponse(result) && 'policy' in result) publishPolicy(result.policy);
    else policyUnavailable(isPolicyResponse(result) && 'error' in result && result.error === 'revocation-unsafe');
  } catch { if (policyCurrent(token)) policyUnavailable(); }
  if (policyCurrent(token)) controls();
}
function changePolicy(request: PolicyRequest): void {
  if (policyBusy || busy || !app!.isConnected) return;
  if ('futureSites' in request && (!policyKnown || policy?.global !== 'on')) return;
  const token = ++policyRevision;
  const target = site;
  async function current(): Promise<boolean> {
    if (!policyCurrent(token)) return false;
    if (!target) return true;
    const matches = await sameSite(target);
    if (!policyCurrent(token)) return false;
    if (site !== target || !matches) { invalidateSite(); return false; }
    return true;
  }
  policyBusy = true; controls();
  policyStatus.textContent = 'Saving analysis settings…';
  void (async () => {
    try {
      const ack: unknown = await chrome.runtime.sendMessage(request);
      if (!policyCurrent(token)) return;
      if (!await current() || !policyCurrent(token)) return;
      if (!isPolicyResponse(ack) || !('policy' in ack)) {
        policyUnavailable(isPolicyResponse(ack) && 'error' in ack && ack.error === 'revocation-unsafe'); return;
      }
      const readback: unknown = await chrome.runtime.sendMessage({ type: CLEARCHOICE_POLICY_GET, version: 1 });
      if (!policyCurrent(token)) return;
      if (!await current() || !policyCurrent(token)) return;
      if (!isPolicyResponse(readback) || !('policy' in readback)
        || JSON.stringify(readback.policy) !== JSON.stringify(ack.policy)
        || ('global' in request && readback.policy.global !== request.global)
        || ('futureSites' in request && readback.policy.futureSites !== request.futureSites)) {
        policyUnavailable(isPolicyResponse(readback) && 'error' in readback && readback.error === 'revocation-unsafe'); return;
      }
      publishPolicy(readback.policy);
    } catch { if (policyCurrent(token)) policyUnavailable(); }
    finally { if (policyCurrent(token)) { policyBusy = false; controls(); } }
  })();
}
policyOn.addEventListener('click', () => { if (!policyOn.disabled) changePolicy({ type: CLEARCHOICE_POLICY_SET, version: 1, global: 'on' }); });
policyOff.addEventListener('click', () => { if (!policyOff.disabled) changePolicy({ type: CLEARCHOICE_POLICY_SET, version: 1, global: 'off' }); });
policyFuture.addEventListener('change', () => changePolicy({ type: CLEARCHOICE_POLICY_SET, version: 1, futureSites: policyFuture.checked ? 'approve' : 'ask' }));
const browserAccessButton = app.querySelector<HTMLButtonElement>('[data-action="browser-access"]')!;
const browserAccessStatus = app.querySelector<HTMLElement>('[data-browser-access-status]')!;
const browserError = app.querySelector<HTMLElement>('[data-browser-error]')!;
app.querySelector<HTMLButtonElement>('[data-action="open-settings"]')!.addEventListener('click', () => {
  secondarySettings.open = true;
  const target = policyKnown && policy?.global === 'off' && !policyOn.disabled
    ? policyOn : secondarySettings.querySelector<HTMLElement>('summary');
  if (target?.isConnected) target.focus();
});
let browserAccessPending = false;
let browserAccessRevision = 0;
function showBrowserAccess(value: unknown): void {
  const access = isBrowserAccessResponse(value) ? value.permitted : null;
  browserAccessButton.disabled = browserAccessPending || access === true;
  browserAccessStatus.textContent = access === true
    ? 'Chrome HTTP(S) website access is available. ClearChoice approval is controlled separately in Analysis settings.'
    : access === false ? 'Chrome HTTP(S) website access is not fully granted. Site approval is separate.'
      : 'Chrome website access could not be checked. Reopen the popup or check Chrome settings; site approval is separate.';
  browserError.textContent = access === null ? browserAccessStatus.textContent : '';
  browserError.hidden = access !== null;
}
void (async () => {
  const initial = browserAccessRevision;
  let result: unknown;
  try { result = await chrome.runtime.sendMessage({ type: CLEARCHOICE_BROWSER_ACCESS_STATUS }); } catch { /* Unknown, never enabled. */ }
  if (initial === browserAccessRevision) showBrowserAccess(result);
})();
browserAccessButton.addEventListener('click', () => {
  if (browserAccessPending || browserAccessButton.disabled) return;
  browserAccessPending = true; browserAccessRevision++;
  browserAccessButton.disabled = true;
  browserAccessStatus.textContent = 'Waiting for Chrome website access permission…';
  // No await before send: the worker must receive the trusted popup click turn.
  let completion: Promise<unknown>;
  try { completion = chrome.runtime.sendMessage({ type: CLEARCHOICE_BROWSER_ACCESS_REQUEST }); }
  catch { completion = Promise.reject(new Error('Request failed')); }
  void (async () => {
    let result: unknown;
    try { result = await completion; } catch { /* Worker still owns completion if the popup closes. */ }
    browserAccessPending = false;
    showBrowserAccess(result);
    // Reopening reads Chrome again; no broad-authority cache or app grant here.
    if (site && !busy) {
      const target = site;
      const currentRevision = revision;
      try {
        const response = await siteMessage(CLEARCHOICE_SITE_STATUS, target.origin);
        if (site !== target || revision !== currentRevision || busy || !response.ok) return;
        const matches = await sameSite(target);
        if (matches && site === target && revision === currentRevision && !busy) { permitted = response.permitted; controls(); }
      } catch { /* A closed/restricted tab cannot change the capability result or confer site approval. */ }
    }
  })();
});

function originOf(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  try { const origin = new URL(url).origin; return isGrantOrigin(origin) ? origin : undefined; }
  catch { return undefined; }
}
async function activeSite(initial = false): Promise<{ id: number; origin: string } | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).then(tabs => tabs.map(({ id }) => ({ id })));
  if (initial) initialTabId = tab?.id;
  if (tab?.id === undefined) return undefined;
  const metadata = await chrome.tabs.get(tab.id).then(({ url }) => ({ origin: originOf(url), file: typeof url === 'string' && /^file:\/\//i.test(url) }));
  if (initial && revision === 0) knownFile = metadata.file;
  const origin = metadata.origin;
  return origin ? { id: tab.id, origin } : undefined;
}
async function sameSite(target: { id: number; origin: string }): Promise<boolean> {
  const current = await activeSite();
  return current?.id === target.id && current.origin === target.origin;
}
async function siteMessage(type: string, origin: string): Promise<SiteResponse> {
  try {
    const response: unknown = await chrome.runtime.sendMessage({ type, origin });
    return isSiteResponse(response) ? response : { ok: false, error: 'request-failed' };
  } catch { return { ok: false, error: 'request-failed' }; }
}
function controls(): void {
  app!.querySelector('[aria-label="Site detection"]')!.setAttribute('aria-busy', String(busy));
  analyzeButton!.disabled = busy || analysisPending || !analysisAllowed();
  restoreButton!.disabled = knownFile || busy || analysisPending || !analysisAllowed();
  fileAnalysis.update();
  enableButton.disabled = busy || policyBusy || !policyKnown || policy?.global === 'off' || !site || workerUnavailable || (enabled && !excluded());
  disableButton.disabled = busy || policyBusy || !site || (!policyKnown && !permitted) || (excluded() && !enabled && !permitted);
  renderPolicy();
}
function invalidateSite(): void {
  fileAnalysis.clear();
  site = undefined;
  targetResolved = false;
  revision++;
  policyRevision++; policyBusy = false; policyUnavailable();
  controls();
  siteStatus.textContent = 'Active tab changed. Reopen the popup for the new site.';
}
chrome.tabs.onActivated?.addListener(({ tabId }) => { if (!targetResolved || tabId !== initialTabId) invalidateSite(); });
chrome.tabs.onUpdated?.addListener((tabId, change) => {
  if ((initialTabId === tabId || (!targetResolved && initialTabId === undefined))
    && (change.url !== undefined || change.status === 'loading')) invalidateSite();
});
chrome.tabs.onRemoved?.addListener((tabId) => { if (initialTabId === tabId || (!targetResolved && initialTabId === undefined)) invalidateSite(); });
controls();
void readPolicy();
void (async () => {
  try {
    const target = await activeSite(true);
    if (busy || revision !== 0) return;
    site = target;
    targetResolved = true;
    if (knownFile) { fileAnalysis.setTarget(true); status.textContent = 'Select Analyze for this downloaded document only.'; }
    app.querySelector('[data-site-origin]')!.textContent = target?.origin ?? '';
    if (!target) { controls(); siteStatus.textContent = 'Site detection requires an HTTP(S) page; Chrome restricted pages are unavailable.'; return; }
    const response = await siteMessage(CLEARCHOICE_SITE_STATUS, target.origin);
    if (busy || revision !== 0) return;
    if (!await sameSite(target)) { invalidateSite(); return; }
    if (busy || revision !== 0) return;
    if (!response.ok) {
      workerUnavailable = true;
      try { permitted = await chrome.permissions.contains({ origins: [`${target.origin}/*`] }); }
      catch { permitted = false; }
      if (revision !== 0 || !await sameSite(target)) { invalidateSite(); return; }
      controls();
      siteStatus.textContent = response.error === 'revocation-unsafe'
        ? `Detection state is unsafe for ${target.origin}. Remove site access in Chrome settings before restarting the browser.`
        : permitted
        ? `Could not check detection for ${target.origin}, but browser site access remains. Use Disable or remove access in Chrome settings.`
        : 'Could not check site detection. Reopen the popup; check Chrome settings if site access remains.';
      return;
    }
    enabled = response.enabled;
    permitted = response.permitted;
    controls();
    siteStatus.textContent = response.enabled && !response.permitted
      ? 'Detection preference enabled; browser site access is absent. Use Disable to reset, then Enable.'
      : response.enabled
      ? `Detection enabled for ${target.origin}; browser access granted, not a completed scan.`
      : response.permitted ? 'Detection off; browser site access remains. Use Disable to remove it.'
        : 'Detection off; no browser site access.';
  } catch {
    if (revision !== 0) return;
    targetResolved = true;
    controls();
    siteStatus.textContent = 'Could not check this site. Reopen the popup.';
  }
})();

async function recoverEnable(target: { id: number; origin: string }, unsafe = false): Promise<void> {
  async function current(): Promise<boolean> {
    let matches = false;
    try { matches = await sameSite(target); } catch { /* Cannot verify the target. */ }
    if (site !== target || !matches) { invalidateSite(); return false; }
    return true;
  }
  if (!await current()) return;
  let access: boolean | undefined;
  try { access = await chrome.permissions.contains({ origins: [`${target.origin}/*`] }); }
  catch { /* Unknown browser access needs a settings remedy. */ }
  if (!await current()) return;
  const response = await siteMessage(CLEARCHOICE_SITE_STATUS, target.origin);
  if (!await current()) return;
  // Browser access alone cannot establish whether the independent enable completed.
  if (access !== undefined) permitted = access;
  if (access === true && response.ok && response.enabled && response.permitted && !unsafe) {
    enabled = true;
    workerUnavailable = false;
    siteStatus.textContent = `Detection enabled for ${target.origin}; browser access granted, not a completed scan.`;
    return;
  }
  workerUnavailable = true;
  siteStatus.textContent = unsafe || (!response.ok && response.error === 'revocation-unsafe')
    ? `Detection state is unsafe for ${target.origin}. Remove site access in Chrome settings before restarting the browser.`
    : `Could not enable detection with confirmation for ${target.origin}; enable completion is unknown. ${access === true
      ? 'browser site access remains; use Disable or remove access in Chrome settings.'
      : access === false ? 'Browser site access is currently absent. Reopen the popup to check detection.'
        : 'Browser site access could not be checked. Check or remove access in Chrome settings.'}`;
}

enableButton.addEventListener('click', () => {
  if (busy || !site || enableButton.disabled) return;
  const target = site;
  busy = true; revision++;
  controls();
  siteStatus.textContent = `Requesting access to ${target.origin}…`;
  // Synchronous send preserves Chrome's gesture for the worker's request call.
  let completion: Promise<unknown>;
  try { completion = chrome.runtime.sendMessage({ type: permitted ? CLEARCHOICE_SITE_ENABLE : CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION, origin: target.origin, tabId: target.id }); }
  catch { completion = Promise.reject(new Error('Enable request failed')); }
  void (async () => {
    try {
      const result = await completion;
      const response: SiteResponse = isSiteResponse(result) ? result : { ok: false, error: 'request-failed' };
      const matches = await sameSite(target);
      if (site !== target || !matches) {
        site = undefined;
        siteStatus.textContent = `Active tab changed after the enable request for ${target.origin}. Check this site's detection and access in Chrome settings.`;
        return;
      }
      if (!response.ok && response.error === 'permission-denied') { siteStatus.textContent = `Access denied for ${target.origin}; detection remains off.`; return; }
      if (!response.ok && response.error === 'operation-expired') { invalidateSite(); siteStatus.textContent = 'Enable request expired or the active tab changed. Reopen the popup to check detection.'; return; }
      if (!response.ok || !response.enabled || !response.permitted) {
        await recoverEnable(target, !response.ok && response.error === 'revocation-unsafe');
        return;
      }
      enabled = true;
      permitted = response.permitted;
      siteStatus.textContent = `Detection enabled for ${target.origin}; browser access granted, not a completed scan.`;
      controls();
    } catch { await recoverEnable(target); }
    finally { if (site === target && app!.isConnected) await readPolicy(); busy = false; controls(); }
  })();
});

disableButton.addEventListener('click', () => {
  if (busy || !site || disableButton.disabled) return;
  const target = site;
  busy = true; revision++;
  controls();
  siteStatus.textContent = `Disabling detection for ${target.origin}…`;
  void (async () => {
    try {
      const beforeRevoke = await sameSite(target);
      if (site !== target) return;
      if (!beforeRevoke) { site = undefined; siteStatus.textContent = 'Active tab changed. Reopen the popup; no site was changed.'; return; }
      const response = await siteMessage(CLEARCHOICE_SITE_REVOKE, target.origin);
      if (site !== target) return;
      if (response.ok) enabled = response.enabled;
      const beforeRemoval = await sameSite(target);
      if (site !== target) return;
      if (!beforeRemoval) {
        site = undefined;
        siteStatus.textContent = `Active tab changed after revoking ${target.origin}. Browser access may remain; remove it in Chrome settings.`;
        return;
      }
      // Removal is exact-site only; a broader Chrome site grant may survive this request.
      let removed = false;
      try { removed = await chrome.permissions.remove({ origins: [`${target.origin}/*`] }); }
      catch { /* Explicit status below, never claim browser access was removed. */ }
      const stillPermitted = await chrome.permissions.contains({ origins: [`${target.origin}/*`] });
      if (site !== target) return;
      // Revoking host access can redact tabs.Tab.url without any navigation event.
      // This is unknown visibility, NOT evidence that the origin still matches.
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (site !== target) return;
      const metadata = active?.id === target.id ? await chrome.tabs.get(target.id) : undefined;
      if (site !== target) return;
      const afterRemoval = metadata && originOf(metadata.url) === target.origin;
      const visibilityLost = active?.id === target.id && metadata?.url === undefined
        && metadata?.status === 'complete' && metadata.pendingUrl === undefined;
      if (!afterRemoval) {
        if (visibilityLost && response.ok && !response.enabled) {
          // Report only the already completed exact-origin operation. Do not turn
          // redacted metadata into current-target authority for any later action.
          permitted = stillPermitted;
          site = undefined; targetResolved = false; revision++;
          siteStatus.textContent = stillPermitted
            ? `Detection disabled; browser site access remains for ${target.origin}. Remove website access in Chrome settings if you no longer want it. Reopen the popup to check the current site.`
            : removed
            ? `Detection disabled and browser site access removed for ${target.origin}. Reopen the popup to check the current site.`
            : `Detection disabled for ${target.origin}; browser site access is currently absent. Reopen the popup to check the current site.`;
          void readPolicy();
          return;
        }
        invalidateSite(); return;
      }
      permitted = stillPermitted;
      // Confirmed application revocation is distinct from surviving Chrome access.
      if (!response.ok && !stillPermitted) {
        siteStatus.textContent = `Application revocation could not be confirmed for ${target.origin}; ${removed ? 'browser site access removed' : 'browser site access is currently absent'}. Reopen to check detection settings.`;
        return;
      }
      if (response.ok && !response.enabled && stillPermitted) {
        siteStatus.textContent = 'Detection disabled; browser site access remains. Remove website access in Chrome settings if you no longer want it.';
        return;
      }
      if (!response.ok || response.enabled || !removed || stillPermitted) {
        siteStatus.textContent = `Revocation incomplete for ${target.origin}. Remove site access in Chrome settings before restarting the browser; detection state and browser access may differ.`;
        return;
      }
      siteStatus.textContent = `Detection disabled and browser site access removed for ${target.origin}.`;
    } catch {
      if (site !== target) return;
      siteStatus.textContent = `Revocation could not be confirmed for ${target.origin}. Remove site access in Chrome settings before restarting the browser.`;
    } finally { if (site === target && app!.isConnected) await readPolicy(); busy = false; controls(); }
  })();
});

function findingStatus(count: number): string {
  if (count === 0) return 'No matching signals in inspected content. This is not a safety guarantee.';
  if (count === 1) return '1 possible signal found.';
  return `${count} possible signals found.`;
}

function analysisStatus(response: AnalyzeResponse): string {
  if (!response.ok) {
    if (response.error === 'local-file-unavailable') return 'Downloaded HTML requires explicit current-document approval. Reopen the toolbar popup and use the Downloaded HTML controls; Chrome file access alone is not approval.';
    if (response.error === 'restricted-page') return 'Chrome does not allow ClearChoice to analyze this page.';
    if (response.error === 'injection-failed') return 'ClearChoice could not analyze this tab. Reload it and try again.';
    return 'ClearChoice could not analyze this page. Reload and try again.';
  }
  if (response.status === 'unsupported-context') return 'This isn’t a supported checkout page. Open a checkout page to use Analyze.';
  return findingStatus(response.findingCount) + ('version' in response ? ` ${response.savedCount} saved; ${response.pageOnlyCount} page-only (not saved).` : '');
}

async function analyzeActiveTab(): Promise<AnalyzeResponse> {
  try {
    const response: unknown = await chrome.runtime.sendMessage({ type: CLEARCHOICE_ANALYZE, version: 2 });
    return isLiveAnalyzeResponse(response) ? response : { ok: false, error: 'request-failed' };
  } catch { return { ok: false, error: 'request-failed' }; }
}
async function restoreActiveTab() {
  try {
    const response: unknown = await chrome.runtime.sendMessage({ type: CLEARCHOICE_RESTORE });
    return isRestoreResponse(response) ? response : { ok: false as const, error: 'request-failed' as const };
  } catch { return { ok: false as const, error: 'request-failed' as const }; }
}

analyzeButton.addEventListener('click', async () => {
  if (analysisPending || busy || !analysisAllowed() || !app!.isConnected) return;
  if (knownFile) { fileAnalysis.analyze(); return; }
  const operationPolicy = policyRevision;
  analysisPending = true; analyzeButton.disabled = true; restoreButton.disabled = true;
  status.setAttribute('aria-busy', 'true');
  status.textContent = 'Analyzing this tab locally…';

  try {
    const response = await analyzeActiveTab();
    if (app!.isConnected && policyRevision === operationPolicy && analysisAllowed()) status.textContent = analysisStatus(response);
  } finally {
    analysisPending = false; controls();
    status.setAttribute('aria-busy', 'false');
    void review.refresh();
  }
});

restoreButton.addEventListener('click', async () => {
  if (busy || analysisPending || !analysisAllowed() || !app!.isConnected) return;
  const operationPolicy = policyRevision;
  analysisPending = true; restoreButton.disabled = true; analyzeButton.disabled = true;
  status.setAttribute('aria-busy', 'true');
  status.textContent = 'Restoring dismissed findings…';

  try {
    const response = await restoreActiveTab();
    if (!app!.isConnected || policyRevision !== operationPolicy || !analysisAllowed()) return;
    status.textContent = response.ok
      ? 'Dismissal is cleared. Analyze again to show findings.'
      : 'ClearChoice could not restore dismissed findings. Reload and try again.';
  } finally {
    analysisPending = false; controls();
    status.setAttribute('aria-busy', 'false');
  }
});
