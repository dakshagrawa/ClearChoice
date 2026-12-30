// @vitest-environment node
/* global chrome */
/* global window, document, setTimeout */
import { passiveNativePopup, readNativePopup, waitForNativePopup } from '../scripts/passive-native-popup.mjs';
import { syntheticNativePopup } from '../scripts/synthetic-native-popup.mjs';
import { observeFinalUi } from '../scripts/manual-qa-stages.mjs';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { TextEncoder } from 'node:util';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createFixtureTls } from '../scripts/manual-qa-fixtures.mjs';
import { lstat, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { afterEach, expect, test, vi } from 'vitest';
import { observeHistorySubscriptionUi, observeCleanState, observeSiteState, storageValidatorSource } from '../scripts/manual-qa-stages.mjs';
import * as artifacts from '../scripts/release-artifact.mjs';
import {
  assertFixtureOrigin,
  captureIntegrityBaseline,
  createManualActiveTabQaMarker,
  fixtureOriginForServerAddress,
  fixtureForRequest,
  integrityPassed,
  restrictedBrowserArgs,
  reviewBrowserLaunchOptions,
  runManualActiveTabQa,
  runManualCheckpoints,
  runPermissionCycleCheckpoints,
  runSiteCheckpoints,
  runHistorySubscriptionCheckpoints as rawHistoryCheckpoints,
  runFinalCheckpoints,
  observeNativeHistoryDialog,
  attestCompletedWorkflow,
  runSyntheticEvidence,
  runCleanupSteps,
  recheckCandidateBinding,
  reviewedWorkerUrl,
  waitForReviewedExtensionWorker,
  reviewCandidate,
  serveFixture,
} from '../scripts/manual-active-tab-qa.mjs';

// Existing synthetic orchestration fixtures model one stable document per pair.
const runHistorySubscriptionCheckpoints = options => rawHistoryCheckpoints({ ...options, ui: async (mode, sampling) => {
  sampling?.onIdentity?.('synthetic-stable-document');
  return options.ui(mode, sampling);
} });

test('permission cycle requires human re-enable confirmation without requiring a new dialog and rechecks after acknowledgement', async () => {
  const events = [];
  const run = (overrides = {}) => runPermissionCycleCheckpoints({
    instruct: (text) => events.push(text), read: async (mode) => { events.push(mode); return true; },
    ui: async () => true, integrity: async () => events.push('integrity'),
    acknowledge: async (token) => { events.push(token); return token; }, waitForState: (observe) => observe(), ...overrides,
  });
  expect(await run()).toEqual({ reenableEvidence: 'human-reenable-action-and-verified-state-no-new-dialog-required' });
  expect(events.filter((event) => event === 'reenabled')).toHaveLength(2);
  expect(events.filter((event) => event === 'settings-removed')).toHaveLength(2);
  expect(events.indexOf('REENABLE_CONFIRMED')).toBeLessThan(events.indexOf('before-settings'));
  expect(events.some((event) => event.includes('usually restores previously approved access without prompting'))).toBe(true);
  expect(events.some((event) => event.includes('only if Chrome actually shows'))).toBe(true);
  expect(events.some((event) => event.includes('never use the production popup Disable'))).toBe(true);
  let ack = false;
  await expect(run({ ui: async () => false, acknowledge: async () => { ack = true; return 'REENABLE_CONFIRMED'; } })).rejects.toThrow('observable');
  expect(ack).toBe(false);
  await expect(run({ acknowledge: async () => 'DONE' })).rejects.toThrow('acknowledgement');
  for (const token of ['', 'NEW_CHROME_ALLOW_SEEN', 'NEW_CHROME_ALLOW_NOT_SEEN']) {
    await expect(run({ acknowledge: async () => token })).rejects.toThrow('acknowledgement');
  }
  await expect(run({ read: async mode => mode !== 'reenabled' })).rejects.toThrow('observable');
  await expect(run({ read: async mode => { if (mode === 'reenabled') throw Error('read failed'); return true; } })).rejects.toThrow('read failed');
  let storageChanged = false;
  await expect(run({ acknowledge: async token => { storageChanged = true; return token; }, read: async mode => mode !== 'reenabled' || !storageChanged })).rejects.toThrow('changed during acknowledgement');
  let changed = false;
  await expect(run({ acknowledge: async (token) => { changed = true; return token; }, ui: async () => !changed })).rejects.toThrow('changed during acknowledgement');
});

test('re-enable retains observed native status across acknowledgement focus loss but still rechecks page and durable state', async () => {
  let popupClosed = false;
  const phases = [];
  const run = (overrides = {}) => runPermissionCycleCheckpoints({
    instruct: () => {},
    read: async () => true,
    ui: async (mode, { afterAcknowledgement = false } = {}) => {
      if (mode === 'quiet') return true;
      phases.push(afterAcknowledgement);
      return !popupClosed || afterAcknowledgement;
    },
    acknowledge: async token => { popupClosed = true; return token; },
    integrity: async () => {},
    waitForState: observe => observe(),
    ...overrides,
  });
  await expect(run()).resolves.toEqual({ reenableEvidence: 'human-reenable-action-and-verified-state-no-new-dialog-required' });
  expect(phases).toEqual([false, true]);
  popupClosed = false;
  await expect(run({ read: async mode => mode !== 'reenabled' || !popupClosed })).rejects.toThrow('changed during acknowledgement');
  popupClosed = false;
  await expect(run({ ui: async mode => mode === 'quiet' || !popupClosed })).rejects.toThrow('changed during acknowledgement');
});

const root = resolve(process.cwd());
test('final attestation refuses incomplete predicates and requires fresh binding on both sides of ATTEST', async () => {
  const { WORKFLOW_PREDICATES } = await import('../scripts/active-tab-qa.mjs');
  const candidate = { commit: 'a'.repeat(40), manifestSha256: 'b'.repeat(64), archiveSha256: 'c'.repeat(64) };
  const results = { ...Object.fromEntries(WORKFLOW_PREDICATES.map(key => [key, key === 'accessibility' ? true : 'passed'])), reenableEvidence: 'human-reenable-action-and-verified-state-no-new-dialog-required' };
  for (const failure of ['missing', 'failed', 'ack', 'before', 'after', 'none']) {
    const events = []; let checks = 0;
    const supplied = { ...results };
    if (failure === 'missing') delete supplied.retention;
    if (failure === 'failed') supplied.cancellationHelp = 'pending';
    const options = { instruct: () => {}, acknowledge: async () => { events.push('ack'); return failure === 'ack' ? '' : 'ATTEST'; },
      recheck: async () => { checks++; events.push('check'); if (failure === 'before' || failure === 'after' && checks === 2) throw Error('candidate changed'); },
      emit: value => events.push(JSON.parse(value)) };
    const run = attestCompletedWorkflow(candidate, supplied, options);
    if (failure !== 'none') { await expect(run).rejects.toThrow(); expect(events.some(value => typeof value === 'object')).toBe(false); }
    else { await run; expect(events.slice(0, 3)).toEqual(['check', 'ack', 'check']); expect(events[3].schemaVersion).toBe(7); }
    if (['missing', 'failed', 'before'].includes(failure)) expect(events).not.toContain('ack');
  }
});

test.each([true, false])('fresh extracted runtime (headless=%s) executes isolated synthetic expiry and bundled catalog after native popup destruction without provider navigation', headless => archiveFixture(async ({ initial }) => {
  const { build } = await import('esbuild');
  const { runInNewContext } = await import('node:vm');
  const bundle = await build({ entryPoints: ['src/shared/semantic-fingerprint.ts'], bundle: true, write: false, format: 'iife', globalName: 'Fingerprint' });
  const fingerprint = await runInNewContext(`${bundle.outputFiles[0].text}; Fingerprint.semanticFingerprint`, { crypto: globalThis.crypto, TextEncoder })({ kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: 'Local mock membership renews at $12.00 per month.' });
  const instructions = [];
  let originalPopup;
  const result = await runSyntheticEvidence(initial, { opaqueFingerprint: fingerprint, kind: 'recurring-charge', reason: 'price-cadence', screenedExcerpt: 'Local mock membership renews at $12.00 per month.' }, {
    headless, instruct: text => { instructions.push(text); },
    // Test callbacks are synthetic, NOT human evidence or a saved marker.
    selectPolicy: async popup => {
      originalPopup = popup;
      await popup.evaluate(() => document.querySelector('#tab-settings').click());
      expect(await popup.evaluate(() => {
        const select = document.querySelector('[data-review-retention]');
        return select.checkVisibility() && !select.disabled && select.value === 'never';
      })).toBe(true);
      await popup.selectOption('[data-review-retention]', '7');
      expect(await popup.evaluate(() => {
        const apply = document.querySelector('[data-action="retention-apply"]');
        return apply?.checkVisibility() && !apply.disabled
          && document.querySelector('[data-review-retention]').value === 'never'
          && document.querySelectorAll('[data-review-id]').length === 4;
      })).toBe(true);
      await (await popup.locator('[data-action="retention-apply"]').all())[0].click();
    },
    acknowledge: async token => {
      if (token === 'SYNTHETIC_EXPIRY_REVIEWED') {
        await originalPopup.evaluate(() => { setTimeout(() => window.close(), 0); return true; });
        await expect.poll(async () => {
          try { await originalPopup.evaluate(() => true); return false; } catch { return true; }
        }, { timeout: 10_000 }).toBe(true);
      }
      return token;
    },
  });
  expect(result).toEqual({ expiry: true, catalog: true, publicReview: true });
  expect(instructions.join('\n')).toContain('NOT positive provider browser navigation');
}, { runtime: true }), 30_000);
test('AUTOMATED ONLY: real headful native popup without Playwright Page supports passive status, CRUD, final and fresh native dialog readbacks', () => archiveFixture(async ({ initial }) => {
  const profile = await mkdtemp(resolve(tmpdir(), 'passive-native-regression-'));
  let context;
  let synthetic;
  let popup;
  try {
    const launch = reviewBrowserLaunchOptions(initial.extensionPath);
    context = await chromium.launchPersistentContext(profile, { ...launch, args: [...launch.args, '--ozone-platform=x11'] });
    const { installReviewedExtension } = await import('../scripts/manual-active-tab-qa.mjs');
    await installReviewedExtension(context, initial.extensionPath);
    const worker = await waitForReviewedExtensionWorker(context, initial.extensionPath);
    const url = new URL('/popup/index.html', worker.url()).href;
    // Opening/focus and all DOM setup/input below belong ONLY to this disposable
    // automated regression. They are not human gesture or consent evidence.
    synthetic = await syntheticNativePopup(context, worker);
    expect(context.pages().some(page => page.url() === url)).toBe(false);
    popup = await passiveNativePopup(context, url);
    expect(popup).not.toBeNull();
    await expect.poll(() => readNativePopup(context, url, () => document.querySelector('[data-review-retention]')?.disabled === false)).toBe(true);
    expect(await readNativePopup(context, url.replace(new URL(url).hostname, 'b'.repeat(32)), () => true)).toBe(false);

    // Synthetic DOM in a REAL native extension target exercises the exact
    // production boolean readers, without seeding the human profile or storage.
    await synthetic.evaluate(() => {
      document.body.innerHTML = '<main><p role="status">No matching signals in inspected content. This is not a safety guarantee.</p></main><p data-site-status>Access denied for https://checkout-b.test:123; detection remains off.</p><section aria-label="Subscriptions"><p role="status">Editor closed; no additional save requested.</p><div data-subscription-list></div><div data-subscription-editor></div></section>';
    });
    await waitForNativePopup(context, url, () => document.querySelector('main > p[role="status"]')?.textContent === 'No matching signals in inspected content. This is not a safety guarantee.', undefined, { timeoutMs: 1000 });
    expect(await readNativePopup(context, url, expected => document.querySelector('[data-site-status]')?.textContent === expected, 'Access denied for https://checkout-b.test:123; detection remains off.')).toBe(true);
    await synthetic.evaluate(() => { document.querySelector('[data-site-status]').textContent = 'Detection enabled for https://checkout-a.test:123; supported English checkout detection is enabled, not a completed scan.'; });
    expect(await readNativePopup(context, url, expected => document.querySelector('[data-site-status]')?.textContent === expected, 'Detection enabled for https://checkout-a.test:123; supported English checkout detection is enabled, not a completed scan.')).toBe(true);
    expect(await readNativePopup(context, url, `(${observeHistorySubscriptionUi.toString()})('cancelled', '')`)).toBe(true);
    await synthetic.evaluate(() => {
      document.querySelector('[data-subscription-list]').innerHTML = '<article>QA Finding Mock<p role="status">No known provider site; check your billing provider</p></article>';
      document.querySelector('section').insertAdjacentHTML('beforeend', '<p>Delete removes the local record only; it does not cancel billing.</p><select data-review-retention><option value="7" selected>7 days</option></select><article data-review-id="source"><button data-action="review-mark" data-reviewed="true" disabled>Reviewed</button></article>');
    });
    for (const mode of ['retention', 'help', 'restart']) expect(await readNativePopup(context, url, `(${observeFinalUi.toString()})(${JSON.stringify(mode)}, 'https://checkout-a.test:123')`)).toBe(true);

    const { sha256 } = await import('../scripts/active-tab-qa.mjs');
    await synthetic.evaluate(() => {
      document.body.innerHTML = '<article data-review-id="target"><button data-action="review-delete" style="position:fixed;left:10px;top:10px;width:100px;height:40px">Delete</button></article>';
      document.querySelector('button').addEventListener('click', () => window.confirm('expected native confirmation'));
    });
    const observer = await observeNativeHistoryDialog(context, popup, sha256(JSON.stringify('target')), sha256(JSON.stringify('expected native confirmation')), false);
    expect(await observer.passed()).toBe(false);
    let opened = false;
    popup.session.on('Page.javascriptDialogOpening', () => { opened = true; });
    // Trusted OS keyboard input is bound to the exact isolated task window.
    await synthetic.evaluate(() => document.querySelector('button').focus());
    const focused = execFileSync('xdotool', ['getwindowfocus'], { encoding: 'utf8' }).trim();
    const focusedName = execFileSync('xdotool', ['getwindowname', focused], { encoding: 'utf8' });
    expect(focusedName).toContain(await context.pages()[0].title());
    execFileSync('xdotool', ['key', '--window', focused, 'Return'], { timeout: 5000 });
    await expect.poll(() => opened).toBe(true);
    // OS Cancel here is automated evidence; the main runner never answers.
    execFileSync('xdotool', ['key', '--window', focused, 'Escape'], { timeout: 5000 });
    await expect.poll(() => observer.passed()).toBe(true);
    await observer.seal(); popup = undefined; // released CDP handle, not closed UI
    await synthetic.close(); synthetic = undefined; // release fixture setup attachment too
    expect(await readNativePopup(context, url, () => true)).toBe(true);
    // Administrative target destruction is AUTOMATED fault injection for the
    // post-DONE focus-loss lifecycle, not a human acknowledgement or consent.
    // First prove no observer/setup attachment pins the real native target.
    const destroy = await context.browser().newBrowserCDPSession();
    try {
      const targets = (await destroy.send('Target.getTargets')).targetInfos.filter(item => item.url === url && item.type === 'page');
      expect(targets).toHaveLength(1);
      expect(targets[0].attached).toBe(false);
      expect((await destroy.send('Target.closeTarget', { targetId: targets[0].targetId })).success).toBe(true);
    } finally { await destroy.detach(); }
    await expect.poll(() => readNativePopup(context, url, () => true)).toBe(false);
    expect(await observer.passed({ afterAcknowledgement: true })).toBe(true);
    await observer.close(); popup = undefined;
    expect(await readNativePopup(context, url, () => true)).toBe(false);
    // A same-URL extension tab is not a toolbar action popup.
    const ordinaryTab = await context.newPage();
    await ordinaryTab.goto(url);
    expect(await readNativePopup(context, url, () => true)).toBe(false);
    await ordinaryTab.close();
    synthetic = await syntheticNativePopup(context, worker);
    expect(await readNativePopup(context, url, () => true)).toBe(true);
  } finally {
    await popup?.close(); await synthetic?.close(); await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
}, { runtime: true }), 30_000);
test('AUTOMATED ONLY: built native popup Chrome denial status disappears on closure', () => archiveFixture(async ({ initial }) => {
  // Synthetic-only URL visibility setup: native action.openPopup does not
  // supply activeTab. Add tabs to THIS disposable manifest, never the release
  // or human profile; host access is still absent and requested by real Chrome.
  const manifestPath = resolve(initial.extensionPath, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.permissions.push('tabs');
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const profile = await mkdtemp(resolve(tmpdir(), 'native-denial-regression-'));
  const tls = await createFixtureTls();
  const title = `ClearChoiceDenial-${Date.now()}`;
  const server = createHttpsServer({ key: tls.key, cert: tls.cert }, (_request, response) => response.end(`<title>${title}</title><h1>Fake checkout only</h1>`));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `https://checkout-b.test:${server.address().port}`;
  let context;
  let synthetic;
  let popup;
  try {
    const launch = reviewBrowserLaunchOptions(initial.extensionPath, tls.pin);
    context = await chromium.launchPersistentContext(profile, { ...launch, args: [...launch.args, '--ozone-platform=x11'] });
    const { installReviewedExtension } = await import('../scripts/manual-active-tab-qa.mjs');
    await installReviewedExtension(context, initial.extensionPath);
    const worker = await waitForReviewedExtensionWorker(context, initial.extensionPath);
    await worker.evaluate(async () => {
      await chrome.storage.local.set({
        betaTelemetry: {
          version: 1,
          build: '1.1.1-beta.5',
          accepted: true,
          acceptedAt: '2026-12-30T00:00:00.000Z',
          installId: '11111111-1111-4111-8111-111111111111',
        },
      });
    });
    synthetic = await syntheticNativePopup(context, worker);
    await synthetic.evaluate(() => { setTimeout(() => window.close(), 0); return true; });
    await synthetic.close(); synthetic = undefined;
    const page = context.pages()[0];
    await page.goto(`${origin}/checkout/clean`);
    await page.bringToFront();
    const windows = execFileSync('xdotool', ['search', '--sync', '--name', title], { encoding: 'utf8', timeout: 5000 }).trim().split('\n');
    expect(windows).toHaveLength(1);
    execFileSync('xdotool', ['windowfocus', '--sync', windows[0]], { timeout: 5000 });
    await worker.evaluate(async () => {
      const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
      await chrome.action.openPopup({ windowId: windows[0].id });
    });
    const url = new URL('/popup/index.html', worker.url()).href;
    await waitForNativePopup(context, url, () => document.querySelector('[data-action="site-toggle"]')?.disabled === false, undefined, { timeoutMs: 5000 });
    popup = await passiveNativePopup(context, url);
    expect(await popup.evaluate(() => {
      const button = document.querySelector('[data-action="site-toggle"]');
      button.focus();
      return document.activeElement === button && button.getClientRects().length > 0;
    })).toBe(true);
    const focused = execFileSync('xdotool', ['getwindowfocus'], { encoding: 'utf8' }).trim();
    expect(execFileSync('xdotool', ['getwindowname', focused], { encoding: 'utf8' })).toContain(title);
    // Actual trusted OS input and Chrome prompt cancellation, but automated only.
    execFileSync('xdotool', ['key', '--window', focused, 'Return'], { timeout: 5000 });
    await waitForNativePopup(context, url, expected => document.querySelector('[data-site-status]')?.textContent === expected, 'Waiting for Chrome permission prompt…', { timeoutMs: 5000 });
    execFileSync('xdotool', ['key', 'Escape'], { timeout: 5000 });
    const denied = 'Permission denied. Detection remains off — you can turn it On anytime.';
    await waitForNativePopup(context, url, expected => document.querySelector('[data-site-status]')?.textContent === expected, denied, { timeoutMs: 5000 });
    expect(await worker.evaluate(async origin => ({ permitted: await chrome.permissions.contains({ origins: [origin + '/*'] }), scripts: (await chrome.scripting.getRegisteredContentScripts()).length }), origin)).toEqual({ permitted: false, scripts: 0 });
    let denialStage = false;
    const observeDenial = vi.fn(() => waitForNativePopup(context, url, expected => document.querySelector('[data-site-status]')?.textContent === expected, denied, { timeoutMs: 100, intervalMs: 10 }));
    await runSiteCheckpoints({
      // Only denial is real-runtime here; other stages are synthetic callbacks.
      instruct: text => { denialStage = text.startsWith('15.'); },
      acknowledge: async (token = 'DONE') => {
        if (denialStage) {
          // Model terminal-focus destruction AFTER legitimate denial readback.
          await popup.evaluate(() => { setTimeout(() => window.close(), 0); return true; }).catch(error => {
            if (!/closed|No target with given id/.test(error.message)) throw error;
          });
          await expect.poll(() => readNativePopup(context, url, () => true)).toBe(false);
        }
        return token;
      },
      navigate: async () => {}, read: async () => true, quiet: async () => true,
      positive: async () => true, denied: async () => ({ observed: observeDenial, passed: async () => true, close: async () => {} }), integrity: async () => {},
      mutate: async () => {}, lifecycle: async () => {},
    });
    expect(observeDenial).toHaveBeenCalledOnce();
    await expect(waitForNativePopup(context, url, expected => document.querySelector('[data-site-status]')?.textContent === expected, denied, { timeoutMs: 100, intervalMs: 10 })).rejects.toThrow('outcome not observed');
  } finally {
    await popup?.close(); await synthetic?.close(); await context?.close();
    await new Promise(resolve => server.close(resolve)); await tls.cleanup();
    await rm(profile, { recursive: true, force: true });
  }
}, { runtime: true }), 30_000);

const temporaryPaths = [];

// Same real build-manifest/ZIP builder as exact-archive-gate, with no human marker.
async function archiveFixture(run, { runtime = false } = {}) {
  const dir = mkdtempSync(resolve(process.env.TMPDIR ?? '/home/daksh/.hermes/cache/scratch', 'manual-recheck-'));
  const repo = resolve(dir, 'repo');
  mkdirSync(repo);
  cpSync(resolve('scripts'), resolve(repo, 'scripts'), { recursive: true });
  for (const name of ['manifest.json', 'package.json']) cpSync(resolve(name), resolve(repo, name));
  if (runtime) {
    cpSync(resolve('src'), resolve(repo, 'src'), { recursive: true });
    cpSync(resolve('vite.config.ts'), resolve(repo, 'vite.config.ts'));
  }
  for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=Test', '-c', 'user.email=test@invalid', 'commit', '-qm', 'fixture']]) execFileSync('git', args, { cwd: repo });
  const assets = resolve(dir, 'assets');
  mkdirSync(resolve(assets, 'popup'), { recursive: true });
  mkdirSync(resolve(assets, 'onboarding'), { recursive: true });
  execFileSync(process.execPath, ['scripts/build-manifest.mjs', '--release', '--output', resolve(assets, 'manifest.json')], { cwd: repo });
  writeFileSync(resolve(assets, 'content.js'), 'void 0;');
  writeFileSync(resolve(assets, 'worker.js'), 'void 0;');
  writeFileSync(resolve(assets, 'popup/index.html'), '<html>fixture</html>');
  writeFileSync(resolve(assets, 'onboarding/index.html'), '<html>onboarding fixture</html>');
  if (runtime) {
    symlinkSync(resolve('node_modules'), resolve(repo, 'node_modules'), 'dir');
    execFileSync('npm', ['run', 'build:assets'], { cwd: repo, stdio: 'pipe' });
    cpSync(resolve(repo, 'dist'), assets, { recursive: true });
    // The browser ZIP keeps the approved release serializer, not a demo manifest.
    execFileSync(process.execPath, ['scripts/build-manifest.mjs', '--release', '--output', resolve(assets, 'manifest.json')], { cwd: repo });
  }
  const archive = artifacts.unpackedArchivePath(repo);
  execFileSync('zip', ['-qr', archive, '.'], { cwd: assets });
  const initial = artifacts.prepareCandidateArchive(repo);
  try { await run({ repo, archive, assets, initial }); }
  finally { initial.cleanup(); rmSync(dir, { recursive: true, force: true }); }
}

test('clean baseline observes a real extension worker using read-only browser APIs', () => archiveFixture(async ({ initial }) => {
  const profile = await mkdtemp(resolve(tmpdir(), 'manual-readback-profile-'));
  temporaryPaths.push(profile);
  const browser = await chromium.launchPersistentContext(profile, {
    ...reviewBrowserLaunchOptions(initial.extensionPath), headless: true,
  });
  try {
    const page = await browser.newPage();
    await page.bringToFront();
    const { installReviewedExtension, wakeReviewedExtension } = await import('../scripts/manual-active-tab-qa.mjs');
    await installReviewedExtension(browser, initial.extensionPath);
    const worker = await waitForReviewedExtensionWorker(browser, initial.extensionPath);
    expect(worker.url()).toBe(await reviewedWorkerUrl(initial.extensionPath));
    expect(await worker.evaluate(() => globalThis.chrome.runtime.getManifest().permissions)).toEqual(['activeTab', 'scripting', 'storage']);
    // Startup initialization is asynchronous; exercise initialized authority, not
    // a racing pristine snapshot that can hide a stale clean-stage schema.
    await expect.poll(() => worker.evaluate(async () => (await chrome.storage.local.get('grantState')).grantState?.version)).toBe(2);
    const summary = await worker.evaluate(`(${observeCleanState.toString()})(chrome, 'capture', 'https://checkout-a.test:123/checkout/clean')`);
    expect(summary).toEqual({ storageValid: true, historyCount: 0, subscriptionCount: 0, unchanged: true, permissionCount: 0, scriptCount: 0, grantCount: 0, badgeBlank: true });
    const validator = await storageValidatorSource();
    // Production pure validators execute in the genuine worker; no storage seeds.
    expect(validator).not.toMatch(/storage\.local\.(?:set|remove|clear)|loadLocalState|readLocalState/);
    expect(await worker.evaluate(`(${observeSiteState.toString()})(chrome, 'baseline', 'https://checkout-a.test:123', globalThis, ${validator})`)).toEqual({ passed: true, historyCount: 0, subscriptionCount: 0 });
    const before = await worker.evaluate(async () => JSON.stringify({ stored: await chrome.storage.local.get(null), scripts: await chrome.scripting.getRegisteredContentScripts(), permissions: await chrome.permissions.getAll() }));
    await browser.close();
    const restarted = await chromium.launchPersistentContext(profile, { ...reviewBrowserLaunchOptions(initial.extensionPath), headless: true });
    try {
      await wakeReviewedExtension(restarted, initial.extensionPath);
      const fresh = await waitForReviewedExtensionWorker(restarted, initial.extensionPath);
      expect(await fresh.evaluate(() => chrome.runtime.id)).toBe(new URL(await reviewedWorkerUrl(initial.extensionPath)).hostname);
      expect(await fresh.evaluate(async () => JSON.stringify({ stored: await chrome.storage.local.get(null), scripts: await chrome.scripting.getRegisteredContentScripts(), permissions: await chrome.permissions.getAll() }))).toBe(before);
    } finally { await restarted.close(); }
  } finally { await browser.close(); }
}, { runtime: true }), 15_000);

test('reviewed worker selection ignores other targets and waits for exact activation', () => archiveFixture(async ({ initial }) => {
  const url = await reviewedWorkerUrl(initial.extensionPath);
  const session = new EventEmitter();
  session.detach = vi.fn(async () => {});
  session.send = vi.fn(async () => {});
  const other = { url: () => 'chrome-extension://' + 'a'.repeat(32) + '/worker.js', evaluate: vi.fn() };
  const reviewed = { url: () => url, evaluate: vi.fn(async () => true) };
  const context = { pages: () => [{}], newCDPSession: async () => session, serviceWorkers: () => [other, reviewed] };
  const pending = waitForReviewedExtensionWorker(context, initial.extensionPath);
  await vi.waitFor(() => expect(session.send).toHaveBeenCalledOnce());
  for (const [scriptURL, status] of [[other.url(), 'activated'], [url, 'installing']]) {
    session.emit('ServiceWorker.workerVersionUpdated', { versions: [{ scriptURL, status, runningStatus: 'running' }] });
    await Promise.resolve();
    expect(reviewed.evaluate).not.toHaveBeenCalled();
  }
  session.emit('ServiceWorker.workerVersionUpdated', { versions: [{ scriptURL: url, status: 'activated', runningStatus: 'running' }] });
  await expect(pending).resolves.toBe(reviewed);
  expect(other.evaluate).not.toHaveBeenCalled();
  expect(session.detach).toHaveBeenCalledOnce();
  expect(session.listenerCount('ServiceWorker.workerVersionUpdated')).toBe(0);
}));

test('reviewed worker activation timeout fails closed and detaches observation', () => archiveFixture(async ({ initial }) => {
  const session = new EventEmitter();
  session.send = async () => {};
  session.detach = vi.fn(async () => {});
  const context = { pages: () => [{}], newCDPSession: async () => session };
  await expect(waitForReviewedExtensionWorker(context, initial.extensionPath, { timeoutMs: 10 })).rejects.toThrow('activation timed out');
  expect(session.detach).toHaveBeenCalledOnce();
  expect(session.listenerCount('ServiceWorker.workerVersionUpdated')).toBe(0);
}));

test('activated worker with missing APIs fails once and preserves failure over detach error', () => archiveFixture(async ({ initial }) => {
  const url = await reviewedWorkerUrl(initial.extensionPath);
  const session = new EventEmitter();
  session.send = async () => { session.emit('ServiceWorker.workerVersionUpdated', { versions: [{ scriptURL: url, status: 'activated', runningStatus: 'running' }] }); };
  session.detach = vi.fn(async () => { throw new Error('detach failure'); });
  const worker = { url: () => url, evaluate: vi.fn(async () => false) };
  const context = { pages: () => [{}], newCDPSession: async () => session, serviceWorkers: () => [worker] };
  await expect(waitForReviewedExtensionWorker(context, initial.extensionPath)).rejects.toThrow('browser APIs unavailable');
  expect(worker.evaluate).toHaveBeenCalledOnce();
  expect(session.detach).toHaveBeenCalledOnce();
  expect(session.listenerCount('ServiceWorker.workerVersionUpdated')).toBe(0);
}));

test('final binding accepts unchanged exact ZIP without rebuilding or deleting review extraction', () => archiveFixture(async ({ repo, archive, initial }) => {
  const before = readFileSync(archive);
  await expect(recheckCandidateBinding(repo, initial)).resolves.toBe(true);
  expect(readFileSync(archive)).toEqual(before);
  expect(readFileSync(resolve(initial.extensionPath, 'content.js'), 'utf8')).toBe('void 0;');
}));

test('final binding vetoes mutated complete ZIP and dirty or changed source', async () => {
  for (const mutation of ['zip', 'dirty', 'commit']) await archiveFixture(async ({ repo, archive, assets, initial }) => {
    if (mutation === 'zip') {
      writeFileSync(resolve(assets, 'content.js'), 'void 1;');
      execFileSync('zip', ['-qr', archive, '.'], { cwd: assets });
    } else {
      writeFileSync(resolve(repo, 'manifest.json'), readFileSync(resolve(repo, 'manifest.json'), 'utf8') + '\n');
      if (mutation === 'commit') {
        execFileSync('git', ['add', '.'], { cwd: repo });
        execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@invalid', 'commit', '-qm', 'change'], { cwd: repo });
      }
    }
    await expect(recheckCandidateBinding(repo, initial)).rejects.toThrow(mutation === 'dirty' ? 'dirty tracked' : 'candidate changed');
    expect(readFileSync(resolve(initial.extensionPath, 'content.js'), 'utf8')).toBe('void 0;');
  });
});

function listen(host, port, body, tls) {
  let requests = 0;
  const handler = (_request, response) => {
    requests += 1;
    response.end(body);
  };
  const server = tls ? createHttpsServer({ key: tls.key, cert: tls.cert }, handler) : createServer(handler);
  return new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolveListen({
      server,
      get requests() { return requests; },
      origin: `http://${host}:${server.address().port}`,
    }));
  });
}

