/// <reference types="node" />
/// <reference types="chrome" />
import { expect, test } from 'playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PackagedRuntime } from './packaged-runtime';
import { authority, emptyAuthority } from './consent-authority';
import { openPageTab, openSettings, seedBetaTelemetry } from './test-helpers';

test('native explicit future-site policy enrolls unseen sites and preserves Off/exclusions across restart (synthetic Chrome capability, NOT consent QA)', async () => {
  test.setTimeout(120_000);
  const runtime = new PackagedRuntime();
  const broad = ['http://*/*', 'https://*/*'];
  try {
    await runtime.start({ pregrant: false });
    await seedBetaTelemetry(runtime);
    await runtime.context.close();
    runtime.sessions = [];
    // Synthetic browser capability only; application consent comes exclusively
    // from the genuine packaged popup controls below, never seeded storage.
    const preferencesPath = join(runtime.profile, 'Default', 'Preferences');
    const preferences = JSON.parse(await readFile(preferencesPath, 'utf8'));
    const entry = Object.values(preferences.extensions.settings).find(value =>
      (value as { path?: string }).path === runtime.extension) as {
        active_permissions: { explicit_host: string[] }; granted_permissions: { explicit_host: string[] };
      } | undefined;
    if (!entry) throw new Error('Owned extension installation missing');
    for (const permission of [entry.active_permissions, entry.granted_permissions]) permission.explicit_host = [...broad];
    await writeFile(preferencesPath, JSON.stringify(preferences));
    await runtime.launch();
    await runtime.page.goto(runtime.a + '/checkout/recurring');
    expect(authority(await runtime.storage())).toEqual(emptyAuthority());
    expect((await runtime.permissions()).scripts).toEqual([]);
    expect(await runtime.page.locator('[data-clearchoice-panel]').count()).toBe(0);

    const setup = await runtime.popup();
    await setup.wait(`document.querySelector('[data-policy-status]').textContent.includes('Ask per site')`);
    await openSettings(setup);
    await setup.click('[data-action="policy-on"]');
    await setup.wait(`document.querySelector('[data-policy-status]').textContent.startsWith('Global On')`);
    const on = authority(await runtime.storage());
    expect(on.global).toBe('on');
    expect(on.futureSites).toBe('ask');
    expect(on.sites).toEqual({});
    expect(on.grants).toEqual({});
    await setup.click('[data-policy-future]');
    await setup.wait(`document.querySelector('[data-policy-status]').textContent.includes('approved automatically')`);
    expect(authority(await runtime.storage()).futureSites).toBe('approve');
    await setup.close();

    // No site Enable, Analyze or popup opening on the previously unseen B.
    await runtime.page.goto(runtime.b + '/checkout/recurring');
    await expect(runtime.page.locator('[data-clearchoice-panel] article').first()).toBeVisible();
    await expect.poll(async () => authority(await runtime.storage()).grants[runtime.b]?.enabled).toBe(true);
    await expect.poll(async () => ((await runtime.storage()).reviewHistory ?? [])
      .some((finding: { origin: string }) => finding.origin === runtime.b)).toBe(true);

    const exclude = await runtime.popup();
    await openPageTab(exclude);
    await exclude.wait(`!document.querySelector('[data-action="site-toggle"]').disabled`);
    await exclude.click('[data-action="site-toggle"]');
    await exclude.wait(`document.querySelector('[data-site-status]').textContent.includes('Detection disabled')`);
    expect(authority(await runtime.storage()).sites[runtime.b]?.decision).toBe('exclude');
    expect(authority(await runtime.storage()).grants[runtime.b]?.enabled).toBe(false);
    expect(await runtime.worker.evaluate(patterns => chrome.permissions.contains({ origins: patterns }), broad)).toBe(true);
    await exclude.close();
    await runtime.page.reload();
    expect(await runtime.page.locator('[data-clearchoice-panel]').count()).toBe(0);

    const pause = await runtime.popup();
    await openSettings(pause);
    await pause.click('[data-action="policy-off"]');
    await pause.wait(`document.querySelector('[data-policy-status]').textContent.includes('paused')`);
    expect(await pause.evaluate(`document.querySelector('[data-action="analyze"]').disabled`)).toBe(true);
    expect(await pause.evaluate(`document.querySelector('[data-action="site-enable"]').disabled`)).toBe(true);
    const off = authority(await runtime.storage());
    expect(off.global).toBe('off');
    expect(off.futureSites).toBe('approve');
    expect(off.sites[runtime.b]?.decision).toBe('exclude');
    const pausedHistory = (await runtime.storage()).reviewHistory;
    await pause.close();
    await runtime.page.goto(runtime.a + '/checkout/recurring');
    expect(await runtime.page.locator('[data-clearchoice-panel]').count()).toBe(0);
    expect((await runtime.permissions()).scripts).toEqual([]);
    expect((await runtime.storage()).reviewHistory).toEqual(pausedHistory);

    const resume = await runtime.popup();
    await openSettings(resume);
    await resume.click('[data-action="policy-on"]');
    await resume.wait(`document.querySelector('[data-policy-status]').textContent.startsWith('Global On')`);
    expect(authority(await runtime.storage()).sites[runtime.b]?.decision).toBe('exclude');
    await resume.close();
    await runtime.page.reload();
    await expect(runtime.page.locator('[data-clearchoice-panel] article').first()).toBeVisible();
    await runtime.restart();
    expect(authority(await runtime.storage()).global).toBe('on');
    expect(authority(await runtime.storage()).futureSites).toBe('approve');
    expect(authority(await runtime.storage()).sites[runtime.b]?.decision).toBe('exclude');
    await runtime.page.goto(runtime.a + '/checkout/recurring');
    await expect(runtime.page.locator('[data-clearchoice-panel] article').first()).toBeVisible();
    const beforeExcludedVisit = (await runtime.storage()).reviewHistory;
    await runtime.page.goto(runtime.b + '/checkout/recurring');
    expect(await runtime.page.locator('[data-clearchoice-panel]').count()).toBe(0);
    expect(authority(await runtime.storage()).grants[runtime.b]?.enabled).toBe(false);
    expect((await runtime.storage()).reviewHistory).toEqual(beforeExcludedVisit);
  } finally { await runtime.stop(); }
});
