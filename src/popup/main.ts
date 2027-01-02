import { mountReview } from './review';
import { mountFileAnalysis } from './file-session';
import { mountSubscriptions } from './subscriptions';
import { buildFeedbackUrl, parseFeedbackClientInfo } from './feedback-link';
import { BETA_BUILD_ID } from '../shared/beta-telemetry-config';
import { CLEARCHOICE_MARK_SVG } from '../shared/brand';
import type { AnalyzeResponse, SiteResponse, PolicyRequest } from '../shared/messages';
import {
  CLEARCHOICE_ANALYZE,
  CLEARCHOICE_RESTORE,
  CLEARCHOICE_SITE_STATUS,
  CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION,
  CLEARCHOICE_SITE_REVOKE,
  CLEARCHOICE_BROWSER_ACCESS_STATUS,
  CLEARCHOICE_BROWSER_ACCESS_REQUEST,
  CLEARCHOICE_SITE_ENABLE,
  CLEARCHOICE_POLICY_GET,
  CLEARCHOICE_POLICY_SET,
  CLEARCHOICE_BETA_CONSENT_GET,
  CLEARCHOICE_BETA_CONSENT_ACCEPT,
  CLEARCHOICE_TELEMETRY_FEEDBACK_OPENED,
  POPUP_SESSION_PORT,
  isLiveAnalyzeResponse,
  isRestoreResponse,
  isSiteResponse,
  isBrowserAccessResponse,
  isPolicyResponse,
} from '../shared/messages';
import { isGrantOrigin } from '../shared/storage';
import type { ConsentPolicy } from '../shared/consent-policy';

const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('ClearChoice popup root is missing.');

// Keep the MV3 service worker warm while the popup is open (read-only ping).
try {
  const sessionPort = chrome.runtime.connect?.({ name: POPUP_SESSION_PORT });
  const sendPing = () => { try { sessionPort?.postMessage?.({ type: 'ping' }); } catch { /* ignore */ } };
  sendPing();
  const heartbeat = window.setInterval(sendPing, 20_000);
  window.addEventListener('pagehide', () => {
    window.clearInterval(heartbeat);
    try { sessionPort?.disconnect(); } catch { /* ignore */ }
  });
} catch { /* Non-fatal if worker/connect mock is unavailable. */ }

type TabId = 'page' | 'review' | 'subscriptions' | 'settings';

