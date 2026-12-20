import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PackagedRuntime } from './packaged-runtime';

export async function openPageTab(popup: Awaited<ReturnType<PackagedRuntime['popup']>>) {
  if (await popup.evaluate(`document.querySelector('#panel-page')?.hidden === true`)) {
    await popup.click('#tab-page');
    await popup.wait(`document.querySelector('#panel-page')?.hidden === false`);
  }
}

export async function openReviewTab(popup: Awaited<ReturnType<PackagedRuntime['popup']>>) {
  if (await popup.evaluate(`document.querySelector('#panel-review')?.hidden === true`)) {
    await popup.click('#tab-review');
    await popup.wait(`document.querySelector('#panel-review')?.hidden === false`);
  }
}

export async function openSavedTab(popup: Awaited<ReturnType<PackagedRuntime['popup']>>) {
  if (await popup.evaluate(`document.querySelector('#panel-subscriptions')?.hidden === true`)) {
    await popup.click('#tab-subscriptions');
    await popup.wait(`document.querySelector('#panel-subscriptions')?.hidden === false`);
  }
}

export async function openSettings(popup: Awaited<ReturnType<PackagedRuntime['popup']>>) {
  if (await popup.evaluate(`document.querySelector('#panel-settings')?.hidden === true`)) {
    await popup.click('#tab-settings');
    await popup.wait(`document.querySelector('#panel-settings')?.hidden === false`);
  }
}

export async function openAdvancedAccess(popup: Awaited<ReturnType<PackagedRuntime['popup']>>) {
  await openSettings(popup);
  if (!await popup.evaluate(`document.querySelector('[data-secondary-settings]')?.open === true`)) {
    await popup.click('[data-secondary-settings] > summary');
    await popup.wait(`document.querySelector('[data-secondary-settings]')?.open === true`);
  }
}

// Disposable isolated-profile Chrome host capability setup only.
// Never seeds application consent/grantState, never replaces Chrome APIs, NOT human consent QA.
export async function grantSyntheticOrigins(runtime: PackagedRuntime, origins: readonly string[]) {
  await runtime.context.close();
  runtime.sessions = [];
  const preferencesPath = join(runtime.profile, 'Default', 'Preferences');
  const preferences = JSON.parse(await readFile(preferencesPath, 'utf8'));
  const entry = Object.values(preferences.extensions.settings).find(
    (value) => (value as { path?: string }).path === runtime.extension,
  ) as {
    active_permissions?: { explicit_host?: string[] };
    granted_permissions?: { explicit_host?: string[] };
  } | undefined;
  if (!entry?.active_permissions || !entry.granted_permissions) {
    throw new Error('Installed probe extension missing in Preferences');
  }
  const patterns = origins.map((origin) => (origin.endsWith('/*') ? origin : `${origin}/*`));
  for (const permission of [entry.active_permissions, entry.granted_permissions]) {
    permission.explicit_host = [...new Set([...(permission.explicit_host ?? []), ...patterns])];
  }
  await writeFile(preferencesPath, JSON.stringify(preferences));
  await runtime.launch();
  await runtime.page.goto(`${runtime.a}/checkout/clean`);
}
