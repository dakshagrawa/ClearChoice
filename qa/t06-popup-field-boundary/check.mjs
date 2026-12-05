import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import postcss from 'postcss';

// CSSOM selector matching and source tokens, not native rendering or layout.
const raw = readFileSync(process.argv[2], 'utf8');
const src = readFileSync('src/popup/subscriptions.ts', 'utf8');
const form = src.match(/editor\.innerHTML = '(<form[^\n]*<\/form>)';/)?.[1];
assert.ok(form);
const { window } = new JSDOM(`<section data-subscription-editor>${form}</section><input id="outside">`);
const css = postcss.parse(raw);
const field = name => window.document.querySelector(`[name="${name}"]`);
const active = (rule, theme, forced) => {
  for (let node = rule.parent; node?.type === 'atrule'; node = node.parent) {
    assert.equal(node.name, 'media');
    const checks = node.params.replaceAll(/\s+/g, '').split(')and(').map((part, i, a) => (i ? '(' : '') + part + (i < a.length - 1 ? ')' : ''));
    if (!checks.every(part => ({ '(prefers-color-scheme:dark)': theme === 'dark', '(prefers-color-scheme:light)': theme === 'light', '(forced-colors:active)': forced, '(forced-colors:none)': !forced, '(prefers-reduced-motion:reduce)': false, '(max-width:360px)': false })[part] ?? (() => { throw Error('unmodeled media'); })())) return false;
  }
  return true;
};
function tokens(theme, forced) {
  const t = new Map();
  css.walkRules(':root', rule => { if (active(rule, theme, forced)) rule.walkDecls(d => t.set(d.prop, d.value)); });
  return t;
}
function values(el, theme, forced) {
  const out = { borders: [], backgrounds: [] };
  const t = tokens(theme, forced);
  const resolve = value => value.replace(/var\((--[a-z-]+)\)/g, (_, key) => {
    assert.ok(t.has(key)); return t.get(key);
  });
  css.walkRules(rule => {
    if (!active(rule, theme, forced) || !el.matches(rule.selector)) return;
    rule.walkDecls(d => {
      if (d.prop === 'border') out.borders.push(resolve(d.value).split(/\s+/).at(-1));
      if (d.prop === 'border-color') out.borders.push(resolve(d.value));
      if (d.prop === 'background') out.backgrounds.push(resolve(d.value));
    });
  });
  return { ...out, popup: t.get('background') };
}
function luminance(color) {
  assert.match(color, /^#[0-9a-f]{6}$/i);
  return [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((a, v, i) => a + v * [.2126, .7152, .0722][i], 0);
}
const ratio = (x, y) => {
  const [a, b] = [luminance(x), luminance(y)].sort((m, n) => m - n); return (b + .05) / (a + .05);
};

test('light enabled editor fields have a 3:1 visible boundary on both sides', () => {
  for (const name of ['merchant', 'cadence', 'notes']) {
    const { borders, backgrounds, popup } = values(field(name), 'light', false);
    assert.equal(backgrounds.length, 1);
    const edge = borders.at(-1), contrast = [ratio(edge, popup), ratio(edge, backgrounds[0])];
    assert.ok(contrast.every(v => v >= 3), `${name} field boundary ${contrast.map(v => v.toFixed(4)).join('/')} below 3:1`);
  }
});
test('invalid, disabled, unrelated fields and dark normal fields retain their boundary', () => {
  const merchant = field('merchant'); merchant.setAttribute('aria-invalid', 'true');
  assert.deepEqual(values(merchant, 'light', false).borders, ['#b6bfba', '#a52828']);
  merchant.removeAttribute('aria-invalid'); merchant.disabled = true;
  assert.deepEqual(values(merchant, 'light', false).borders, ['#b6bfba']);
  merchant.disabled = false;
  assert.deepEqual(values(window.document.querySelector('#outside'), 'light', false).borders, ['#b6bfba']);
  assert.deepEqual(values(merchant, 'dark', false).borders, ['#798a80']);
});
test('forced colors and keyboard focus declarations are preserved', () => {
  for (const theme of ['light', 'dark']) assert.deepEqual(values(field('merchant'), theme, true).borders, ['ButtonText']);
  const outlines = [];
  css.walkRules(rule => {
    if (rule.selector.split(',').some(s => s.trim() === 'input:focus-visible')) rule.walkDecls(/^outline/, d => outlines.push(`${d.prop}:${d.value}`));
  });
  assert.deepEqual(outlines, ['outline:3px solid var(--focus)', 'outline-offset:3px', 'outline-color:Highlight']);
});