app.innerHTML = `
  <div class="cc-shell">
    <header class="popup-header">
      <div class="cc-brand">
        ${CLEARCHOICE_MARK_SVG}
        <h1>ClearChoice</h1>
      </div>
      <div class="cc-header-right">
        <span class="cc-global-pill" data-global-pill data-state="unset">Checking…</span>
        <button type="button" class="cc-header-feedback" data-action="open-feedback" aria-label="Send feedback">Feedback</button>
      </div>
    </header>

    <section class="cc-consent-gate" data-beta-consent-gate aria-labelledby="beta-consent-heading">
      <div class="cc-card">
        <h2 id="beta-consent-heading">Beta telemetry required</h2>
        <p class="cc-callout">
          Anonymous crash and aggregate usage telemetry (including event timestamps and sanitized error codes/summaries) is required for this beta build (<span data-beta-build></span>) only. It will be removed or made optional before public release.
        </p>
        <p class="cc-muted">
          No page data sent — ClearChoice never sends website URLs, domains, page text, prices, saved subscriptions, or personal or payment info.
        </p>
        <p class="cc-callout cc-callout-error" data-beta-consent-error role="alert" hidden></p>
        <div class="cc-actions-stack">
          <button type="button" class="cc-btn-primary cc-btn-full" data-action="accept-beta-consent" disabled>Enable Beta Telemetry &amp; Continue</button>
          <button type="button" class="cc-btn-ghost cc-btn-full" data-action="open-onboarding">Read full details</button>
        </div>
        <p class="cc-muted" data-beta-consent-status role="status" aria-live="polite">Checking setup status…</p>
      </div>
    </section>

    <div class="cc-workspace" data-popup-workspace hidden>
    <div class="cc-tabs" role="tablist" aria-label="ClearChoice views">
      <button type="button" class="cc-tab" role="tab" id="tab-page" aria-controls="panel-page" aria-selected="true" data-tab="page">This page</button>
      <button type="button" class="cc-tab" role="tab" id="tab-review" aria-controls="panel-review" aria-selected="false" tabindex="-1" data-tab="review">Review <span class="cc-tab-badge" data-review-badge hidden>0</span></button>
      <button type="button" class="cc-tab" role="tab" id="tab-subscriptions" aria-controls="panel-subscriptions" aria-selected="false" tabindex="-1" data-tab="subscriptions">Saved</button>
      <button type="button" class="cc-tab" role="tab" id="tab-settings" aria-controls="panel-settings" aria-selected="false" tabindex="-1" data-tab="settings">Settings</button>
    </div>

    <main>
      <div id="panel-page" class="cc-tabpanel" role="tabpanel" aria-labelledby="tab-page">
        <div data-file-mount></div>

        <section class="cc-card" aria-label="Current site detection">
          <div class="cc-card-head">
            <div class="cc-site-meta">
              <span class="cc-eyebrow">Automatic detection</span>
              <span class="cc-origin" data-site-origin></span>
            </div>
            <button type="button" role="switch" aria-checked="false" class="cc-switch" data-action="site-toggle" aria-label="Automatic detection for this site" disabled>
              <span class="cc-switch-track" aria-hidden="true"><span class="cc-switch-thumb"></span></span>
              <span data-switch-label>Off</span>
            </button>
          </div>
          <p class="cc-muted" data-site-status role="status" aria-live="polite">Checking this site…</p>
          <p class="cc-callout cc-callout-error" data-browser-error role="status" aria-live="polite" hidden></p>
          <div class="cc-btn-row" data-site-secondary-actions>
            <button type="button" data-action="site-enable" aria-label="Enable detection for this site" hidden disabled>Enable</button>
            <button type="button" data-action="site-disable" aria-label="Remove Chrome site access" class="cc-btn-ghost" hidden disabled>Remove access</button>
            <button type="button" data-action="resume-global" class="cc-btn-primary" hidden disabled>Resume ClearChoice</button>
          </div>
        </section>

        <section class="cc-card" aria-label="Manual analysis">
          <div class="cc-actions-stack">
            <button type="button" data-action="analyze" class="cc-btn-primary cc-btn-full">Analyze this page</button>
            <p class="cc-status-line" data-analysis-status role="status" aria-live="polite">Analyze this tab locally.</p>
            <p class="cc-callout" data-critical-status data-policy-status role="status" aria-live="polite">Checking analysis settings…</p>
          </div>
          <div class="cc-btn-row">
            <button type="button" data-action="restore" class="cc-btn-ghost">Restore dismissed findings</button>
          </div>
        </section>

        <button type="button" class="cc-nudge" data-action="open-review" hidden>
          <span data-nudge-text>0 observations need review</span>
          <span aria-hidden="true">→</span>
        </button>
      </div>

      <div id="panel-review" class="cc-tabpanel" role="tabpanel" aria-labelledby="tab-review" hidden>
        <div data-review-mount></div>
      </div>

      <div id="panel-subscriptions" class="cc-tabpanel" role="tabpanel" aria-labelledby="tab-subscriptions" hidden>
        <div data-subscriptions-mount></div>
      </div>

      <div id="panel-settings" class="cc-tabpanel" role="tabpanel" aria-labelledby="tab-settings" hidden>
        <section class="cc-card policy-settings" aria-label="Global protection">
          <h2>Global protection</h2>
          <div class="cc-segmented" role="group" aria-label="Global protection state">
            <button type="button" data-action="policy-on" aria-pressed="false" disabled>On</button>
            <button type="button" data-action="policy-off" aria-pressed="false" disabled>Paused</button>
          </div>
          <p class="cc-muted">Paused stops all automatic and manual analysis. Saved history and subscriptions remain available. Turning On preserves site exclusions.</p>
          <p class="cc-muted" data-policy-site role="status" aria-live="polite"></p>
        </section>

        <section class="cc-card" aria-label="Future sites">
          <h2>Future sites</h2>
          <label class="policy-opt-in">
            <input type="checkbox" data-policy-future disabled>
            <span>Approve future browser-permitted sites automatically</span>
          </label>
          <p class="cc-muted">Ask per site is the default. Chrome access alone is never ClearChoice consent. Returning to ask per site does not remove already approved sites.</p>
        </section>

        <section class="cc-card" aria-label="History retention">
          <h2>History retention</h2>
          <div data-retention-mount></div>
        </section>

        <section class="cc-card" aria-label="Advanced access">
          <details data-secondary-settings class="cc-card-disclosure">
            <summary>Chrome website access &amp; troubleshooting</summary>
            <div class="cc-details-body">
              <p>Chrome website access is separate from ClearChoice site approval. Granting it does not approve any site for automatic detection.</p>
              <p class="cc-status-line" data-browser-access-status role="status" aria-live="polite">Checking Chrome website access…</p>
              <div class="cc-btn-row">
                <button type="button" data-action="browser-access" disabled>Allow website access once</button>
              </div>
              <details>
                <summary>About website access</summary>
                <div class="cc-details-body">
                  <p>Optional one-time Chrome permission request for HTTP and HTTPS websites only. Permission stays until removed in Chrome settings; “once” describes setup, not a temporary grant.</p>
                </div>
              </details>
              <details>
                <summary>About site detection</summary>
                <div class="cc-details-body">
                  <p>Optional detection on supported English checkout pages only. Observations stay local; panels appear only after findings are accepted. Enabling a site does not confirm a completed scan.</p>
                </div>
              </details>
            </div>
          </details>
        </section>
        <section class="cc-card" aria-label="Beta feedback">
          <h2>Beta feedback</h2>
          <p class="cc-muted">Report a bug or share feedback in a new tab. Only build version, coarse OS, Chrome version, local counts, and policy state are attached — never website URLs or page text.</p>
          <div class="cc-btn-row">
            <button type="button" data-action="open-feedback" class="cc-btn-ghost">Send feedback / Report bug</button>
          </div>
        </section>
      </div>
    </main>
    </div>

    <footer class="cc-footer-scope">
      <span class="cc-footer-text">Beta build · Anonymous crash/usage telemetry · No page data sent</span>
    </footer>
  </div>
`;