function close(server) {
  return new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
}

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

test('clean zero never waits for an empty panel and gates the next page on acknowledgement and readback', async () => {
  const events = [];
  let release;
  const quiet = new Promise((resolve) => { release = resolve; });
  const wait = vi.fn();
  const run = runManualCheckpoints({
    cleanPage: 'clean', getDynamicPage: () => 'dynamic',
    instruct: (text) => events.push(text),
    confirmCleanAnalyze: async () => { events.push('clean:ack'); },
    assertCleanQuiet: async () => { events.push('clean:readback'); await quiet; },
    waitForPanel: wait, assertIntegrity: async () => {}, confirmRestore: async () => {},
    openDynamic: async () => { events.push('open:dynamic'); },
    waitForReplacement: async () => {}, confirmRepeatedAnalyze: async () => {},
  });
  await vi.waitFor(() => expect(events).toContain('clean:readback'));
  expect(wait).not.toHaveBeenCalled();
  expect(events).not.toContain('open:dynamic');
  release();
  await run;
  expect(events.indexOf('clean:ack')).toBeLessThan(events.indexOf('open:dynamic'));
  expect(wait.mock.calls.every(([page]) => page === 'dynamic')).toBe(true);
});

test('human DENIED follows request evidence; popup closure cannot strand acknowledgement', async () => {
  let popupOpen = true;
  let denialStage = false;
  const denied = vi.fn(async () => popupOpen);
  await runSiteCheckpoints({
    instruct: text => { denialStage = text.startsWith('15.'); },
    acknowledge: async (token = 'DONE') => { if (denialStage) popupOpen = false; return token; },
    navigate: async () => {}, read: async () => true, quiet: async () => true,
    positive: async () => true, denied: async () => ({ observed: denied, passed: async () => true, close: async () => {} }), integrity: async () => {},
    mutate: async () => {}, lifecycle: async () => {},
  });
  expect(denied).toHaveBeenCalledOnce();
});

