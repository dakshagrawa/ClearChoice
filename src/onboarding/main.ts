import { BETA_BUILD_ID } from '../shared/beta-telemetry-config';
import { CLEARCHOICE_MARK_SVG } from '../shared/brand';
import {
  CLEARCHOICE_BETA_CONSENT_ACCEPT,
  CLEARCHOICE_BETA_CONSENT_GET,
} from '../shared/messages';

const app = document.querySelector<HTMLElement>('#app');
if (!app) throw new Error('ClearChoice onboarding root is missing.');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isConsentGetOk(value: unknown): value is {
  ok: true;
  enabled: boolean;
  accepted: boolean;
  build: string;
} {
  return isRecord(value)
    && value.ok === true
    && typeof value.enabled === 'boolean'
    && typeof value.accepted === 'boolean'
    && typeof value.build === 'string';
}

function isConsentAcceptOk(value: unknown): value is {
  ok: true;
  accepted: true;
  build: string;
} {
  return isRecord(value)
    && value.ok === true
    && value.accepted === true
    && value.build === BETA_BUILD_ID;
}

app.innerHTML = `
  <main class="cc-page">
    <div class="cc-card">
      <header class="cc-header">
        <div class="cc-brand">
          ${CLEARCHOICE_MARK_SVG}
          <h1>Welcome to ClearChoice Beta</h1>
        </div>
        <span class="cc-build-pill" data-build-badge></span>
      </header>

      <section class="cc-section" data-onboarding-consent aria-labelledby="consent-heading">
        <h2 id="consent-heading">One-time beta telemetry consent</h2>
        <p class="cc-lead">
          Anonymous crash and aggregate usage telemetry is required for this beta testing build (<span data-build-inline></span>) only. It will be removed or made optional before any public Chrome Web Store release.
        </p>

        <div class="cc-grid">
          <div class="cc-panel">
            <h2>What is sent</h2>
            <ul>
              <li>Event type (for example: scan, site toggle, worker error, feedback opened)</li>
              <li>Event timestamp</li>
              <li>Build version (<span data-build-list></span>)</li>
              <li>Coarse OS family (for example: Windows, macOS, Linux, ChromeOS)</li>
              <li>Chrome major version number</li>
              <li>Random anonymous install ID</li>
              <li>Finding count (number only)</li>
              <li>Error code and sanitized error summary on worker errors (up to 120 characters, with URLs, paths, emails, quotes, and sensitive tokens stripped)</li>
            </ul>
          </div>
          <div class="cc-panel">
            <h2>What is never sent</h2>
            <ul>
              <li>Website URLs or domains</li>
              <li>Page text or checkout excerpts</li>
              <li>Prices or billing details</li>
              <li>Saved subscriptions or review history</li>
              <li>Personal or payment information</li>
            </ul>
          </div>
        </div>

        <p class="cc-callout-error" data-onboarding-error role="alert" hidden></p>

        <div class="cc-actions">
          <button type="button" data-action="accept-beta-consent" disabled>Enable Beta Telemetry &amp; Continue</button>
          <p class="cc-muted" data-onboarding-status role="status" aria-live="polite">Checking setup status…</p>
        </div>
      </section>

      <section class="cc-section" data-onboarding-ready aria-labelledby="ready-heading" hidden>
        <div class="cc-ready-banner">
          <h2 id="ready-heading" tabindex="-1" data-ready-heading>Beta telemetry enabled — you&rsquo;re ready</h2>
          <p data-ready-summary>ClearChoice Beta is unlocked for this build.</p>
        </div>
        <p>
          To get started, pin ClearChoice in Chrome&rsquo;s toolbar and open it from the toolbar icon or press <kbd class="cc-kbd">Ctrl+Shift+Y</kbd>.
        </p>
        <p class="cc-muted">
          You can close this tab whenever you&rsquo;re ready.
        </p>
      </section>

      <footer class="cc-footer">
        Beta build · Anonymous crash/usage telemetry · No page data sent
      </footer>
    </div>
  </main>
`;