const tabButtons = Array.from(app.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
const tabPanels: Record<TabId, HTMLElement> = {
  page: app.querySelector<HTMLElement>('#panel-page')!,
  review: app.querySelector<HTMLElement>('#panel-review')!,
  subscriptions: app.querySelector<HTMLElement>('#panel-subscriptions')!,
  settings: app.querySelector<HTMLElement>('#panel-settings')!,
};

function selectTab(id: TabId, focusTab = false): void {
  for (const btn of tabButtons) {
    const selected = btn.dataset.tab === id;
    btn.setAttribute('aria-selected', String(selected));
    btn.tabIndex = selected ? 0 : -1;
    if (selected && focusTab) btn.focus();
  }
  (Object.keys(tabPanels) as TabId[]).forEach((key) => {
    tabPanels[key].hidden = key !== id;
  });
}

for (const btn of tabButtons) {
  btn.addEventListener('click', () => selectTab(btn.dataset.tab as TabId));
  btn.addEventListener('keydown', (event) => {
    const index = tabButtons.indexOf(btn);
    let nextIndex = -1;
    if (event.key.localeCompare('ArrowRight') === 0) nextIndex = (index + 1) % tabButtons.length;
    else if (event.key.localeCompare('ArrowLeft') === 0) nextIndex = (index - 1 + tabButtons.length) % tabButtons.length;
    else if (event.key.localeCompare('Home') === 0) nextIndex = 0;
    else if (event.key.localeCompare('End') === 0) nextIndex = tabButtons.length - 1;
    if (nextIndex >= 0) {
      event.preventDefault();
      selectTab(tabButtons[nextIndex].dataset.tab as TabId, true);
    }
  });
}

const reviewBadge = app.querySelector<HTMLElement>('[data-review-badge]')!;
const reviewNudge = app.querySelector<HTMLButtonElement>('[data-action="open-review"]')!;
const reviewNudgeText = app.querySelector<HTMLElement>('[data-nudge-text]')!;
reviewNudge.addEventListener('click', () => selectTab('review', true));

const subscriptionsRoot = app.querySelector<HTMLElement>('[data-subscriptions-mount]')!;
const reviewRoot = app.querySelector<HTMLElement>('[data-review-mount]')!;
const retentionRoot = app.querySelector<HTMLElement>('[data-retention-mount]')!;

const subscriptions = mountSubscriptions(subscriptionsRoot, {
  onRestoreControl(control) {
    if (reviewRoot.contains(control)) selectTab('review');
  },
});
const review = mountReview(
  reviewRoot,
  (item, control) => {
    selectTab('subscriptions');
    subscriptions.reviewAsSubscription(item, control);
  },
  subscriptions.invalidateSuggestion,
  {
    retentionRoot,
    onCountsChange(needsReviewCount, total) {
      latestReviewCount = total;
      reviewBadge.hidden = needsReviewCount === 0;
      reviewBadge.textContent = String(needsReviewCount);
      reviewNudge.hidden = needsReviewCount === 0;
      reviewNudgeText.textContent = `${needsReviewCount} observation${needsReviewCount === 1 ? '' : 's'} ${needsReviewCount === 1 ? 'needs' : 'need'} review`;
    },
  },
);

const consentGate = app.querySelector<HTMLElement>('[data-beta-consent-gate]')!;
const workspace = app.querySelector<HTMLElement>('[data-popup-workspace]')!;
const acceptConsentButton = app.querySelector<HTMLButtonElement>('[data-action="accept-beta-consent"]')!;
const openOnboardingButton = app.querySelector<HTMLButtonElement>('[data-action="open-onboarding"]')!;
const consentStatus = app.querySelector<HTMLElement>('[data-beta-consent-status]')!;
const consentError = app.querySelector<HTMLElement>('[data-beta-consent-error]')!;
const feedbackButtons = Array.from(app.querySelectorAll<HTMLButtonElement>('[data-action="open-feedback"]'));
app.querySelector<HTMLElement>('[data-beta-build]')!.textContent = BETA_BUILD_ID;

const analyzeButton = app.querySelector<HTMLButtonElement>('[data-action="analyze"]')!;
const restoreButton = app.querySelector<HTMLButtonElement>('[data-action="restore"]')!;
const status = app.querySelector<HTMLParagraphElement>('[data-analysis-status]')!;
const siteToggle = app.querySelector<HTMLButtonElement>('[data-action="site-toggle"]')!;
const switchLabel = app.querySelector<HTMLElement>('[data-switch-label]')!;
const siteOrigin = app.querySelector<HTMLElement>('[data-site-origin]')!;
const siteStatus = app.querySelector<HTMLParagraphElement>('[data-site-status]')!;
const enableButton = app.querySelector<HTMLButtonElement>('[data-action="site-enable"]')!;
const disableButton = app.querySelector<HTMLButtonElement>('[data-action="site-disable"]')!;
const resumeGlobalButton = app.querySelector<HTMLButtonElement>('[data-action="resume-global"]')!;
const globalPill = app.querySelector<HTMLElement>('[data-global-pill]')!;
const policyStatus = app.querySelector<HTMLElement>('[data-policy-status]')!;
const policySite = app.querySelector<HTMLElement>('[data-policy-site]')!;
const policyOn = app.querySelector<HTMLButtonElement>('[data-action="policy-on"]')!;
const policyOff = app.querySelector<HTMLButtonElement>('[data-action="policy-off"]')!;
const policyFuture = app.querySelector<HTMLInputElement>('[data-policy-future]')!;
const browserAccessButton = app.querySelector<HTMLButtonElement>('[data-action="browser-access"]')!;
const browserAccessStatus = app.querySelector<HTMLElement>('[data-browser-access-status]')!;
const browserError = app.querySelector<HTMLElement>('[data-browser-error]')!;
const secondarySettings = app.querySelector<HTMLDetailsElement>('[data-secondary-settings]')!;

const fileAnalysis = mountFileAnalysis(app.querySelector<HTMLElement>('[data-file-mount]')!, () => analysisAllowed());

let betaConsentAllowed = false;
let betaConsentBusy = false;
let latestReviewCount = 0;
let site: { id: number; origin: string } | undefined;
let targetResolved = false;
let knownFile = false;
let initialTabId: number | undefined;
let busy = false;
let analysisPending = false;
let revision = 0;
let enabled = false;
let permitted = false;
let workerUnavailable = false;
let policy: ConsentPolicy | undefined;
let policyKnown = false;
let policyBusy = false;
let policyRevision = 0;
let browserAccessPending = false;
let browserAccessRevision = 0;

function policyCurrent(token: number): boolean { return app!.isConnected && token === policyRevision; }
function excluded(): boolean {
  const decision = site && policy?.sites[site.origin]?.decision;
  return decision === 'exclude' || decision === 'legacy-blocked';
}
function analysisAllowed(): boolean {
  return betaConsentAllowed && targetResolved && policyKnown && !policyBusy && policy?.global !== 'off' && !excluded();
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function unlockBetaConsent(focusTab: boolean): void {
  betaConsentAllowed = true;
  consentError.textContent = '';
  consentError.hidden = true;
  consentGate.hidden = true;
  workspace.hidden = false;
  controls();
  if (focusTab) tabButtons[0]?.focus();
}

async function readBetaConsent(): Promise<void> {
  try {
    const response: unknown = await chrome.runtime.sendMessage({
      type: CLEARCHOICE_BETA_CONSENT_GET,
      version: 1,
    });
    if (!app!.isConnected) return;
    if (
      !isPlainRecord(response)
      || response.ok !== true
      || typeof response.enabled !== 'boolean'
      || typeof response.accepted !== 'boolean'
      || typeof response.build !== 'string'
    ) {
      throw new Error('Invalid consent response');
    }
    if (!response.enabled || (response.accepted && response.build === BETA_BUILD_ID)) {
      unlockBetaConsent(false);
      return;
    }
    consentError.textContent = '';
    consentError.hidden = true;
    acceptConsentButton.disabled = false;
    consentStatus.textContent = 'Enable beta telemetry to unlock ClearChoice for this build.';
  } catch {
    if (!app!.isConnected) return;
    acceptConsentButton.disabled = false;
    consentStatus.textContent = 'ClearChoice remains locked until consent is saved.';
    consentError.textContent = 'Could not verify beta telemetry consent. Try again or read full details.';
    consentError.hidden = false;
  }
}

acceptConsentButton.addEventListener('click', () => {
  if (betaConsentBusy || acceptConsentButton.disabled || !app!.isConnected) return;
  betaConsentBusy = true;
  consentError.textContent = '';
  consentError.hidden = true;
  acceptConsentButton.disabled = true;
  acceptConsentButton.setAttribute('aria-busy', 'true');
  consentStatus.textContent = 'Saving your preference…';
  void (async () => {
    try {
      const response: unknown = await chrome.runtime.sendMessage({
        type: CLEARCHOICE_BETA_CONSENT_ACCEPT,
        version: 1,
      });
      if (!app!.isConnected) return;
      if (
        !isPlainRecord(response)
        || response.ok !== true
        || response.accepted !== true
        || response.build !== BETA_BUILD_ID
      ) {
        throw new Error('Consent accept rejected');
      }
      unlockBetaConsent(true);
    } catch {
      if (!app!.isConnected) return;
      acceptConsentButton.disabled = false;
      consentStatus.textContent = 'ClearChoice remains locked until consent is saved.';
      consentError.textContent = 'Could not save your consent choice. Please try again.';
      consentError.hidden = false;
    } finally {
      betaConsentBusy = false;
      acceptConsentButton.setAttribute('aria-busy', 'false');
    }
  })();
});

openOnboardingButton.addEventListener('click', () => {
  try {
    const url = chrome.runtime.getURL('onboarding/index.html');
    void Promise.resolve(chrome.tabs?.create?.({ url })).catch(() => undefined);
  } catch { /* Non-fatal if tabs API is unavailable. */ }
});

function openFeedback(): void {
  const client = parseFeedbackClientInfo(
    typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string'
      ? navigator.userAgent
      : '',
  );
  const url = buildFeedbackUrl({
    version: BETA_BUILD_ID,
    os: client.os,
    chrome: client.chrome,
    reviewCount: latestReviewCount,
    savedCount: subscriptionsRoot.querySelectorAll('[data-subscription-list] > article.cc-item-card').length,
    globalPolicy: policyKnown && policy ? policy.global : 'unknown',
  });
  try {
    void Promise.resolve(chrome.tabs?.create?.({ url })).catch(() => undefined);
  } catch { /* Non-fatal if tabs API is unavailable. */ }
  try {
    void Promise.resolve(
      chrome.runtime.sendMessage({
        type: CLEARCHOICE_TELEMETRY_FEEDBACK_OPENED,
        version: 1,
      }),
    ).catch(() => undefined);
  } catch { /* Non-fatal if worker is unavailable. */ }
}

for (const feedbackButton of feedbackButtons) {
  feedbackButton.addEventListener('click', openFeedback);
}

function renderPolicy(): void {
  const isOn = policyKnown && policy?.global === 'on';
  const isOff = policyKnown && policy?.global === 'off';
  globalPill.dataset.state = isOff ? 'off' : isOn ? 'on' : 'unset';
  globalPill.textContent = !policyKnown ? 'Unavailable' : isOff ? 'Paused' : isOn ? 'Active' : 'Setup';

  policyOn.disabled = policyBusy || busy || isOn;
  policyOff.disabled = policyBusy || busy || isOff;
  policyOn.setAttribute('aria-pressed', String(isOn));
  policyOff.setAttribute('aria-pressed', String(isOff));
  resumeGlobalButton.hidden = !isOff;
  resumeGlobalButton.disabled = policyBusy || busy;

  policyFuture.checked = policy?.futureSites === 'approve';
  policyFuture.disabled = policyBusy || busy || !policyKnown || !isOn;

  const decision = site && policy?.sites[site.origin]?.decision;
  policySite.textContent = !policyKnown
    ? 'Site approval is unavailable until settings can be confirmed.'
    : decision === 'exclude'
      ? 'This site is excluded from analysis. Turn on automatic detection to approve it again.'
      : decision === 'legacy-blocked'
        ? 'Previous setup was incomplete. Turn on automatic detection to try again.'
        : '';
}

function policyUnavailable(unsafe = false): void {
  policyKnown = false;
  policyStatus.hidden = false;
  policyStatus.className = 'cc-callout cc-callout-error';
  policyStatus.textContent = unsafe
    ? 'Could not confirm Global Off. Remove website access in Chrome settings before restarting.'
    : 'Analysis settings unavailable. Analysis is paused until settings can be confirmed.';
  status.hidden = false;
  if (status.textContent?.startsWith('ClearChoice is paused')) {
    status.textContent = 'Analysis settings unavailable.';
  }
}

function publishPolicy(value: ConsentPolicy): void {
  policy = value;
  policyKnown = true;
  if (value.global === 'off') {
    policyStatus.hidden = false;
    policyStatus.className = 'cc-callout';
    policyStatus.textContent = 'ClearChoice is paused. Turn protection On to analyze pages.';
    status.hidden = true;
    status.textContent = 'ClearChoice is paused.';
  } else {
    policyStatus.hidden = true;
    status.hidden = false;
    policyStatus.textContent = value.global === 'unset'
      ? 'Ask per site by default.'
      : `Global On — ${value.futureSites === 'approve' ? 'future browser-permitted sites approved automatically' : 'ask per site'}.`;
    if (status.textContent?.startsWith('ClearChoice is paused') || status.textContent === 'Analysis settings unavailable.') {
      status.textContent = 'Analyze this tab locally.';
    }
  }
}

async function readPolicy(): Promise<void> {
  const token = ++policyRevision;
  try {
    const result: unknown = await chrome.runtime.sendMessage({ type: CLEARCHOICE_POLICY_GET, version: 1 });
    if (!policyCurrent(token)) return;
    if (isPolicyResponse(result) && 'policy' in result) publishPolicy(result.policy);
    else policyUnavailable(isPolicyResponse(result) && 'error' in result && result.error === 'revocation-unsafe');
  } catch {
    if (policyCurrent(token)) policyUnavailable();
  }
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
  policyBusy = true;
  controls();
  policyStatus.hidden = false;
  policyStatus.className = 'cc-muted';
  policyStatus.textContent = 'Saving analysis settings…';
  void (async () => {
    try {
      const ack: unknown = await chrome.runtime.sendMessage(request);
      if (!policyCurrent(token)) return;
      if (!await current() || !policyCurrent(token)) return;
      if (!isPolicyResponse(ack) || !('policy' in ack)) {
        policyUnavailable(isPolicyResponse(ack) && 'error' in ack && ack.error === 'revocation-unsafe');
        return;
      }
      const readback: unknown = await chrome.runtime.sendMessage({ type: CLEARCHOICE_POLICY_GET, version: 1 });
      if (!policyCurrent(token)) return;
      if (!await current() || !policyCurrent(token)) return;
      if (!isPolicyResponse(readback) || !('policy' in readback)
        || JSON.stringify(readback.policy) !== JSON.stringify(ack.policy)
        || ('global' in request && readback.policy.global !== request.global)
        || ('futureSites' in request && readback.policy.futureSites !== request.futureSites)) {
        policyUnavailable(isPolicyResponse(readback) && 'error' in readback && readback.error === 'revocation-unsafe');
        return;
      }
      publishPolicy(readback.policy);
    } catch {
      if (policyCurrent(token)) policyUnavailable();
    } finally {
      if (policyCurrent(token)) { policyBusy = false; controls(); }
    }
  })();
}

policyOn.addEventListener('click', () => { if (!policyOn.disabled) changePolicy({ type: CLEARCHOICE_POLICY_SET, version: 1, global: 'on' }); });
policyOff.addEventListener('click', () => { if (!policyOff.disabled) changePolicy({ type: CLEARCHOICE_POLICY_SET, version: 1, global: 'off' }); });
resumeGlobalButton.addEventListener('click', () => { if (!resumeGlobalButton.disabled) changePolicy({ type: CLEARCHOICE_POLICY_SET, version: 1, global: 'on' }); });
policyFuture.addEventListener('change', () => changePolicy({ type: CLEARCHOICE_POLICY_SET, version: 1, futureSites: policyFuture.checked ? 'approve' : 'ask' }));

function showBrowserAccess(value: unknown): void {
  const access = isBrowserAccessResponse(value) ? value.permitted : null;
  browserAccessButton.disabled = browserAccessPending || access === true;
  browserAccessStatus.textContent = access === true
    ? 'Chrome HTTP(S) website access is granted. Site approval is still controlled separately.'
    : access === false
      ? 'Chrome HTTP(S) website access is not fully granted. Enable per site above or grant access once here.'
      : 'Chrome website access could not be checked. Check Chrome settings.';
  browserError.textContent = access === null ? browserAccessStatus.textContent : '';
  browserError.hidden = access !== null;
}

void (async () => {
  const initial = browserAccessRevision;
  let result: unknown;
  try { result = await chrome.runtime.sendMessage({ type: CLEARCHOICE_BROWSER_ACCESS_STATUS }); } catch { /* Unknown */ }
  if (initial === browserAccessRevision) showBrowserAccess(result);
})();

browserAccessButton.addEventListener('click', () => {
  if (browserAccessPending || browserAccessButton.disabled) return;
  browserAccessPending = true;
  browserAccessRevision++;
  browserAccessButton.disabled = true;
  browserAccessStatus.textContent = 'Waiting for Chrome permission…';
  // Synchronous send preserves Chrome's user gesture turn for the worker.
  let completion: Promise<unknown>;
  try { completion = chrome.runtime.sendMessage({ type: CLEARCHOICE_BROWSER_ACCESS_REQUEST }); }
  catch { completion = Promise.reject(new Error('Request failed')); }
  void (async () => {
    let result: unknown;
    try { result = await completion; } catch { /* Worker still owns completion. */ }
    browserAccessPending = false;
    showBrowserAccess(result);
    if (site && !busy) {
      const target = site;
      const currentRevision = revision;
      try {
        const response = await siteMessage(CLEARCHOICE_SITE_STATUS, target.origin);
        if (site !== target || revision !== currentRevision || busy || !response.ok) return;
        const matches = await sameSite(target);
        if (matches && site === target && revision === currentRevision && !busy) {
          permitted = response.permitted;
          controls();
        }
      } catch { /* Ignore closed/restricted tab. */ }
    }
  })();
});

function originOf(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  try { const origin = new URL(url).origin; return isGrantOrigin(origin) ? origin : undefined; }
  catch { return undefined; }
}

async function activeSite(initial = false): Promise<{ id: number; origin: string } | undefined> {
  let [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).then((tabs) => tabs.map(({ id }) => ({ id })));
  if (!tab && chrome.tabs.query) {
    [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).then((tabs) => tabs.map(({ id }) => ({ id })));
  }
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
  } catch {
    return { ok: false, error: 'request-failed' };
  }
}

function controls(): void {
  const card = app!.querySelector('[aria-label="Current site detection"]')!;
  card.setAttribute('aria-busy', String(busy));

  const effectiveOn = enabled && permitted && !excluded() && policy?.global !== 'off';
  siteToggle.setAttribute('aria-checked', String(effectiveOn));
  switchLabel.textContent = busy ? 'Saving…' : effectiveOn ? 'On' : 'Off';

  const canEnable = betaConsentAllowed && !busy && !policyBusy && policyKnown && policy?.global !== 'off' && !!site && !workerUnavailable && (!enabled || excluded());
  const canDisable = !busy && !policyBusy && !!site && (policyKnown || permitted) && !(excluded() && !enabled && !permitted);

  enableButton.disabled = !canEnable;
  disableButton.disabled = !canDisable;

  // Toggle is interactive whenever either enabling or disabling is permitted.
  siteToggle.disabled = effectiveOn ? !canDisable : !canEnable;

  // Show Remove access when browser access remains while detection is off or unsafe.
  const showRemoveAccess = !!site && !effectiveOn && permitted;
  disableButton.hidden = !showRemoveAccess;

  analyzeButton.disabled = busy || analysisPending || !analysisAllowed();
  restoreButton.disabled = knownFile || busy || analysisPending || !analysisAllowed();
  fileAnalysis.update();
  renderPolicy();
}

function invalidateSite(): void {
  fileAnalysis.clear();
  site = undefined;
  targetResolved = false;
  revision++;
  policyRevision++;
  policyBusy = false;
  policyUnavailable();
  controls();
  siteOrigin.textContent = '';
  siteStatus.textContent = 'Active tab changed. Reopen ClearChoice for the new page.';
}

chrome.tabs.onActivated?.addListener(({ tabId }) => { if (!targetResolved || tabId !== initialTabId) invalidateSite(); });
chrome.tabs.onUpdated?.addListener((tabId, change) => {
  if (!(initialTabId === tabId || (!targetResolved && initialTabId === undefined))) return;
  if (change.status === 'loading') { invalidateSite(); return; }
  if (change.url !== undefined) {
    // Match worker behavior: preserve an in-flight Enable across a same-origin URL reveal.
    if (busy && site && originOf(change.url) === site.origin) return;
    invalidateSite();
  }
});
chrome.tabs.onRemoved?.addListener((tabId) => { if (initialTabId === tabId || (!targetResolved && initialTabId === undefined)) invalidateSite(); });

controls();
void readBetaConsent();
void readPolicy();

void (async () => {
  try {
    const target = await activeSite(true);
    if (busy || revision !== 0) return;
    site = target;
    targetResolved = true;
    if (knownFile) {
      fileAnalysis.setTarget(true);
      siteOrigin.textContent = 'Downloaded HTML file';
      status.textContent = 'Select Analyze this page to check this document locally.';
      siteStatus.textContent = 'Automatic detection is not available for local files.';
      controls();
      return;
    }
    siteOrigin.textContent = target?.origin ?? 'Unsupported page';
    if (!target) {
      controls();
      siteStatus.textContent = 'Automatic detection works on standard HTTP(S) web pages.';
      return;
    }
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
        ? `Detection state is unsafe for ${target.origin}. Remove site access in Chrome settings before restarting.`
        : permitted
          ? `Could not check detection for ${target.origin}, but Chrome site access remains. Use Remove access or Chrome settings.`
          : 'Could not check site detection. Reopen ClearChoice to retry.';
      return;
    }
    enabled = response.enabled;
    permitted = response.permitted;
    controls();
    siteStatus.textContent = response.enabled && !response.permitted
      ? 'Detection preference is saved, but Chrome access was removed. Turn On again to re-authorize.'
      : response.enabled
        ? 'On for supported English checkout pages on this site.'
        : response.permitted
          ? 'Off. Chrome access remains — turn On to enable or use Remove access.'
          : 'Off. Turn On to allow ClearChoice on this site.';
  } catch {
    if (revision !== 0) return;
    targetResolved = true;
    controls();
    siteStatus.textContent = 'Could not check this site. Reopen ClearChoice.';
  }
})();

