import { expect, test } from 'playwright/test';
import { PackagedRuntime } from './packaged-runtime';
import { grantSyntheticOrigins, interceptBetaTelemetry } from './test-helpers';

const PII_LEAK_RE = /Jane|Doe|K9X4M|purple-tiger-42/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

test('fresh profile enforces beta onboarding consent gate and #533 structured-only summaries', async () => {
  test.setTimeout(90_000);
  const runtime = new PackagedRuntime();
  try {
    await runtime.start({ pregrant: false });
    await interceptBetaTelemetry(runtime.context);

    // 1. Fresh install has no accepted betaTelemetry record; popup stays locked.
    expect((await runtime.storage()).betaTelemetry).toBeUndefined();
    const lockedPopup = await runtime.popup();
    await lockedPopup.wait(`!document.querySelector('[data-action="accept-beta-consent"]').disabled`);
    const gateState = await lockedPopup.evaluate<{
      gateHidden: boolean;
      workspaceHidden: boolean;
      text: string;
    }>(`({
      gateHidden: document.querySelector('[data-beta-consent-gate]').hidden,
      workspaceHidden: document.querySelector('[data-popup-workspace]').hidden,
      text: document.querySelector('[data-beta-consent-gate]').textContent,
    })`);
    expect(gateState.gateHidden).toBe(false);
    expect(gateState.workspaceHidden).toBe(true);
    expect(gateState.text).toContain('1.1.1-beta.6');
    expect(gateState.text).toMatch(/timestamp/i);
    expect(gateState.text).toMatch(/error codes\/summaries/i);
    expect(gateState.text).toMatch(/sanitized/i);
    expect(gateState.text).toMatch(/No page data sent/i);
    expect(gateState.text).toMatch(/removed or made optional before public release/i);

    // 2. Clicking "Read full details" opens onboarding/index.html with full disclosure.
    const onboardingUrl = `chrome-extension://${runtime.extensionId}/onboarding/index.html`;
    const existingOnboarding = runtime.context.pages().find((page) => page.url() === onboardingUrl);
    const onboardingPromise = runtime.context.waitForEvent('page', {
      predicate: (page) => page.url() === onboardingUrl,
    });
    await lockedPopup.click('[data-action="open-onboarding"]');
    const onboarding = await onboardingPromise;
    await existingOnboarding?.close();
    await onboarding.waitForLoadState('domcontentloaded');
    await expect(onboarding.getByRole('heading', { name: 'Welcome to ClearChoice Beta' })).toBeVisible();
    const onboardingText = await onboarding.locator('[data-onboarding-consent]').textContent();
    expect(onboardingText).toContain('1.1.1-beta.6');
    expect(onboardingText).toMatch(/Event timestamp/i);
    expect(onboardingText).toMatch(/Error code (?:and|&) sanitized error summary/i);
    expect(onboardingText).toMatch(/Never sent/i);
    expect(onboardingText).toMatch(/Website URLs or (?:store )?domains/i);

    // 3. Accepting consent persists betaTelemetry, transitions onboarding to ready, and unlocks popup.
    const acceptButton = onboarding.getByRole('button', { name: 'Enable Beta Telemetry & Continue' });
    await expect(acceptButton).toBeEnabled();
    await acceptButton.click();
    await expect(onboarding.locator('[data-onboarding-ready]')).toBeVisible();
    await expect(onboarding.locator('[data-onboarding-consent]')).toBeHidden();
    await expect(onboarding.getByRole('heading', { name: /Beta telemetry enabled/i })).toBeVisible();

    const storedConsent = (await runtime.storage()).betaTelemetry as Record<string, unknown>;
    expect(storedConsent).toMatchObject({
      version: 1,
      build: '1.1.1-beta.6',
      accepted: true,
    });
    expect(typeof storedConsent.acceptedAt).toBe('string');
    expect(INSTANT_RE.test(storedConsent.acceptedAt as string)).toBe(true);
    expect(typeof storedConsent.installId).toBe('string');
    expect(UUID_RE.test(storedConsent.installId as string)).toBe(true);
    // Opening the onboarding tab dismisses the native toolbar popup automatically in Chrome.
    await lockedPopup.close().catch((error: unknown) => {
      if (!/No session with given id|No target with given id|Target closed/i.test(String(error))) throw error;
    });
    await onboarding.close();

    const unlockedPopup = await runtime.popup();
    await unlockedPopup.wait(`document.querySelector('[data-beta-consent-gate]').hidden === true && document.querySelector('[data-popup-workspace]').hidden === false`);
    const tabs = await unlockedPopup.evaluate<string[]>(`[...document.querySelectorAll('[role="tab"]')].map(el => el.id)`);
    expect(tabs).toEqual(['tab-page', 'tab-review', 'tab-subscriptions', 'tab-settings']);
    await unlockedPopup.close();

    // 4. #533 end-to-end check: structured-only summary in overlay + storage, zero raw PII/tokens, live highlight.
    await grantSyntheticOrigins(runtime, [runtime.a]);
    await interceptBetaTelemetry(runtime.context);
    await runtime.context.route(`${runtime.a}/checkout/privacy-533`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html lang="en"><head><title>${runtime.title}</title></head><body><main><h1>Checkout</h1><aside>Order total: $19.99</aside><p id="pii-renewal">Your order for Jane Doe (code K9X4M / purple-tiger-42) renews at $19.99/mo</p><button type="button">Place order</button></main></body></html>`,
      }),
    );
    await runtime.page.goto(`${runtime.a}/checkout/privacy-533`);

    const analyzePopup = await runtime.popup();
    await analyzePopup.click('[data-action="analyze"]');
    await analyzePopup.wait(`document.querySelector('[data-analysis-status]').textContent.includes('1')`);
    await analyzePopup.close();

    const panel = runtime.page.locator('aside[data-clearchoice-panel]');
    await expect(panel).toHaveCount(1);
    const collapsedShadowText = await panel.evaluate((el) => el.shadowRoot?.textContent ?? '');
    expect(collapsedShadowText).not.toMatch(PII_LEAK_RE);
    const disclosure = panel.locator('[data-finding-disclosure]').first();
    await disclosure.click();
    await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    const expandedShadowText = await panel.evaluate((el) => el.shadowRoot?.textContent ?? '');
    expect(expandedShadowText).toContain('Recurring charge detected ($19.99 per month).');
    expect(expandedShadowText).not.toMatch(PII_LEAK_RE);

    const storageAfterScan = await runtime.storage();
    const history = storageAfterScan.reviewHistory as { screenedExcerpt: string; kind: string; reason: string }[];
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      kind: 'recurring-charge',
      reason: 'price-cadence',
      screenedExcerpt: 'Recurring charge detected ($19.99 per month).',
    });
    expect(JSON.stringify(storageAfterScan)).not.toMatch(PII_LEAK_RE);

    const showButton = panel.locator('[data-show-on-page]').first();
    await showButton.click();
    await expect(showButton).toHaveText('Highlighted on page');

    const outline = runtime.page.locator('[data-clearchoice-source-outline]');
    await expect(outline).toHaveCount(1);
    const targetBox = await runtime.page.locator('#pii-renewal').boundingBox();
    const outlineBox = await outline.boundingBox();
    expect(targetBox).not.toBeNull();
    expect(outlineBox).not.toBeNull();
    expect(Math.abs((outlineBox!.x + 3) - targetBox!.x)).toBeLessThanOrEqual(2);
    expect(Math.abs((outlineBox!.y + 3) - targetBox!.y)).toBeLessThanOrEqual(2);
  } finally {
    await runtime.stop();
  }
});
