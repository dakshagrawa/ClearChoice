/// <reference types="node" />
/// <reference types="chrome" />
import { expect, test } from 'playwright/test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PackagedRuntime } from './packaged-runtime';
import { seedBetaTelemetry } from './test-helpers';

test('owned local HTML without explicit approval is denied without content injection or retained file data', async () => {
  const runtime = new PackagedRuntime();
  try {
    await runtime.start({ pregrant: false });
    await seedBetaTelemetry(runtime);
    const file = join(runtime.root, 'synthetic-checkout.html');
    await writeFile(file, `<!doctype html><html lang="en"><head><title>${runtime.title}</title></head><body><main><h1>Checkout</h1><aside>Total: $12</aside><p>Subscription renews automatically at $12 per month.</p></main></body></html>`);
    await runtime.page.goto(pathToFileURL(file).href);
    let contentInjected = false;
    const pageSession = await runtime.context.newCDPSession(runtime.page);
    pageSession.on('Debugger.scriptParsed', event => {
      if (event.url === `chrome-extension://${runtime.extensionId}/content.js`) contentInjected = true;
    });
    await pageSession.send('Debugger.enable');
    const popup = await runtime.popup();
    // Chrome may withhold the URL without native file/activeTab access. Read only
    // that visibility predicate, never copy a local path into evidence or state.
    const visibleFileTarget = await runtime.worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return tab?.id !== undefined && /^file:/i.test((await chrome.tabs.get(tab.id)).url ?? '');
    });
    const before = await runtime.storage();
    if (!visibleFileTarget) await popup.click('[data-action="analyze"]');
    const expected = visibleFileTarget
      ? 'Select Analyze this page to check this document locally.'
      : 'Chrome does not allow ClearChoice to analyze this page. For local HTML files, turn on “Allow access to file URLs” in Chrome extension details.';
    await popup.wait(`document.querySelector('[data-analysis-status]').textContent === ${JSON.stringify(expected)}`);
    await pageSession.send('Runtime.evaluate', { expression: 'true' });
    expect(contentInjected).toBe(false);
    expect(await runtime.storage()).toEqual(before);
    expect((await runtime.permissions()).scripts).toEqual([]);
    expect(await runtime.page.locator('[data-clearchoice-panel]').count()).toBe(0);
    await popup.close();
    await pageSession.detach();
  } finally { await runtime.stop(); }
});