test('denial acknowledgement still rejects changed durable isolation', async () => {
  let denialStage = false;
  let changed = false;
  await expect(runSiteCheckpoints({
    instruct: text => { denialStage = text.startsWith('15.'); },
    acknowledge: async (token = 'DONE') => { if (denialStage) changed = true; return token; },
    navigate: async () => {}, read: async (_mode, site) => site !== 'b' || !changed,
    quiet: async () => true, positive: async () => true, denied: async () => ({ observed: async () => true, passed: async () => true, close: async () => {} }),
    integrity: async () => {}, mutate: async () => {}, lifecycle: async () => {},
  })).rejects.toThrow('site state changed during acknowledgement');
});

test('site workflow cannot treat quiet state as denial or advance before acknowledgement', async () => {
  const events = [];
  let denialObserved = false;
  const options = {
    instruct: () => {}, acknowledge: async (token = 'DONE') => { events.push('ack'); return token; },
    navigate: async (site, positive) => events.push(`visit:${site}:${positive}`),
    read: async (mode, site) => { events.push(`${mode}:${site}`); return true; },
    quiet: async () => true, positive: async () => true,
    denied: async () => ({ observed: async () => denialObserved, passed: async () => denialObserved, close: async () => {} }),
    integrity: async () => {}, mutate: async () => {}, lifecycle: async () => {},
  };
  await expect(runSiteCheckpoints(options)).rejects.toThrow('request');
  expect(events).not.toContain('before-revoke:a');
  expect(events.filter((event) => event === 'ack')).toHaveLength(2);
  denialObserved = true;
  events.length = 0;
  await runSiteCheckpoints(options);
  expect(events.indexOf('quiet:b')).toBeLessThan(events.indexOf('before-revoke:a'));
  expect(events.filter((event) => event === 'revoked:a')).toHaveLength(4);
});

