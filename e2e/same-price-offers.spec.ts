import { expect, test } from 'playwright/test';
import { readFile } from 'node:fs/promises';
import { PackagedRuntime } from './packaged-runtime';
import { grantSyntheticOrigins, openPageTab, seedBetaTelemetry } from './test-helpers';

test('same-price distinct offers stay separate while linked warranty signals group into one offer card', async () => {
  test.setTimeout(60_000);
  const runtime = new PackagedRuntime();
  try {
    await runtime.start({ pregrant: false });
    await seedBetaTelemetry(runtime);
    await grantSyntheticOrigins(runtime, [runtime.a]);
    const fixture = await readFile('fixtures/same-price-distinct-offers.html', 'utf8');
    await runtime.context.route(`${runtime.a}/checkout/same-price`, route =>
      route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: fixture.replace('<title>Same-price offers and grouped add-on fixture</title>', `<title>${runtime.title}</title>`) }),
    );
    await runtime.page.goto(`${runtime.a}/checkout/same-price`);
    const popup = await runtime.popup();
    await openPageTab(popup);
    await popup.click('[data-action="analyze"]');
    await popup.wait(`document.querySelector('[data-analysis-status]').textContent.includes('possible signals found')`);
    await popup.close();

    const panel = runtime.page.locator('aside[data-clearchoice-panel]');
    await expect(panel).toHaveCount(1);
    const group = panel.locator('[data-offer-group]');
    await expect(group).toHaveCount(1);
    await expect(group.locator('h3').first()).toHaveText('One selected offer');
    await expect(group.locator('article')).toHaveCount(2);

    const cues = await panel.locator('.cc-cue').allTextContents();
    expect(cues.filter(text => text === '$19.99/mo')).toHaveLength(2);
    expect(cues).toContain('$9.99/mo');

    // Expand, Show on page, collapse to chip, reopen, dismiss, and restore.
    const firstDisclosure = panel.locator('[data-finding-disclosure]').first();
    await firstDisclosure.click();
    await expect(firstDisclosure).toHaveAttribute('aria-expanded', 'true');
    const showBtn = panel.locator('[data-show-on-page]').first();
    await showBtn.click();
    await expect(showBtn).toHaveText('Highlighted on page');

    await panel.locator('[data-clearchoice-collapse]').click();
    await expect(panel.locator('[data-clearchoice-open]')).toBeVisible();
    await panel.locator('[data-clearchoice-open]').click();
    await expect(firstDisclosure).toHaveAttribute('aria-expanded', 'true');

    await panel.locator('[data-clearchoice-dismiss]').click();
    await expect(panel).toHaveCount(0);
    const restorePopup = await runtime.popup();
    await openPageTab(restorePopup);
    await restorePopup.click('[data-action="restore"]');
    await restorePopup.wait(`document.querySelector('[data-analysis-status]').textContent === 'Dismissal cleared. Analyze again to show findings.'`);
    await restorePopup.click('[data-action="analyze"]');
    await restorePopup.wait(`document.querySelector('[data-analysis-status]').textContent.includes('possible signals found')`);
    await restorePopup.close();
    await expect(panel).toHaveCount(1);
  } finally {
    await runtime.stop();
  }
});
