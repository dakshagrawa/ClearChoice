// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { generateManifest } from '../scripts/build-manifest.mjs';
import { readCandidateVersionMapping } from '../scripts/release-artifact.mjs';

const repositoryRoot = resolve(process.cwd());
const historicalPolicy = { packageVersion: '1.0.0-rc.3', chromeVersion: '1.0.0', optionalOrigins: ['https://*/*'] };
const testerPolicy = { packageVersion: '1.1.0-tester.2', chromeVersion: '1.1.0', optionalOrigins: ['http://*/*', 'https://*/*'] };
const chromeVersionPattern = /^\d+(?:\.\d+){0,3}$/;
const betaPermissions = ['activeTab', 'scripting', 'storage'];
const betaCommands = { _execute_action: { suggested_key: { default: 'Ctrl+Shift+Y' } } };

function betaManifest(policy = historicalPolicy) {
  return {
    manifest_version: 3,
    name: 'ClearChoice',
    version: policy.chromeVersion,
    version_name: policy.packageVersion,
    description: 'Private beta popup.',
    action: { default_popup: 'popup/index.html' },
    commands: structuredClone(betaCommands),
    permissions: [...betaPermissions],
    host_permissions: [],
    optional_host_permissions: [...policy.optionalOrigins],
    background: { service_worker: 'worker.js' },
  };
}

function assertBetaManifestPolicy(manifest, policy = historicalPolicy) {
  expect(manifest.version).toMatch(chromeVersionPattern);
  expect(manifest.version).toBe(policy.chromeVersion);
  expect(manifest.version_name).toBe(policy.packageVersion);
  expect(manifest.permissions).toEqual(betaPermissions);
  expect(manifest.commands).toEqual(betaCommands);
  expect(new Set(manifest.permissions)).toHaveLength(betaPermissions.length);
  expect(manifest.host_permissions).toEqual([]);
  expect(manifest).not.toHaveProperty('content_scripts');
  expect(manifest).not.toHaveProperty('optional_permissions');
  expect(manifest.optional_host_permissions).toEqual(policy.optionalOrigins);
  expect(manifest.background).toEqual({ service_worker: 'worker.js' });
  expect(manifest).not.toHaveProperty('externally_connectable');
  expect(JSON.stringify(manifest)).not.toMatch(/<all_urls>|(?:import|importScripts)\s*\(?\s*["']https?:\/\//i);
}

test('accepts exactly the temporary active-tab private-beta permission shape', () => {
  assertBetaManifestPolicy(betaManifest());
});

test('Chrome manifest version rejects prerelease strings while version_name carries the beta display identity', () => {
  expect('0.4.0-beta.1').not.toMatch(chromeVersionPattern);
  assertBetaManifestPolicy(betaManifest());
});

test.each([
  ['missing activeTab', (manifest) => { manifest.permissions = ['scripting', 'storage']; }],
  ['missing scripting', (manifest) => { manifest.permissions = ['activeTab', 'storage']; }],
  ['forbidden tabs permission', (manifest) => { manifest.permissions.push('tabs'); }],
  ['forbidden webRequest permission', (manifest) => { manifest.permissions.push('webRequest'); }],
  ['forbidden cookies permission', (manifest) => { manifest.permissions.push('cookies'); }],
  ['forbidden declarativeNetRequest permission', (manifest) => { manifest.permissions.push('declarativeNetRequest'); }],
  ['duplicate permission', (manifest) => { manifest.permissions.push('storage'); }],
  ['optional permissions', (manifest) => { manifest.optional_permissions = ['tabs']; }],
  ['unrelated optional origin', (manifest) => { manifest.optional_host_permissions = ['https://example.test/*']; }],
  ['all URLs optional origin', (manifest) => { manifest.optional_host_permissions = ['<all_urls>']; }],
  ['HTTP optional origin', (manifest) => { manifest.optional_host_permissions = ['http://*/*']; }],
  ['additional optional origin', (manifest) => { manifest.optional_host_permissions.push('https://example.test/*'); }],
  ['missing optional origin', (manifest) => { delete manifest.optional_host_permissions; }],
  ['nonempty host permissions', (manifest) => { manifest.host_permissions = ['https://example.test/*']; }],
  ['all URLs host permission', (manifest) => { manifest.host_permissions = ['<all_urls>']; }],
  ['static content script', (manifest) => { manifest.content_scripts = [{ matches: ['https://example.test/*'], js: ['content.js'] }]; }],
  ['wrong service worker', (manifest) => { manifest.background = { service_worker: 'other.js' }; }],
  ['additional background capability', (manifest) => { manifest.background.type = 'module'; }],
  ['externally connectable', (manifest) => { manifest.externally_connectable = { matches: ['https://example.test/*'] }; }],
  ['remote executable', (manifest) => { manifest.background = { service_worker: 'https://example.test/worker.js' }; }],
])('rejects %s', (_label, mutate) => {
  for (const policy of [historicalPolicy, testerPolicy]) {
    const manifest = betaManifest(policy);
    mutate(manifest);
    expect(() => assertBetaManifestPolicy(manifest, policy)).toThrow();
  }
});

test('source and generated manifests conform to the private-beta policy', () => {
  const sourceManifest = JSON.parse(readFileSync(resolve(repositoryRoot, 'manifest.json'), 'utf8'));
  const sourcePackage = JSON.parse(readFileSync(resolve(repositoryRoot, 'package.json'), 'utf8'));
  assertBetaManifestPolicy(sourceManifest, testerPolicy);
  const generatedManifest = generateManifest({ mode: 'release' });
  assertBetaManifestPolicy(generatedManifest, testerPolicy);
  expect(sourcePackage.version).toBe(testerPolicy.packageVersion);
  expect(sourceManifest.version).toBe(testerPolicy.chromeVersion);
  expect(sourceManifest.version_name).toBe(testerPolicy.packageVersion);
  expect(generatedManifest.version).toBe(testerPolicy.chromeVersion);
  expect(generatedManifest.version_name).toBe(testerPolicy.packageVersion);
});

test('tester candidate requires both optional web schemes but no mandatory host or static script', () => {
  assertBetaManifestPolicy(betaManifest(testerPolicy), testerPolicy);
  for (const scheme of testerPolicy.optionalOrigins) {
    const manifest = betaManifest(testerPolicy);
    manifest.optional_host_permissions = manifest.optional_host_permissions.filter((origin) => origin !== scheme);
    expect(() => assertBetaManifestPolicy(manifest, testerPolicy)).toThrow();
  }
});

test('release mapping agrees with both package-lock versions and the pinned tester identity', () => {
  const lock = JSON.parse(readFileSync(resolve(repositoryRoot, 'package-lock.json'), 'utf8'));
  expect(lock.version).toBe(testerPolicy.packageVersion);
  expect(lock.packages[''].version).toBe(testerPolicy.packageVersion);
  expect(readCandidateVersionMapping(repositoryRoot)).toEqual({
    packageVersion: testerPolicy.packageVersion,
    manifestVersion: testerPolicy.chromeVersion,
    manifestVersionName: testerPolicy.packageVersion,
  });
});