test('synthetic native dialog events require fresh exact popup, record, message and closed Cancel', async () => {
  const { createHash } = await import('node:crypto');
  const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  for (const failure of ['none', 'missing', 'unresolved', 'other-popup', 'wrong-record', 'wrong-message', 'accepted', 'stale']) {
    const session = new EventEmitter(); session.send = async () => {}; session.detach = vi.fn(async () => {});
    const other = new EventEmitter();
    let calls = 0;
    const popup = { isClosed: () => false, evaluate: async () => ++calls === 1 ? undefined : { counter: 1, digest: hash(failure === 'wrong-record' ? 'wrong' : 'target') } };
    if (failure === 'stale') { session.emit('Page.javascriptDialogOpening', { type: 'confirm', message: 'expected' }); session.emit('Page.javascriptDialogClosed', { result: false }); }
    const observer = await observeNativeHistoryDialog({ newCDPSession: async (page) => { expect(page).toBe(popup); return session; } }, popup, hash('target'), hash('expected'), false);
    expect(await observer.passed()).toBe(false);
    const emitter = failure === 'other-popup' ? other : session;
    if (!['missing', 'stale'].includes(failure)) emitter.emit('Page.javascriptDialogOpening', { type: 'confirm', message: failure === 'wrong-message' ? 'wrong' : 'expected' });
    if (!['missing', 'stale', 'unresolved'].includes(failure)) emitter.emit('Page.javascriptDialogClosed', { result: failure === 'accepted' });
    if (['wrong-record', 'wrong-message', 'accepted'].includes(failure)) await expect(observer.passed()).rejects.toThrow('mismatch');
    else expect(await observer.passed()).toBe(failure === 'none');
    await observer.close(); expect(session.detach).toHaveBeenCalledOnce();
  }
});

