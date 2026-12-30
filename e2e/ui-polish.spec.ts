/// <reference types="node" />
/// <reference types="chrome" />
import { test, expect } from 'playwright/test';
import { PackagedRuntime } from './packaged-runtime';
import { seedBetaTelemetry } from './test-helpers';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

// Default mode checks the built artifact without replacing any runtime bytes.
// Explicit before/after modes are historical CSS-overlay prototypes only.
test('native packaged popup themes, narrow layout, editor and focus (synthetic UI states, NOT human consent)', async () => {
  test.setTimeout(150_000);
  const phase = process.env.UI_PHASE ?? 'artifact';
  if (!['before', 'after', 'artifact'].includes(phase)) throw Error('Unknown UI probe phase');
  const evidence = resolve(process.env.UI_EVIDENCE_ROOT ?? '../../qa/compatibility-2026/ui-polish', phase === 'artifact' ? 'frozen-artifact' : '');
  const frozen = phase === 'artifact' ? resolve('dist') : resolve('../../qa/compatibility-2026/candidate-1.1.0-tester.1/frozen/build-output');
  const extension = phase === 'artifact' ? frozen : resolve(evidence, `prototype-${phase}`);
  await mkdir(evidence, { recursive: true });
  if (phase !== 'artifact') await cp(frozen, extension, { recursive: true });
  const html = await readFile(resolve(extension, 'popup/index.html'), 'utf8');
  const cssHref = html.match(/href="([^"]+\.css)"/)?.[1];
  if (!cssHref) throw Error('Frozen CSS asset missing');
  if (phase === 'after') await writeFile(resolve(extension, '.' + cssHref), await readFile('src/popup/popup.css'));
  const runtime = new PackagedRuntime();
  runtime.extension = extension;
  const beforeInventory = await runtime.inventory();
  const results: unknown[] = [];
  try {
    await runtime.start({ pregrant: false });
    await seedBetaTelemetry(runtime);
    const popup = await runtime.popup();
    await writeFile(resolve(evidence, `${phase}-dom.txt`), await popup.evaluate<string>('document.body.innerHTML'));
    for (const theme of ['light', 'dark']) {
      await popup.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
      for (const width of [520, 320]) {
        await popup.evaluate(`document.body.style.width = '${width}px'`);
        await popup.evaluate('window.scrollTo(0,0)');
        await new Promise(r => setTimeout(r, 120));
        const shot = await popup.send('Page.captureScreenshot', { format: 'png' });
        await writeFile(resolve(evidence, `${phase}-${theme}-${width}.png`), Buffer.from(shot.data as string, 'base64'));
        const metrics = await popup.evaluate<{ width: number; scrollWidth: number; small: unknown[] }>(`(() => {
          const controls = [...document.querySelectorAll('button,input,select,textarea,summary')].filter(e=>e.getClientRects().length && !e.closest('details:not([open])') || e.matches('summary') && e.getClientRects().length);
          return { width: innerWidth, scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth, small: controls.filter(e=>e.getBoundingClientRect().height<44).map(e=>({text:e.textContent,height:e.getBoundingClientRect().height})), colors: [...document.querySelectorAll('h1,p,button,summary')].filter(e=>e.getClientRects().length).map(e=>({text:e.textContent?.slice(0,60),color:getComputedStyle(e).color,background:getComputedStyle(e).backgroundColor})), buttons:[...document.querySelectorAll('button')].map(e=>({text:e.textContent,action:e.dataset.action})) };
        })()`);
        expect(metrics.scrollWidth).toBeLessThanOrEqual(width);
        expect(metrics.small).toEqual([]);
        results.push({ phase, theme, requestedWidth: width, ...metrics });
      }
    }
    await popup.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }] });
    await popup.evaluate("document.body.style.width='320px';window.scrollTo(0,0);document.activeElement.blur()");
    await popup.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await popup.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    const focus = await popup.evaluate<{ visible: boolean; outline: string; dpr: number; transition: string }>(`({ visible:document.activeElement.matches(':focus-visible'), outline:getComputedStyle(document.activeElement).outlineWidth, dpr:window.devicePixelRatio, transition:getComputedStyle(document.querySelector('button')).transitionDuration })`);
    // Chromium snaps the declared 3px outline down to whole device pixels at fractional DPR (e.g. 4 / 1.59375 = 2.5098px).
    const expectedOutlinePx = Math.floor(3 * focus.dpr) / focus.dpr;
    results.push({ focus, expectedOutlinePx });
    expect(focus.visible).toBe(true);
    expect(Math.abs(parseFloat(focus.outline) - expectedOutlinePx)).toBeLessThan(0.001);
    const focusShot = await popup.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(resolve(evidence, `${phase}-focus-320.png`), Buffer.from(focusShot.data as string, 'base64'));
    await popup.click('#tab-subscriptions');
    await popup.wait(`document.querySelector('#panel-subscriptions').hidden === false`);
    await popup.click('[data-subscription-action="add"]');
    await popup.evaluate(`document.querySelector('[data-analysis-status]').textContent='Synthetic long status: ' + 'A long local-only explanation remains fully readable. '.repeat(8);document.querySelector('[data-action="analyze"]').disabled=true;document.querySelector('[data-subscription-list]').setAttribute('aria-busy','true')`);
    const editor = await popup.evaluate<{scrollWidth:number; width:number; fields:number; targets:number[]}>(`({scrollWidth:document.documentElement.scrollWidth, width:innerWidth, fields:document.querySelectorAll('[data-subscription-editor] input').length, targets:[...document.querySelectorAll('[data-subscription-editor] input,[data-subscription-editor] button,[data-subscription-editor] select,[data-subscription-editor] textarea')].filter(e=>e.getClientRects().length).map(e=>e.getBoundingClientRect().height)})`);
    results.push({ editor });
    expect(editor.scrollWidth).toBeLessThanOrEqual(editor.width);
    expect(editor.fields).toBeGreaterThan(0);
    expect(editor.targets.every((height: number) => height >= 44)).toBe(true);
    const editorShot = await popup.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(resolve(evidence, `${phase}-editor-320.png`), Buffer.from(editorShot.data as string, 'base64'));
    await popup.evaluate('window.scrollTo(0,0)');
    const statusShot = await popup.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(resolve(evidence, `${phase}-long-status-disabled-320.png`), Buffer.from(statusShot.data as string, 'base64'));
    await popup.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    const forced = await popup.evaluate(`({ active:matchMedia('(forced-colors: active)').matches, accent:getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(), hover:getComputedStyle(document.documentElement).getPropertyValue('--accent-hover').trim(), hiddenNav:getComputedStyle(document.querySelector('nav[hidden]')).display })`);
    results.push({ forced });
    expect(forced).toMatchObject({ active:true, accent:'Highlight', hiddenNav:'none' });
    await writeFile(resolve(evidence, `${phase}-measurements.json`), JSON.stringify(results, null, 2));
    const inventory = await runtime.inventory();
    expect(inventory).toEqual(beforeInventory);
    await writeFile(resolve(evidence, `${phase}-prototype-inventory.json`), JSON.stringify(inventory, null, 2));
    const frozenCss = await readFile(resolve(frozen, '.' + cssHref));
    await writeFile(resolve(evidence, `${phase}-frozen-css.sha256`), createHash('sha256').update(frozenCss).digest('hex'));
  } finally { await runtime.stop(); }
});