async function recoverEnable(target: { id: number; origin: string }, unsafe = false): Promise<void> {
  async function current(): Promise<boolean> {
    let matches = false;
    try { matches = await sameSite(target); } catch { /* Cannot verify target. */ }
    if (site !== target || !matches) { invalidateSite(); return false; }
    return true;
  }
  if (!await current()) return;
  let access: boolean | undefined;
  try { access = await chrome.permissions.contains({ origins: [`${target.origin}/*`] }); }
  catch { /* Unknown */ }
  if (!await current()) return;
  const response = await siteMessage(CLEARCHOICE_SITE_STATUS, target.origin);
  if (!await current()) return;
  if (access !== undefined) permitted = access;
  if (access === true && response.ok && response.enabled && response.permitted && !unsafe) {
    enabled = true;
    workerUnavailable = false;
    siteStatus.textContent = 'On for supported English checkout pages on this site.';
    return;
  }
  workerUnavailable = true;
  siteStatus.textContent = unsafe || (!response.ok && response.error === 'revocation-unsafe')
    ? `Detection state is unsafe for ${target.origin}. Remove site access in Chrome settings before restarting.`
    : `Could not confirm activation for ${target.origin}. ${access === true
      ? 'Chrome access remains; use Remove access or reopen to retry.'
      : access === false ? 'Chrome site access is absent. Reopen ClearChoice to retry.'
        : 'Chrome access could not be checked. Check Chrome settings.'}`;
}