test('native history evidence survives closure only after fresh complete validation, and cannot be rehabilitated by late events', async () => {
  const { sha256 } = await import('../scripts/active-tab-qa.mjs');
  const hash = value => sha256(JSON.stringify(value));
  for (const failure of ['none', 'no-before-ack', 'unresolved', 'untrusted', 'wrong-record', 'wrong-message', 'wrong-type', 'wrong-result', 'late-extra']) {
    const session = new EventEmitter(); session.send = async () => {}; session.detach = async () => {};
    let closed = false;
    let calls = 0;
    const popup = { isClosed: () => closed, evaluate: async () => {
      if (closed) throw Error('destroyed target must not be read');
      if (++calls === 1) return undefined;
      return { counter: failure === 'untrusted' ? 0 : 1, digest: hash(failure === 'wrong-record' ? 'other' : 'target') };
    } };
    const observer = await observeNativeHistoryDialog({ newCDPSession: async () => session }, popup, hash('target'), hash('expected'), false);
    session.emit('Page.javascriptDialogOpening', { type: failure === 'wrong-type' ? 'alert' : 'confirm', message: failure === 'wrong-message' ? 'other' : 'expected' });
    if (failure !== 'unresolved') session.emit('Page.javascriptDialogClosed', { result: failure === 'wrong-result' });
    if (!['no-before-ack', 'unresolved'].includes(failure)) {
      if (['untrusted', 'wrong-record', 'wrong-message', 'wrong-type', 'wrong-result'].includes(failure)) await expect(observer.passed()).rejects.toThrow('mismatch');
      else expect(await observer.passed()).toBe(true);
    }
    if (failure === 'none') await observer.seal();
    closed = true;
    const before = calls;
    if (failure === 'unresolved') session.emit('Page.javascriptDialogClosed', { result: false });
    if (failure === 'late-extra') session.emit('Page.javascriptDialogOpening', { type: 'confirm', message: 'expected' });
    if (failure === 'late-extra') await expect(observer.passed({ afterAcknowledgement: true })).rejects.toThrow('sequence invalid');
    else expect(await observer.passed({ afterAcknowledgement: true })).toBe(failure === 'none');
    expect(calls).toBe(before);
    await observer.close();
  }
});

test.each(['history', 'final'])('%s checkpoints validate transient UI before acknowledgement, then durable state and integrity after popup loss', async (kind) => {
  for (const failure of ['none', 'ui', 'durable', 'integrity']) {
    let closed = false;
    let acknowledgements = 0;
    let integrityChecks = 0;
    let observations = 0;
    const options = {
      instruct: () => { closed = false; }, // model each fresh human-opened popup
      ui: async (_mode, { afterAcknowledgement = false } = {}) => {
        expect(afterAcknowledgement).toBe(false);
        observations++;
        return !closed && failure !== 'ui';
      },
      read: async mode => mode === 'baseline' || failure !== 'durable' || !closed,
      acknowledge: async () => { acknowledgements++; closed = true; return 'DONE'; },
      integrity: async () => { integrityChecks++; if (failure === 'integrity') throw Error('checkpoint integrity drift'); },
      waitForState: observe => observe(),
      nativeDialog: async () => ({ passed: async () => true, seal: async () => {}, close: async () => {} }),
      restart: async () => {}, quiet: async () => true,
    };
    const run = kind === 'history' ? runHistorySubscriptionCheckpoints : runFinalCheckpoints;
    if (failure === 'none') {
      await expect(run(options)).resolves.toBeUndefined();
      expect(observations).toBe(kind === 'history' ? 14 : 3);
      expect(integrityChecks).toBe(kind === 'history' ? 14 : 4);
    } else await expect(run(options)).rejects.toThrow(failure === 'integrity' ? 'integrity drift' : failure === 'ui' ? 'observable' : 'changed during acknowledgement');
    if (failure === 'ui') expect(acknowledgements).toBe(0);
  }
});

test('history keeps transient draft/delete editors alive until the next explicit action and still demands every numbered DONE', async () => {
  const acknowledgements = [];
  const observed = [];
  let popupClosed = true;
  let lastVisible;
  await runHistorySubscriptionCheckpoints({
    instruct: () => {
      if (['draft', 'delete-prompt'].includes(lastVisible)) expect(popupClosed).toBe(false);
      else popupClosed = false; // separate human open for the new persisted stage
    },
    ui: async mode => { expect(popupClosed).toBe(false); lastVisible = mode; observed.push(mode); return true; },
    read: async () => true,
    waitForState: observe => observe(),
    acknowledge: async instruction => {
      expect(['draft', 'delete-prompt']).not.toContain(lastVisible);
      acknowledgements.push(instruction.slice(0, instruction.indexOf('.')));
      popupClosed = true;
      return 'DONE';
    },
    integrity: async () => {},
    nativeDialog: async () => ({ passed: async () => true, seal: async () => {}, close: async () => {} }),
  });
  expect(acknowledgements).toEqual(['18', '19', '20', '21', '22', '23', '23a', '23b', '24', '25', '26', '27', '28', '29']);
  expect(observed).toEqual(['history', 'reviewed', 'draft', 'cancelled', 'draft', 'saved-one', 'history-delete-cancelled', 'history-deleted', 'saved-two', 'saved-two', 'delete-prompt', 'closed-two', 'delete-prompt', 'deleted-one']);
});

test('history native Cancel cannot pass with unchanged pre-click state and DONE alone', async () => {
  const prompts = [];
  await expect(runHistorySubscriptionCheckpoints({ integrity: async () => {}, instruct: (text) => prompts.push(text),
    read: async () => true, ui: async () => true, waitForState: (observe) => observe(),
    acknowledge: async () => 'DONE',
  })).rejects.toThrow('native history dialog observer unavailable');
  expect(prompts.some((text) => text.startsWith('23b.'))).toBe(false);
});

