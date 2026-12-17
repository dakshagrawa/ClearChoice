/// <reference types="node" />
/// <reference types="chrome" />
import { expect, test } from 'playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PackagedRuntime } from './packaged-runtime';
import { authority, emptyAuthority, siteAuthority } from './consent-authority';
import { openSettings } from './test-helpers';

test('synthetic broad browser capability stays separate from exact-site approval across popup reopen and revoke', async () => {
  test.setTimeout(90000);
  const runtime = new PackagedRuntime();
  const broad = ['http://*/*', 'https://*/*'];
  try {
    await runtime.start({ pregrant: false });
    await runtime.context.close();
    runtime.sessions = [];
    // Disposable isolated-profile capability fixture, NOT native/human consent.
    // No application state, registrations, responses or Chrome APIs are stubbed.
    const path = join(runtime.profile, 'Default', 'Preferences');
    const preferences = JSON.parse(await readFile(path, 'utf8'));
    const entry = Object.values(preferences.extensions.settings).find(value =>
      (value as { path?: string }).path === runtime.extension) as {
        active_permissions: { explicit_host: string[] }; granted_permissions: { explicit_host: string[] };
      } | undefined;
    if (!entry) throw new Error('Owned test extension installation missing');
    for (const permission of [entry.active_permissions, entry.granted_permissions]) permission.explicit_host = [...broad];
    await writeFile(path, JSON.stringify(preferences));
    await runtime.launch();
    await runtime.page.goto(runtime.a + '/checkout/recurring');
    expect(await runtime.worker.evaluate(patterns => chrome.permissions.contains({ origins: patterns }), broad)).toBe(true);
    expect((await runtime.permissions()).scripts).toEqual([]);
    expect(await runtime.page.locator('[data-clearchoice-panel]').count()).toBe(0);

    const initial = await runtime.popup();
    await initial.wait(`document.querySelector('[data-browser-access-status]').textContent.includes('is available')`);
    expect(await initial.evaluate(`document.querySelector('[data-action="browser-access"]').disabled`)).toBe(true);
    await initial.wait(`document.querySelector('[data-site-status]').textContent.startsWith('Detection off;')`);
    const before = await runtime.storage();
    expect(before.reviewHistory ?? []).toEqual([]);
    expect(authority(before)).toEqual(emptyAuthority());
    await initial.close();

    const reopened = await runtime.popup();
    await reopened.wait(`document.querySelector('[data-browser-access-status]').textContent.includes('is available')`);
    expect(await runtime.storage()).toEqual(before);
    await openSettings(reopened);
    await reopened.click('[data-action="site-enable"]');
    await reopened.wait(`document.querySelector('[data-site-status]').textContent.startsWith('Detection enabled for')`);
    expect(authority(await runtime.storage())).toEqual(siteAuthority(runtime.a, true));
    await reopened.close();
    await expect(runtime.page.locator('[data-clearchoice-panel] article').first()).toBeVisible();
    await expect.poll(async () => ((await runtime.storage()).reviewHistory ?? []).length).toBeGreaterThan(0);
    expect((await runtime.permissions()).scripts.map(script => script.matches)).toEqual([[runtime.a + '/*']]);
    const accepted = (await runtime.storage()).reviewHistory;

    await runtime.page.goto(runtime.b + '/checkout/recurring');
    expect(await runtime.page.locator('[data-clearchoice-panel]').count()).toBe(0);
    const other = await runtime.popup();
    await other.wait(`document.querySelector('[data-site-status]').textContent.startsWith('Detection off;')`);
    await other.wait(`document.querySelector('[data-browser-access-status]').textContent.includes('is available')`);
    expect(authority(await runtime.storage()).sites[runtime.b]).toBeUndefined();
    expect(authority(await runtime.storage()).grants[runtime.b]).toBeUndefined();
    expect((await runtime.storage()).reviewHistory).toEqual(accepted);
    await other.close();

    await runtime.page.goto(runtime.a + '/checkout/recurring');
    await expect(runtime.page.locator('[data-clearchoice-panel] article').first()).toBeVisible();
    const off = await runtime.popup();
    await openSettings(off);
    await off.click('[data-action="site-disable"]');
    await off.wait(`document.querySelector('[data-site-status]').textContent.includes('browser site access remains')`);
    expect(authority(await runtime.storage())).toEqual(siteAuthority(runtime.a, false));
    expect((await runtime.permissions()).scripts).toEqual([]);
    expect(await runtime.worker.evaluate(patterns => chrome.permissions.contains({ origins: patterns }), broad)).toBe(true);
    await off.close();
    const revoked = await runtime.storage();
    await runtime.restart();
    expect(await runtime.storage()).toEqual(revoked);
    await runtime.page.goto(runtime.a + '/checkout/recurring');
    const after = await runtime.popup();
    await after.wait(`document.querySelector('[data-site-status]').textContent.startsWith('Detection off;')`);
    await after.wait(`document.querySelector('[data-browser-access-status]').textContent.includes('is available')`);
    expect((await runtime.permissions()).scripts).toEqual([]);
    expect(await runtime.page.locator('[data-clearchoice-panel]').count()).toBe(0);
    expect(await runtime.storage()).toEqual(revoked);
    await after.close();
  } finally { await runtime.stop(); }
});