app.querySelector<HTMLElement>('[data-build-badge]')!.textContent = `Build ${BETA_BUILD_ID}`;
app.querySelector<HTMLElement>('[data-build-inline]')!.textContent = BETA_BUILD_ID;
app.querySelector<HTMLElement>('[data-build-list]')!.textContent = BETA_BUILD_ID;

const consentSection = app.querySelector<HTMLElement>('[data-onboarding-consent]')!;
const readySection = app.querySelector<HTMLElement>('[data-onboarding-ready]')!;
const readyHeading = app.querySelector<HTMLElement>('[data-ready-heading]')!;
const readySummary = app.querySelector<HTMLElement>('[data-ready-summary]')!;
const acceptButton = app.querySelector<HTMLButtonElement>('[data-action="accept-beta-consent"]')!;
const statusLine = app.querySelector<HTMLElement>('[data-onboarding-status]')!;
const errorBox = app.querySelector<HTMLElement>('[data-onboarding-error]')!;

let busy = false;

function showError(message: string): void {
  errorBox.textContent = message;
  errorBox.hidden = false;
}

function clearError(): void {
  errorBox.textContent = '';
  errorBox.hidden = true;
}

function showReady(disabledBuild: boolean, focusHeading: boolean): void {
  clearError();
  consentSection.hidden = true;
  readySection.hidden = false;
  if (disabledBuild) {
    readyHeading.textContent = 'ClearChoice Beta is ready';
    readySummary.textContent = 'Beta telemetry is disabled in this build. You can use ClearChoice right away.';
  } else {
    readyHeading.textContent = "Beta telemetry enabled — you're ready";
    readySummary.textContent = `Anonymous crash and usage telemetry is enabled for build ${BETA_BUILD_ID} only.`;
  }
  if (focusHeading) readyHeading.focus();
}

async function checkInitialConsent(): Promise<void> {
  try {
    const response: unknown = await chrome.runtime.sendMessage({
      type: CLEARCHOICE_BETA_CONSENT_GET,
      version: 1,
    });
    if (!app!.isConnected) return;
    if (!isConsentGetOk(response)) {
      throw new Error('Invalid consent status');
    }
    if (!response.enabled) {
      showReady(true, false);
      return;
    }
    if (response.accepted && response.build === BETA_BUILD_ID) {
      showReady(false, false);
      return;
    }
    clearError();
    acceptButton.disabled = false;
    statusLine.textContent = 'Click above to enable anonymous beta telemetry and unlock ClearChoice.';
  } catch {
    if (!app!.isConnected) return;
    acceptButton.disabled = false;
    statusLine.textContent = 'ClearChoice remains locked until consent is saved.';
    showError('Could not verify beta telemetry setup status. Click the button above to try saving again.');
  }
}

acceptButton.addEventListener('click', () => {
  if (busy || acceptButton.disabled || !app!.isConnected) return;
  busy = true;
  clearError();
  acceptButton.disabled = true;
  acceptButton.setAttribute('aria-busy', 'true');
  statusLine.textContent = 'Saving your preference…';
  void (async () => {
    try {
      const response: unknown = await chrome.runtime.sendMessage({
        type: CLEARCHOICE_BETA_CONSENT_ACCEPT,
        version: 1,
      });
      if (!app!.isConnected) return;
      if (!isConsentAcceptOk(response)) {
        throw new Error('Consent accept rejected');
      }
      showReady(false, true);
    } catch {
      if (!app!.isConnected) return;
      acceptButton.disabled = false;
      statusLine.textContent = 'ClearChoice remains locked until consent is saved.';
      showError('Could not save your consent choice. Please try again.');
    } finally {
      busy = false;
      acceptButton.setAttribute('aria-busy', 'false');
    }
  })();
});

void checkInitialConsent();