test('synthetic human CRUD orchestration never advances without observable UI, storage and separate DONE', async () => {
  for (const failure of ['ui', 'storage', 'ack']) {
    const events = [];
    await expect(runHistorySubscriptionCheckpoints({ integrity: async () => {}, nativeDialog: async () => ({ passed: async () => true, seal: async () => {}, close: async () => {} }),
      instruct: () => {}, waitForState: (observe) => observe(),
      read: async (mode) => { events.push(mode); return mode === 'baseline' || failure !== 'storage'; },
      ui: async () => failure !== 'ui',
      acknowledge: async () => { events.push('ack'); return failure === 'ack' ? 'ATTEST' : 'DONE'; },
    })).rejects.toThrow();
    expect(events).not.toContain('reviewed');
    if (failure !== 'ack') expect(events).not.toContain('ack');
  }
  let release;
  const events = [];
  const pending = runHistorySubscriptionCheckpoints({ integrity: async () => {}, nativeDialog: async () => ({ passed: async () => true, seal: async () => {}, close: async () => {} }), instruct: () => {}, read: async (mode) => { events.push(mode); return true; }, ui: async () => true,
    acknowledge: () => events.filter((value) => value === 'history').length === 1 && !release ? new Promise((resolveAck) => { release = resolveAck; }) : Promise.resolve('DONE') });
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  expect(events).toEqual(['baseline', 'history']);
  release('DONE');
  await expect(pending).resolves.toBeUndefined();
  const groups = [['history'], ['reviewed'], ['unchanged', 'unchanged'], ['unchanged', 'confirmed'], ['history-delete-baseline', 'history-delete-cancelled'], ['history-deleted'], ['added'], ['edited'], ['unchanged', 'unchanged'], ['unchanged', 'deleted']];
  expect(events).toEqual(['baseline', ...groups.flatMap(modes => [...modes, ...Array(modes[0] === 'history-delete-baseline' ? 1 : modes.length).fill(modes.at(-1))])]);
  const source = readFileSync(resolve(root, 'scripts/manual-active-tab-qa.mjs'), 'utf8');
  expect(source.indexOf('await runHistorySubscriptionCheckpoints({', source.indexOf('export async function reviewCandidate'))).toBeGreaterThan(source.indexOf('await runSiteCheckpoints({'));
  expect(source).not.toContain('stopPendingHumanStages');
  expect(source).toContain('await attestCompletedWorkflow(');
});

test('synthetic acknowledgement-time drift aborts and each CRUD prompt fails closed on missing acknowledgement', async () => {
  let current = true;
  await expect(runHistorySubscriptionCheckpoints({ integrity: async () => {}, nativeDialog: async () => ({ passed: async () => true, seal: async () => {}, close: async () => {} }),
    instruct: () => {}, ui: async () => true, read: async () => current,
    acknowledge: async () => { current = false; return 'DONE'; },
  })).rejects.toThrow('changed during acknowledgement');
  for (let rejectedStage = 1; rejectedStage <= 14; rejectedStage++) {
    let prompts = 0;
    let acknowledgements = 0;
    await expect(runHistorySubscriptionCheckpoints({ integrity: async () => {}, nativeDialog: async () => ({ passed: async () => true, seal: async () => {}, close: async () => {} }),
      instruct: () => { prompts++; }, ui: async () => true, read: async () => true,
      acknowledge: async () => ++acknowledgements === rejectedStage ? '' : 'DONE',
    })).rejects.toThrow('acknowledgement');
    // A transient prompt and its completion are both observed before either
    // separate DONE; a rejection never advances beyond that paired boundary.
    expect(prompts).toBe([1, 2, 4, 4, 6, 6, 7, 8, 9, 10, 12, 12, 14, 14][rejectedStage - 1]);
    expect(acknowledgements).toBe(rejectedStage);
  }
});

test('synthetic popup DOM predicates reject prefilled ambiguity, open cancellation and wrong delete target', async () => {
  const browser = await chromium.launch({ channel: 'chromium', headless: true });
  try {
    const page = await browser.newPage();
    // Static fixture DOM only, no extension API replacement or human QA claim.
    const render = async (editor, status, count = 0) => page.setContent(`<section aria-label="Subscriptions"><p role="status">${status}</p><div data-subscription-list>${'<article></article>'.repeat(count)}</div><div data-subscription-editor>${editor}</div></section>`);
    const read = (mode) => page.evaluate(`(${observeHistorySubscriptionUi.toString()})(${JSON.stringify(mode)}, '')`);
    const fields = '<h3>Confirm observation as subscription</h3><input name="merchant"><input name="amount"><input name="currency"><select name="cadence"><option value=""></option></select>';
    await render(fields, 'Save explicitly to confirm changes.');
    expect(await read('draft')).toBe(true);
    await render(fields.replace('name="currency"', 'name="currency" value="USD"'), 'Save explicitly to confirm changes.');
    expect(await read('draft')).toBe(false);
    expect(await read('cancelled')).toBe(false);
    await render('', 'Editor closed; no additional save requested.');
    expect(await read('cancelled')).toBe(true);
    await render('<div aria-label="Delete confirmation"><h3>Delete subscription?</h3><p>QA Finding Mock</p></div>', '', 2);
    expect(await read('delete-prompt')).toBe(false);
    await render('<div aria-label="Delete confirmation"><h3>Delete subscription?</h3><p>QA Manual Mock Edited</p></div>', '', 2);
    expect(await read('delete-prompt')).toBe(true);
    expect(await read('closed-two')).toBe(false);
    await render('', 'Subscription saved locally.', 2);
    expect(await read('saved-two')).toBe(true);
    await render('', 'Subscription deleted locally.', 1);
    expect(await read('deleted-one')).toBe(true);
  } finally { await browser.close(); }
});

test('manual runner loads the prepared archive extraction and cleans it after browser launch failure', async () => {
  const extensionPath = resolve(tmpdir(), 'synthetic-unit-extracted-extension');
  const cleanup = vi.fn();
  const prepared = vi.spyOn(artifacts, 'prepareCandidateArchive').mockReturnValue({ extensionPath, cleanup });
  const failure = new Error('intentional unit browser-launch stop; no human QA');
  const launch = vi.spyOn(chromium, 'launchPersistentContext').mockRejectedValue(failure);
  try {
    await expect(runManualActiveTabQa([])).rejects.toBe(failure);
    expect(prepared).toHaveBeenCalledExactlyOnceWith(root);
    expect(launch).toHaveBeenCalledOnce();
    expect(launch.mock.calls[0][1].args).not.toContain(`--load-extension=${extensionPath}`);
    expect(cleanup).toHaveBeenCalledOnce();
  } finally {
    launch.mockRestore();
    prepared.mockRestore();
  }
});

test('runner preserves launch failure when candidate cleanup also fails', async () => {
  const failure = new Error('launch primary');
  const cleanup = vi.fn(() => { throw new Error('candidate cleanup'); });
  const prepared = vi.spyOn(artifacts, 'prepareCandidateArchive').mockReturnValue({ extensionPath: root, cleanup });
  const launch = vi.spyOn(chromium, 'launchPersistentContext').mockRejectedValue(failure);
  try {
    await expect(runManualActiveTabQa([])).rejects.toBe(failure);
    expect(cleanup).toHaveBeenCalledOnce();
  } finally { prepared.mockRestore(); launch.mockRestore(); }
});

test('TLS acquisition failure is preserved without creating later resources', async () => {
  const primary = new Error('TLS setup');
  const makeServer = vi.fn();
  await expect(reviewCandidate({ extensionPath: root }, {
    createTls: async () => { throw primary; }, makeServer,
  })).rejects.toBe(primary);
  expect(makeServer).not.toHaveBeenCalled();
});

test('listen setup failure attempts server and TLS cleanup exactly once without masking primary', async () => {
  const primary = new Error('listen setup');
  const tls = { cleanup: vi.fn(() => { throw new Error('TLS cleanup'); }) };
  let fail;
  const server = {
    once: vi.fn((_event, callback) => { fail = callback; }),
    listen: vi.fn(() => fail(primary)),
    close: vi.fn((callback) => callback(new Error('server close'))),
  };
  await expect(reviewCandidate({ extensionPath: root }, {
    createTls: async () => tls, makeServer: () => server,
  })).rejects.toBe(primary);
  expect(server.close).toHaveBeenCalledOnce();
  expect(tls.cleanup).toHaveBeenCalledOnce();
});

test('midworkflow error survives browser close failure and every remaining resource closes once', async () => {
  const primary = new Error('navigation primary');
  const tls = { cleanup: vi.fn() };
  const server = {
    once: vi.fn(), listen: vi.fn((_port, _host, callback) => callback()),
    address: () => ({ address: '127.0.0.1', port: 12345 }),
    close: vi.fn((callback) => callback()),
  };
  const browser = { on: vi.fn(), newPage: async () => ({ goto: async () => { throw primary; } }), close: vi.fn(async () => { throw new Error('browser close'); }) };
  const removeProfile = vi.fn();
  await expect(reviewCandidate({ extensionPath: root }, {
    createTls: async () => tls, makeServer: () => server,
    createProfile: async () => 'unit-profile', launchContext: async () => browser, removeProfile, install: async () => {},
  })).rejects.toBe(primary);
  for (const closer of [browser.close, server.close, removeProfile, tls.cleanup]) expect(closer).toHaveBeenCalledOnce();
});

