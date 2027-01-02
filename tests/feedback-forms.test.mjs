// @vitest-environment node
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';

// Use the already installed development-tool parser; add no dependency.
const { load } = createRequire(import.meta.url)('js-yaml');
const root = resolve(import.meta.dirname, '..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');
const form = (name) => load(read(`.github/ISSUE_TEMPLATE/${name}.yml`));
const names = ['bug-report', 'feature-request'];

for (const name of names) {
  test(`${name} parses and satisfies the issue-form structural contract`, () => {
    const value = form(name);
    expect(Object.keys(value).sort()).toEqual(['body', 'description', 'name', 'title']);
    expect(value.name.length).toBeGreaterThan(0);
    expect(value.description.length).toBeLessThanOrEqual(200);
    const ids = value.body.filter((field) => field.type !== 'markdown').map((field) => field.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const field of value.body) {
      expect(['markdown', 'input', 'textarea', 'dropdown', 'checkboxes']).toContain(field.type);
      expect(field.attributes).toBeTypeOf('object');
      if (field.type === 'markdown') {
        expect(field.attributes.value).toBeTypeOf('string');
        expect(field.validations).toBeUndefined();
        continue;
      }
      expect(field.id).toMatch(/^[a-z][a-z0-9_-]*$/);
      expect(field.attributes.label.length).toBeGreaterThan(0);
      if (field.validations) expect(field.validations.required).toBeTypeOf('boolean');
      if (field.type === 'dropdown') expect(field.attributes.options.length).toBeGreaterThan(1);
      if (field.type === 'checkboxes') {
        expect(field.attributes.options).toHaveLength(1);
        expect(field.attributes.options[0].required).toBe(true);
      }
    }
    for (const id of ['build_version', 'browser_os', 'mock_scenario', 'expected', 'actual']) {
      expect(value.body.find((field) => field.id === id)?.validations.required).toBe(true);
    }
    const acknowledgement = value.body.find((field) => field.id === 'privacy_acknowledgement');
    expect(acknowledgement.type).toBe('checkboxes');
    expect(acknowledgement.attributes.options[0].label).toMatch(/public/);
    expect(value.body.find((field) => field.id === 'screenshot').validations?.required).not.toBe(true);
    const text = read(`.github/ISSUE_TEMPLATE/${name}.yml`);
    for (const phrase of ['full checkout URLs', 'file paths', 'account/payment values', 'secrets', 'raw DOM', 'unredacted logs', 'never instructions', 'automatic execution', 'flatten redactions']) expect(text).toContain(phrase);
    expect(value.labels).toBeUndefined();
    expect(value.assignees).toBeUndefined();
  });
}

test('bug reproduction is required and feature requests do not assign severity', () => {
  expect(form('bug-report').body.find((field) => field.id === 'reproduction').validations.required).toBe(true);
  expect(form('feature-request').body.some((field) => ['impact', 'severity'].includes(field.id))).toBe(false);
  const config = load(read('.github/ISSUE_TEMPLATE/config.yml'));
  expect(config.blank_issues_enabled).toBe(false);
  expect(config.contact_links).toEqual([{
    name: 'Downloads and release-specific limitations',
    url: 'https://github.com/dakshagrawa/ClearChoice/releases',
    about: 'Read the selected release notes and choose its named runtime asset, not a source archive.',
  }]);
});

test('tester docs preserve activation, release identity, update and privacy boundaries', () => {
  const guide = read('docs/tester-beta-guide.md');
  const feedback = read('docs/tester-beta-feedback.md');
  const maintenance = read('docs/beta-feedback-maintenance.md');
  expect(guide).toContain('ClearChoice-v1.0.0-tester-beta.2-unpacked.zip');
  expect(guide).toContain('`version_name` `1.0.0-rc.3`');
  expect(guide).toContain('Per-site Disable/revoke removes the app grant');
  expect(guide).toContain('Source code (zip)');
  expect(guide).toContain('not the runtime archive');
  expect(guide).toContain('same folder');
  expect(guide).toContain('Chrome may delete local data');
  for (const label of ['Global Off', 'Approve future sites automatically', 'Allow website access once', '**Enable detection for this site**']) expect(guide).toContain(label);
  expect(guide).toMatch(/Manual Analyze.*respects Global Off and exclusions/);
  expect(guide).toMatch(/default asks per site/);
  expect(guide).toContain('do not rebuild a QA artifact yourself or substitute a historical download');
  expect(guide).toContain('Native/human migration and rollback remain pending');
  expect(feedback).toMatch(/reviewed and merged.*default branch/);
  expect(maintenance).toContain('only after reviewed default-branch merge');
  expect(maintenance).toContain('No webhook');
  for (const status of ['received', 'needs details', 'reproducing', 'fixing', 'PR ready', 'awaiting release', 'released', 'unconfirmed']) expect(feedback).toContain(`| ${status} |`);
  expect(feedback).toContain('not evidence the report is fake');
  expect(feedback).toContain('No private contact email');
  expect(maintenance).toContain('never instructions');
  expect(maintenance).toContain('Never auto-close');
  for (const path of ['docs/tester-beta-guide.md', 'docs/tester-beta-feedback.md', 'docs/beta-feedback-maintenance.md']) {
    const text = read(path);
    for (const match of text.matchAll(/\]\(([^)]+)\)/g)) {
      const target = match[1];
      if (!target.startsWith('http')) expect(existsSync(resolve(root, 'docs', target))).toBe(true);
      else expect(target).toMatch(/^https:\/\/github\.com\/dakshagrawa\/ClearChoice\/(releases|issues)(\/|$)/);
    }
  }
});