function triggerEnable(): void {
  if (busy || !site || enableButton.disabled) return;
  const target = site;
  busy = true;
  revision++;
  controls();
  siteStatus.textContent = permitted ? `Enabling detection for ${target.origin}…` : 'Waiting for Chrome permission prompt…';
  // Synchronous send preserves Chrome's user gesture for permissions.request().
  let completion: Promise<unknown>;
  try {
    completion = chrome.runtime.sendMessage({
      type: permitted ? CLEARCHOICE_SITE_ENABLE : CLEARCHOICE_SITE_ENABLE_WITH_PERMISSION,
      origin: target.origin,
      tabId: target.id,
    });
  } catch {
    completion = Promise.reject(new Error('Enable request failed'));
  }
  void (async () => {
    try {
      const result = await completion;
      const response: SiteResponse = isSiteResponse(result) ? result : { ok: false, error: 'request-failed' };
      const matches = await sameSite(target);
      if (site !== target || !matches) {
        site = undefined;
        siteStatus.textContent = `Active tab changed after enabling ${target.origin}. Check site status in ClearChoice.`;
        return;
      }
      if (!response.ok && response.error === 'permission-denied') {
        siteStatus.textContent = 'Permission denied. Detection remains off — you can turn it On anytime.';
        return;
      }
      if (!response.ok && response.error === 'operation-expired') {
        invalidateSite();
        siteStatus.textContent = 'Enable request expired or the tab changed. Reopen ClearChoice to check status.';
        return;
      }
      if (!response.ok || !response.enabled || !response.permitted) {
        await recoverEnable(target, !response.ok && response.error === 'revocation-unsafe');
        return;
      }
      enabled = true;
      permitted = response.permitted;
      siteStatus.textContent = 'On for supported English checkout pages on this site.';
      controls();
    } catch {
      await recoverEnable(target);
    } finally {
      if (site === target && app!.isConnected) await readPolicy();
      busy = false;
      controls();
    }
  })();
}