test('runner surfaces candidate cleanup-only failure without a human QA result', async () => {
  const failure = new Error('candidate cleanup only');
  const cleanup = vi.fn(() => { throw failure; });
  await expect(runManualActiveTabQa([], {
    prepare: () => ({ cleanup }), review: async () => undefined,
  })).rejects.toBe(failure);
  expect(cleanup).toHaveBeenCalledOnce();
});

test('manual QA cleanup attempts every resource even when Chromium close rejects', async () => {
  const firstFailure = new Error('Chromium close failed');
  const closeTerminal = vi.fn();
  const closeBrowser = vi.fn().mockRejectedValue(firstFailure);
  const closeFixtureServer = vi.fn();
  const removeProfile = vi.fn();
  await expect(runCleanupSteps([closeTerminal, closeBrowser, closeFixtureServer, removeProfile])).rejects.toBe(firstFailure);
  for (const cleanup of [closeTerminal, closeBrowser, closeFixtureServer, removeProfile]) {
    expect(cleanup).toHaveBeenCalledOnce();
  }
});

test('automatic lifecycle gates reload, SPA transitions and acknowledgement-time drift', async () => {
  const { runAutomaticLifecycleCheckpoints } = await import('../scripts/manual-active-tab-qa.mjs');
  for (const failure of ['none', 'ui', 'drift', 'reload-authorization']) {
    let current = true; let acknowledgements = 0; const events = [];
    const run = runAutomaticLifecycleCheckpoints({ instruct: () => {}, waitForState: (observe) => observe(),
      read: async (mode) => { events.push(mode); return true; }, ui: async () => failure !== 'ui' && current,
      navigate: async () => events.push('navigate'), reload: async () => events.push('reload'), integrity: async () => {},
      acknowledge: async () => { acknowledgements++; if (failure === 'drift') current = false; return failure === 'reload-authorization' && acknowledgements === 3 ? '' : 'DONE'; } });
    if (failure === 'none') { await run; expect(events).toContain('exit'); expect(events.filter((x) => x === 'reload')).toHaveLength(1); }
    else { await expect(run).rejects.toThrow(); expect(events).not.toContain('reload'); }
  }
});

test('identical fixture stays form-free and its human buttons mutate and exit/return supported routes', async () => {
  const { mockCheckoutHtml } = await import('../scripts/manual-qa-fixtures.mjs');
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM(mockCheckoutHtml('identical'), { url: 'https://checkout-a.test:123/checkout/identical', runScripts: 'dangerously' });
  const doc = dom.window.document;
  expect(doc.querySelectorAll('form,input,select')).toHaveLength(0);
  const paragraphs = [...doc.querySelectorAll('#fake-order-summary p')];
  expect(paragraphs).toHaveLength(2); expect(paragraphs[0].textContent).toBe(paragraphs[1].textContent);
  doc.querySelector('#replace-order-summary').click(); doc.querySelector('#replace-order-summary').click();
  expect(doc.querySelector('h2').textContent).toBe('Order summary updated again');
  const { build } = await import('esbuild');
  const { runInNewContext } = await import('node:vm');
  const bundle = await build({ entryPoints: ['src/core/context.ts'], bundle: true, write: false, format: 'iife', globalName: 'QaContext' });
  const classify = runInNewContext(`${bundle.outputFiles[0].text}; QaContext.classifyCheckoutContext`, { window: dom.window, document: doc, Node: dom.window.Node, NodeFilter: dom.window.NodeFilter });
  expect(classify(doc.body)).toBe('supported');
  doc.querySelector('#spa-exit').click(); expect(dom.window.location.pathname).toBe('/information');
  expect(classify(doc.body)).toBe('unsupported');
  doc.querySelector('#spa-return').click(); expect(dom.window.location.pathname).toBe('/checkout/identical');
  expect(classify(doc.body)).toBe('supported');
  expect(doc.querySelectorAll('form,input,select')).toHaveLength(0);
  dom.window.close();
});

test('serves separate clean and dynamic fake checkout fixtures for manual integrity QA', () => {
  expect(fixtureForRequest('/checkout/clean')).toBe('clean');
  expect(fixtureForRequest('/checkout/dynamic-beta')).toBe('dynamic');
  expect(() => fixtureForRequest('/')).toThrow('unknown manual QA fixture request');
});

test('responds once with a 404 for incidental manual-runner requests', () => {
  const response = { writeHead: vi.fn(), end: vi.fn() };
  serveFixture('/favicon.ico', response, { clean: 'clean', dynamic: 'dynamic' });
  expect(response.writeHead).toHaveBeenCalledExactlyOnceWith(404, { 'content-type': 'text/plain; charset=utf-8' });
  expect(response.end).toHaveBeenCalledExactlyOnceWith('not found');
});

test('responds once with the requested manual fixture', () => {
  const response = { writeHead: vi.fn(), end: vi.fn() };
  const cleanFixture = 'clean';
  serveFixture('/checkout/clean', response, { clean: cleanFixture, dynamic: 'dynamic' });
  expect(response.writeHead).toHaveBeenCalledExactlyOnceWith(200, { 'content-type': 'text/html; charset=utf-8' });
  expect(response.end).toHaveBeenCalledExactlyOnceWith(cleanFixture);
});

test('derives the navigated fixture origin only from the runner-owned 127.0.0.1 listener', () => {
  expect(fixtureOriginForServerAddress({ address: '127.0.0.1', port: 43123 })).toBe('https://checkout-a.test:43123');
  expect(() => fixtureOriginForServerAddress({ address: '127.0.0.2', port: 43123 })).toThrow('fixture server must bind exactly to 127.0.0.1');
  expect(() => fixtureOriginForServerAddress({ address: '127.0.0.1', port: 0 })).toThrow('fixture server did not expose a valid TCP port');
});

test('restricts review Chromium to only its 127.0.0.1 fixture and disables implicit loopback bypass', () => {
  const extensionPath = resolve(root, 'dist');
  expect(restrictedBrowserArgs(extensionPath)).toEqual([
    '--enable-unsafe-extension-debugging',
    '--proxy-server=http://127.0.0.1:9',
    '--proxy-bypass-list=<-loopback>;checkout-a.test;checkout-b.test',
    '--host-resolver-rules=MAP checkout-a.test 127.0.0.1, MAP checkout-b.test 127.0.0.1, MAP * ~NOTFOUND',
    '--disable-quic',
  ]);
  expect(reviewBrowserLaunchOptions(extensionPath)).toEqual({
    channel: 'chromium',
    headless: false,
    viewport: null,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: restrictedBrowserArgs(extensionPath),
  });
  expect(() => assertFixtureOrigin('https://checkout-a.test:43123')).not.toThrow();
  for (const origin of ['http://localhost:43123', 'http://127.0.0.2:43123', 'https://127.0.0.1:43123', 'http://127.0.0.1:0']) {
    expect(() => assertFixtureOrigin(origin)).toThrow('fixture origin must be exactly https://checkout-a.test:<port>');
  }
});

