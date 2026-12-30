/// <reference types="node" />
/// <reference types="chrome" />
import { expect, test } from 'playwright/test';
import { createServer, type Server } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PackagedRuntime } from './packaged-runtime';
import { authority, siteAuthority } from './consent-authority';
import { openPageTab, seedBetaTelemetry } from './test-helpers';

test('ordinary HTTP auto analysis requires exact-origin app approval despite browser capability', async () => {
  test.setTimeout(90000);
  const runtime = new PackagedRuntime();
  const servers: Server[] = [];
  try {
    await runtime.start({ pregrant: false });
    await seedBetaTelemetry(runtime);
    const origins: string[] = [];
    for (let index = 0; index < 2; index++) {
      const server = createServer((request, response) => {
        const route = request.url;
        const known = route === '/checkout/clean' || route === '/checkout/recurring';
        response.writeHead(known ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        response.end(known ? `<!doctype html><html lang="en"><head><title>${runtime.title}</title></head><body><main><h1>Checkout</h1><aside>Order total: $15.00</aside>${route === '/checkout/recurring' ? '<p>Your subscription renews automatically at $12.00 per month until canceled.</p>' : '<p>One-time purchase. No recurring charges.</p>'}<button type="button">Place order</button></main></body></html>` : '');
      });
      servers.push(server);
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing owned HTTP listener');
      origins.push(`http://checkout-a.test:${address.port}`);
    }
    await runtime.context.close();
    runtime.sessions = [];
    // Synthetic browser capability only. No application grant/history is seeded,
    // and this does not attest to a human toolbar click or Chrome consent dialog.
    const preferencesPath = join(runtime.profile, 'Default', 'Preferences');
    const preferences = JSON.parse(await readFile(preferencesPath, 'utf8'));
    const entry = Object.values(preferences.extensions.settings).find((value) =>
      (value as { path?: string }).path === runtime.extension) as {
        active_permissions: { explicit_host: string[] }; granted_permissions: { explicit_host: string[] };
      } | undefined;
    if (!entry) throw new Error('Installed probe extension missing');
    for (const permission of [entry.active_permissions, entry.granted_permissions]) {
      permission.explicit_host = [...new Set([...permission.explicit_host, ...origins.map((origin) => origin + '/*')])];
    }
    await writeFile(preferencesPath, JSON.stringify(preferences));
    [runtime.a, runtime.b] = origins;
    await runtime.launch();
    await runtime.page.goto(runtime.a + '/checkout/recurring');
    expect(await runtime.page.evaluate(() => typeof crypto.subtle)).toBe('undefined');
    expect(await runtime.worker.evaluate(async (values) => Promise.all(values.map((origin) =>
      chrome.permissions.contains({ origins: [origin + '/*'] }))), origins)).toEqual([true, true]);
    expect((await runtime.permissions()).scripts).toEqual([]);
    expect((await runtime.storage()).reviewHistory ?? []).toEqual([]);
    expect(await runtime.page.locator('[data-clearchoice-panel]').count()).toBe(0);

    const popup = await runtime.popup();
    await openPageTab(popup);
    await popup.wait(`!document.querySelector('[data-action="site-toggle"]').disabled`);
    await popup.click('[data-action="site-toggle"]');
    await popup.wait(`document.querySelector('[data-site-status]').textContent.startsWith('On for supported')`);
    expect(authority(await runtime.storage())).toEqual(siteAuthority(runtime.a, true));
    await popup.close();
    await expect(runtime.page.locator('[data-clearchoice-panel] article').first()).toBeVisible();
    await expect.poll(async () => ((await runtime.storage()).reviewHistory as { origin: string }[] ?? [])
      .filter((finding) => finding.origin === runtime.a).length).toBeGreaterThan(0);
    expect((await runtime.permissions()).scripts.map((script) => script.matches)).toEqual([[runtime.a + '/*']]);
    const accepted = (await runtime.storage()).reviewHistory;

    await runtime.page.goto(runtime.b + '/checkout/recurring');
    expect(await runtime.page.locator('[data-clearchoice-panel]').count()).toBe(0);
    expect((await runtime.storage()).reviewHistory).toEqual(accepted);
    expect(authority(await runtime.storage()).sites[runtime.b]).toBeUndefined();
    expect(authority(await runtime.storage()).grants[runtime.b]).toBeUndefined();

    await runtime.page.goto(runtime.a + '/checkout/recurring');
    await expect(runtime.page.locator('[data-clearchoice-panel] article').first()).toBeVisible();
    await runtime.page.reload();
    await expect(runtime.page.locator('[data-clearchoice-panel] article').first()).toBeVisible();
    const disable = await runtime.popup();
    await openPageTab(disable);
    await disable.wait(`!document.querySelector('[data-action="site-toggle"]').disabled`);
    await disable.click('[data-action="site-toggle"]');
    await expect.poll(async () => authority(await runtime.storage())).toEqual(siteAuthority(runtime.a, false));
    expect((await runtime.permissions()).scripts).toEqual([]);
    await disable.close();
    const revokedHistory = (await runtime.storage()).reviewHistory;
    await runtime.page.reload();
    expect(await runtime.page.locator('[data-clearchoice-panel]').count()).toBe(0);
    expect((await runtime.storage()).reviewHistory).toEqual(revokedHistory);
  } finally {
    try { await runtime.stop(); }
    finally {
      await Promise.all(servers.map((server) => new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
        server.closeAllConnections();
      })));
    }
  }
});