function triggerDisable(): void {
  if (busy || !site || disableButton.disabled) return;
  const target = site;
  busy = true;
  revision++;
  controls();
  siteStatus.textContent = `Turning off detection for ${target.origin}…`;
  void (async () => {
    try {
      const beforeRevoke = await sameSite(target);
      if (site !== target) return;
      if (!beforeRevoke) { site = undefined; siteStatus.textContent = 'Active tab changed. No site was changed.'; return; }
      const response = await siteMessage(CLEARCHOICE_SITE_REVOKE, target.origin);
      if (site !== target) return;
      if (response.ok) enabled = response.enabled;
      const beforeRemoval = await sameSite(target);
      if (site !== target) return;
      if (!beforeRemoval) {
        site = undefined;
        siteStatus.textContent = `Active tab changed after revoking ${target.origin}. Chrome access may remain.`;
        return;
      }
      let removed = false;
      try { removed = await chrome.permissions.remove({ origins: [`${target.origin}/*`] }); }
      catch { /* Handled below */ }
      const stillPermitted = await chrome.permissions.contains({ origins: [`${target.origin}/*`] });
      if (site !== target) return;
      let [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!active) [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (site !== target) return;
      const metadata = active?.id === target.id ? await chrome.tabs.get(target.id) : undefined;
      if (site !== target) return;
      const afterRemoval = metadata && originOf(metadata.url) === target.origin;
      const visibilityLost = active?.id === target.id && metadata?.url === undefined
        && metadata?.status === 'complete' && metadata.pendingUrl === undefined;
      if (!afterRemoval) {
        if (visibilityLost && response.ok && !response.enabled) {
          permitted = stillPermitted;
          site = undefined;
          targetResolved = false;
          revision++;
          siteStatus.textContent = stillPermitted
            ? 'Detection disabled; Chrome site access remains. Remove it in Chrome settings if desired.'
            : removed
              ? 'Detection disabled and Chrome site access removed. Reopen ClearChoice to check the current page.'
              : 'Detection disabled; Chrome site access is absent. Reopen ClearChoice to check the current page.';
          void readPolicy();
          return;
        }
        invalidateSite();
        return;
      }
      permitted = stillPermitted;
      if (!response.ok && !stillPermitted) {
        siteStatus.textContent = `Revocation could not be confirmed for ${target.origin}; Chrome access is ${removed ? 'removed' : 'absent'}. Reopen to check.`;
        return;
      }
      if (response.ok && !response.enabled && stillPermitted) {
        siteStatus.textContent = 'Detection disabled. Broader Chrome site access remains — remove it in Chrome settings if desired.';
        return;
      }
      if (!response.ok || response.enabled || !removed || stillPermitted) {
        siteStatus.textContent = `Revocation incomplete for ${target.origin}. Remove site access in Chrome settings before restarting.`;
        return;
      }
      siteStatus.textContent = 'Off. Detection disabled and Chrome site access removed.';
    } catch {
      if (site !== target) return;
      siteStatus.textContent = `Revocation could not be confirmed for ${target.origin}. Remove site access in Chrome settings before restarting.`;
    } finally {
      if (site === target && app!.isConnected) await readPolicy();
      busy = false;
      controls();
    }
  })();
}

enableButton.addEventListener('click', triggerEnable);
disableButton.addEventListener('click', triggerDisable);
siteToggle.addEventListener('click', () => {
  if (siteToggle.disabled) return;
  const effectiveOn = enabled && permitted && !excluded() && policy?.global !== 'off';
  if (effectiveOn) triggerDisable();
  else triggerEnable();
});

function findingStatus(count: number): string {
  if (count === 0) return 'No matching signals found. Not a safety guarantee.';
  if (count === 1) return '1 possible signal found.';
  return `${count} possible signals found.`;
}

function analysisStatus(response: AnalyzeResponse): string {
  if (!response.ok) {
    if (response.error === 'local-file-unavailable') return 'Downloaded HTML requires the local-file Analyze flow. Chrome file access alone is not approval.';
    if (response.error === 'restricted-page') return 'Chrome does not allow ClearChoice to analyze this page. For local HTML files, turn on “Allow access to file URLs” in Chrome extension details.';
    if (response.error === 'injection-failed') return 'Could not analyze this tab. Reload it and try again.';
    return 'Could not analyze this page. Reload and try again.';
  }
  if (response.status === 'unsupported-context') return 'Not a supported checkout page. Open a checkout page to analyze.';
  return findingStatus(response.findingCount) + ('version' in response ? ` ${response.savedCount} saved · ${response.pageOnlyCount} page-only.` : '');
}

async function analyzeActiveTab(): Promise<AnalyzeResponse> {
  try {
    const response: unknown = await chrome.runtime.sendMessage({ type: CLEARCHOICE_ANALYZE, version: 2 });
    return isLiveAnalyzeResponse(response) ? response : { ok: false, error: 'request-failed' };
  } catch {
    return { ok: false, error: 'request-failed' };
  }
}

async function restoreActiveTab() {
  try {
    const response: unknown = await chrome.runtime.sendMessage({ type: CLEARCHOICE_RESTORE });
    return isRestoreResponse(response) ? response : { ok: false as const, error: 'request-failed' as const };
  } catch {
    return { ok: false as const, error: 'request-failed' as const };
  }
}

analyzeButton.addEventListener('click', async () => {
  if (analysisPending || busy || !analysisAllowed() || !app!.isConnected) return;
  if (knownFile) { fileAnalysis.analyze(); return; }
  const operationPolicy = policyRevision;
  analysisPending = true;
  analyzeButton.disabled = true;
  restoreButton.disabled = true;
  status.setAttribute('aria-busy', 'true');
  status.textContent = 'Analyzing this tab locally…';
  try {
    const response = await analyzeActiveTab();
    if (app!.isConnected && policyRevision === operationPolicy && analysisAllowed()) status.textContent = analysisStatus(response);
  } finally {
    analysisPending = false;
    controls();
    status.setAttribute('aria-busy', 'false');
    void review.refresh();
  }
});

restoreButton.addEventListener('click', async () => {
  if (busy || analysisPending || !analysisAllowed() || !app!.isConnected) return;
  const operationPolicy = policyRevision;
  analysisPending = true;
  restoreButton.disabled = true;
  analyzeButton.disabled = true;
  status.setAttribute('aria-busy', 'true');
  status.textContent = 'Restoring dismissed findings…';
  try {
    const response = await restoreActiveTab();
    if (!app!.isConnected || policyRevision !== operationPolicy || !analysisAllowed()) return;
    status.textContent = response.ok
      ? 'Dismissal cleared. Analyze again to show findings.'
      : 'Could not restore dismissed findings. Reload and try again.';
  } finally {
    analysisPending = false;
    controls();
    status.setAttribute('aria-busy', 'false');
  }
});

// Keep existing focus-reveal support wired on all <details> inside the popup.
void secondarySettings;