test('retains digest and boolean predicates only, and detects a changed host field', async () => {
  const browser = await chromium.launch({ channel: 'chromium', headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <form action="https://fixture.invalid/checkout"><input name="email" value="fixture@example.invalid"></form>
      <button type="button">Continue</button><a href="/terms">Terms</a>
    `);

    await captureIntegrityBaseline(page);
    const retainedState = await page.evaluate(() => window.__clearchoiceManualIntegrityBaseline);
    expect(Object.keys(retainedState).sort()).toEqual(['componentDigests', 'digest', 'predicates']);
    const componentKeys = ['href', 'forms', 'controlIdentity', 'controlValues', 'controlChecked', 'controlDisabled', 'hostNodes'];
    expect(Object.keys(retainedState.componentDigests).sort()).toEqual([...componentKeys].sort());
    expect(Object.keys(retainedState.predicates).sort()).toEqual(['integrity', ...componentKeys].sort());
    expect(Object.values(retainedState.predicates).every(value => value === true)).toBe(true);
    expect(retainedState.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(retainedState)).not.toContain('fixture@example.invalid');
    expect(JSON.stringify(retainedState)).not.toContain('fixture.invalid');

    await page.locator('input').fill('changed@example.invalid');
    await expect(integrityPassed(page)).resolves.toBe(false);
    await expect(page.evaluate(() => window.__clearchoiceManualIntegrityBaseline.predicates.integrity)).resolves.toBe(false);

    expect(() => createManualActiveTabQaMarker({ commit: 'a'.repeat(40), manifestSha256: 'b'.repeat(64), archiveSha256: 'c'.repeat(64) })).toThrow('workflow results');
  } finally {
    await browser.close();
  }
});

test('integrity failure identifies only changed predicates without retaining host data', async () => {
  const browser = await chromium.launch({ channel: 'chromium', headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<form action="https://fixture.invalid/checkout"><input name="fake" value="synthetic-value"></form><button type="button">Continue</button>');
    await captureIntegrityBaseline(page);
    await page.locator('input').fill('synthetic-changed');
    expect(await integrityPassed(page)).toBe(false);
    const state = await page.evaluate(() => window.__clearchoiceManualIntegrityBaseline);
    expect(state.predicates).toEqual({ integrity: false, href: true, forms: true, controlIdentity: true,
      controlValues: false, controlChecked: true, controlDisabled: true, hostNodes: true });
    expect(Object.values(state.componentDigests).every(value => /^[a-f0-9]{64}$/.test(value))).toBe(true);
    expect(JSON.stringify(state)).not.toContain('synthetic');
    expect(JSON.stringify(state)).not.toContain('fixture.invalid');
    const { assertIntegrity } = await import('../scripts/manual-active-tab-qa.mjs');
    await expect(assertIntegrity(page, 'synthetic checkpoint')).rejects.toThrow('unchanged={"integrity":false,"href":true,"forms":true,"controlIdentity":true,"controlValues":false,"controlChecked":true,"controlDisabled":true,"hostNodes":true}');
  } finally { await browser.close(); }
});

test('integrity diagnostics distinguish URL, form and host-control changes without rebasing', async () => {
  const browser = await chromium.launch({ channel: 'chromium', headless: true });
  try {
    const page = await browser.newPage();
    for (const component of ['href', 'forms', 'controlIdentity', 'controlChecked', 'controlDisabled', 'hostNodes']) {
      await page.setContent('<form action="https://fixture.invalid/checkout"><input name="fake" type="checkbox" value="synthetic"></form><button type="button">Continue</button>');
      await captureIntegrityBaseline(page);
      const before = await page.evaluate(() => window.__clearchoiceManualIntegrityBaseline.digest);
      await page.evaluate(key => {
        const input = document.querySelector('input');
        if (key === 'href') window.history.replaceState({}, '', '#synthetic-change');
        if (key === 'forms') document.querySelector('form').action = 'https://fixture.invalid/changed';
        if (key === 'controlIdentity') input.name = 'synthetic-renamed';
        if (key === 'controlChecked') input.checked = true;
        if (key === 'controlDisabled') input.disabled = true;
        if (key === 'hostNodes') document.querySelector('button').textContent = 'Synthetic changed';
      }, component);
      expect(await integrityPassed(page)).toBe(false);
      const state = await page.evaluate(() => window.__clearchoiceManualIntegrityBaseline);
      expect(state.digest).toBe(before);
      expect(state.predicates[component]).toBe(false);
      expect(JSON.stringify(state)).not.toContain('synthetic');
      expect(JSON.stringify(state)).not.toContain('fixture.invalid');
    }
  } finally { await browser.close(); }
});

test('manual runner never writes a caller-provided marker below an external parent symlink to the repository', async () => {
  const markerDirectory = await mkdtemp(resolve(tmpdir(), 'clearchoice-marker-parent-symlink-'));
  temporaryPaths.push(markerDirectory);
  const markerParent = resolve(markerDirectory, 'marker-parent');
  const repositoryTarget = resolve(root, '.manual-active-tab-qa-parent-symlink.json');
  const markerPath = resolve(markerParent, 'manual-active-tab-qa.json');
  await symlink(root, markerParent);

  await expect(runManualActiveTabQa(['--marker', markerPath])).rejects.toThrow('usage: node scripts/manual-active-tab-qa.mjs');
  await expect(lstat(repositoryTarget)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('manual runner never writes a caller-provided marker after its external parent is swapped to the repository', async () => {
  const markerDirectory = await mkdtemp(resolve(tmpdir(), 'clearchoice-marker-parent-swap-'));
  temporaryPaths.push(markerDirectory);
  const markerParent = resolve(markerDirectory, 'marker-parent');
  const repositoryTarget = resolve(root, '.manual-active-tab-qa-parent-swap.json');
  const markerPath = resolve(markerParent, 'manual-active-tab-qa.json');
  await mkdir(markerParent);
  await rm(markerParent, { recursive: true });
  await symlink(root, markerParent);

  await expect(runManualActiveTabQa(['--marker', markerPath])).rejects.toThrow('usage: node scripts/manual-active-tab-qa.mjs');
  await expect(lstat(repositoryTarget)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('Chromium reaches the pinned HTTPS fixture but cannot reach 127.0.0.2 or a non-loopback address', async () => {
  const tls = await createFixtureTls();
  const fixture = await listen('127.0.0.1', 0, 'fixture', tls);
  const alternate = await listen('127.0.0.2', fixture.server.address().port, 'alternate');
  const profile = await mkdtemp(resolve(tmpdir(), 'clearchoice-proxy-boundary-'));
  temporaryPaths.push(profile);
  let browser;
  try {
    browser = await chromium.launch({
      channel: 'chromium',
      headless: true,
      args: reviewBrowserLaunchOptions(resolve(root, 'dist'), tls.pin).args,
    });
    const page = await browser.newPage();
    await expect(page.goto(`https://checkout-a.test:${fixture.server.address().port}`, { timeout: 5_000 })).resolves.toBeTruthy();
    await expect(page.goto(alternate.origin, { timeout: 5_000 })).rejects.toThrow();
    await expect(page.goto('http://198.51.100.1:8080/', { timeout: 5_000 })).rejects.toThrow();
    expect(fixture.requests).toBeGreaterThan(0);
    expect(alternate.requests).toBe(0);
  } finally {
    await browser?.close();
    await runCleanupSteps([() => close(fixture.server), () => close(alternate.server), () => tls.cleanup()]);
  }
});

// Synthetic orchestration only: never human consent.
test.each(['same', 'reopened', 'reloaded', 'missing'].flatMap(failure => [21, 23, 27, 29].map(stage => [failure, stage])))('paired popup document identity: %s at stage %s', async (failure, stage) => {
  let currentStage;
  const run = rawHistoryCheckpoints({
    instruct: text => { currentStage = Number.parseInt(text, 10); }, acknowledge: async () => 'DONE', read: async () => true,
    integrity: async () => {}, waitForState: observe => observe(),
    nativeDialog: async () => ({ passed: async () => true, seal: async () => {}, close: async () => {} }),
    ui: async (visible, options) => {
      const second = currentStage === stage;
      options?.onIdentity?.(second && failure !== 'same' ? failure === 'missing' ? undefined : failure : 'original');
      return true;
    },
  });
  if (failure === 'same') await expect(run).resolves.toBeUndefined();
  else await expect(run).rejects.toThrow('popup document');
});

test.each([false, true])('native preparation after DONE waits for human reopen (timeout=%s)', async timeout => {
  const events = [];
  let open = true;
  const run = runHistorySubscriptionCheckpoints({
    instruct: text => events.push(text.startsWith('23a.') || text.startsWith('23b.') ? 'Delete' : 'instruction'),
    acknowledge: async () => { open = false; return 'DONE'; },
    read: async () => true, ui: async () => true, integrity: async () => {}, waitForState: observe => observe(),
    prepareNativePopup: async () => {
      expect(open).toBe(false); events.push('prepare');
      if (timeout) throw Error('human reopen timeout');
      open = true; events.push('discovered');
    },
    nativeDialog: async () => {
      if (!open) throw Error('popup absent');
      events.push('collector');
      return { passed: async () => true, seal: async () => {}, close: async () => {} };
    },
  });
  if (timeout) { await expect(run).rejects.toThrow('human reopen timeout'); expect(events).not.toContain('Delete'); }
  else { await expect(run).resolves.toBeUndefined(); expect(events.filter(e => ['prepare', 'discovered', 'collector', 'Delete'].includes(e))).toEqual(Array(2).fill(['prepare', 'discovered', 'collector', 'Delete']).flat()); }
});

test.each([21, 23, 27, 29])('paired observation timeout rejects before DONE at stage %s', async stage => {
  let currentStage;
  const acknowledged = [];
  await expect(rawHistoryCheckpoints({
    instruct: text => { currentStage = Number.parseInt(text, 10); },
    acknowledge: async text => { acknowledged.push(Number.parseInt(text, 10)); return 'DONE'; },
    read: async () => true, integrity: async () => {},
    ui: async (_mode, options) => { options.onIdentity('stable'); return currentStage !== stage; },
    waitForState: async observe => {
      if (await observe()) return true;
      throw Error('bounded paired observation timeout');
    },
    nativeDialog: async () => ({ passed: async () => true, seal: async () => {}, close: async () => {} }),
  })).rejects.toThrow('bounded paired observation timeout');
  expect(acknowledged).not.toContain(stage - 1);
  expect(acknowledged).not.toContain(stage);
});
