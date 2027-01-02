import { resolveContentReplyDebugger } from './content-reply-debugger';
import { resolveV3CapacityWitness } from './capacity-debugger';
import { isCorrelatedCapacityRefusal } from './capacity-correlation';
import { expect, test } from 'playwright/test';
import { readFile } from 'node:fs/promises';
import { PackagedRuntime } from './packaged-runtime';
import { createHash } from 'node:crypto';
import { isFindingHistory, type FindingRecord } from '../src/shared/models';
import { authority, emptyAuthority, siteAuthority } from './consent-authority';
import { grantSyntheticOrigins, openPageTab, openReviewTab, openSavedTab, openSettings, seedBetaTelemetry } from './test-helpers';

async function selectRetention(runtime: PackagedRuntime, popup: Awaited<ReturnType<PackagedRuntime['popup']>>, policy: string) {
  // Open the owning disclosure through its actual summary before interacting.
  await openSettings(popup);
  await popup.wait(`!document.querySelector('[data-review-retention]').disabled`);
  const before = await runtime.storage();
  const confirmed = await popup.evaluate<string>(`document.querySelector('[data-review-retention]').value`);
  expect(confirmed).toBe(String(before.retentionPolicy));
  await popup.evaluate(`document.querySelector('[data-review-retention]').value=${JSON.stringify(policy)};document.querySelector('[data-review-retention]').dispatchEvent(new Event('change',{bubbles:true}));`);
  if (policy !== 'never' && (confirmed === 'never' || Number(policy) < Number(confirmed))) {
    await popup.wait(`document.querySelector('[data-action="retention-apply"]')?.textContent === 'Apply shorter retention'`);
    expect(await popup.evaluate(`document.querySelector('[data-review-retention]').value`)).toBe(confirmed);
    expect(await runtime.storage()).toEqual(before); // Policy, records and receipts remain confirmed until Apply.
    await popup.click('[data-action="retention-apply"]');
  }
  await popup.wait(`document.querySelector('[data-review-retention]').value === ${JSON.stringify(policy)} && !document.querySelector('[data-review-retention]').disabled`);
  await expect.poll(async () => (await runtime.storage()).retentionPolicy).toBe(policy === 'never' ? 'never' : Number(policy));
}

async function badge(runtime: PackagedRuntime) {
  return runtime.worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
    return chrome.action.getBadgeText({tabId:tab.id});
  });
}

// Read-only debugger observations of the packaged code; no API wrapping or receipts.
// Fail closed if the built statements change: positions and lexical names are checked.
async function capacityRejectionProof(runtime: PackagedRuntime, expectedIds: readonly string[]) {
  const browser = await runtime.context.browser()!.newBrowserCDPSession();
  const page = await runtime.context.newCDPSession(runtime.page);
  const target = (await browser.send('Target.getTargets')).targetInfos.find(t => t.url === runtime.worker.url());
  if (!target) throw Error('Capacity worker target missing');
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId: target.targetId, flatten: false });
  let sequence = 0;
  const pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  type Pause = { callFrames: { callFrameId: string }[]; hitBreakpoints: string[] };
  let workerPause: (event: Pause) => void = () => undefined;
  browser.on('Target.receivedMessageFromTarget', event => {
    if (event.sessionId !== sessionId) return;
    const message = JSON.parse(event.message);
    if (message.id) {
      const callback = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) callback?.reject(Error('Capacity debugger command rejected'));
      else callback?.resolve(message.result);
    } else if (message.method === 'Debugger.paused') workerPause(message.params);
  });
  const send = async (method: string, params: Record<string, unknown> = {}) => {
    const id = ++sequence;
    const result = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(Error('Capacity CDP timeout: ' + method)); }, 5000);
      pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
    });
    await browser.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) });
    return result;
  };
  const workerSource = await readFile(runtime.extension + '/worker.js', 'utf8');
  const contentSource = await readFile(runtime.extension + '/content.js', 'utf8');
  const capacity = resolveV3CapacityWitness(workerSource);
  const content = resolveContentReplyDebugger(contentSource);
  if (content.version !== 3) throw Error('Current content projection unavailable');
  await send('Debugger.enable');
  await page.send('Debugger.enable');
  const branch = await send('Debugger.setBreakpointByUrl', {
    url: runtime.worker.url(), lineNumber: capacity.lineNumber, columnNumber: capacity.columnNumber,
  });
  const settlement = await page.send('Debugger.setBreakpointByUrl', {
    url: `chrome-extension://${runtime.extensionId}/content.js`,
    lineNumber: content.lineNumber, columnNumber: content.columnNumber,
    condition: content.rejectionCondition,
  });

  const bounded = <T>(label: string, install: (resolve: (value: T) => void, reject: (error: Error) => void) => void) => new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Capacity proof missing: ' + label)), 15000);
    install(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
  const rejected = bounded<unknown>('production capacity throw', (resolve, reject) => {
    workerPause = event => { void (async () => {
      try {
        if (!event.hitBreakpoints.includes(branch.breakpointId as string)) throw Error('Unexpected worker pause');
        const result = await send('Debugger.evaluateOnCallFrame', { callFrameId: event.callFrames[0].callFrameId,
          expression: capacity.expression(expectedIds, runtime.a), returnByValue: true, throwOnSideEffect: true });
        if (result.exceptionDetails) throw Error('Capacity branch locals unavailable');
        await send('Debugger.resume');
        resolve((result.result as { value: unknown }).value);
      } catch (error) {
        await send('Debugger.resume').catch(() => undefined);
        reject(error as Error);
      }
    })(); };
  });
  const completed = bounded<unknown>('original content response settlement', (resolve, reject) => {
    page.on('Debugger.paused', event => { void (async () => {
      try {
        if (!event.hitBreakpoints?.includes(settlement.breakpointId)) throw Error('Unexpected content pause');
        const result = await page.send('Debugger.evaluateOnCallFrame', { callFrameId: event.callFrames[0].callFrameId,
          expression: content.expression, returnByValue: true, throwOnSideEffect: true });
        if (result.exceptionDetails) throw Error('Content settlement locals unavailable');
        await page.send('Debugger.resume');
        resolve(result.result.value);
      } catch (error) {
        await page.send('Debugger.resume').catch(() => undefined);
        reject(error as Error);
      }
    })(); });
  });
  // Attach rejection handlers before navigation so a missing observation fails cleanly.
  const proof = Promise.all([rejected, completed]);
  void proof.catch(() => undefined);
  return { proof, close: async () => {
    await Promise.all([send('Debugger.disable'), page.send('Debugger.disable')]);
    await page.detach();
    await browser.detach();
  } };
}

// Reserved RFC2606 mock domains map only to loopback in isolated Chrome.
// Only Chrome installation permissions are seeded, never the application registry.
// This exercises production opt-in, NOT human toolbar/consent QA.
test('pre-granted reserved mock setup: native production opt-in, quiet zero, explicit confirmation, isolation, restart and revoke (NOT consent QA)', async () => {
  test.setTimeout(90_000);
  const runtime = new PackagedRuntime();
  try {
    const before = await runtime.inventory();
    await runtime.start({ pregrant: false });
    await seedBetaTelemetry(runtime);
    await grantSyntheticOrigins(runtime, [runtime.a]);
    expect((await runtime.permissions()).permissions.origins).toEqual([runtime.a+'/*']);
    expect((await runtime.permissions()).scripts).toEqual([]);
    for (const url of [`https://127.0.0.2:${new URL(runtime.a).port}/checkout/clean`, 'https://192.0.2.1/checkout/clean', 'https://othernotmapped.test/checkout/clean']) {
      const probe = await runtime.context.newPage();
      try { await expect(probe.goto(url,{timeout:5000})).rejects.toThrow('ERR_PROXY_CONNECTION_FAILED'); }
      finally { await probe.close(); }
    }
    let popup = await runtime.popup();
    await popup.click('[data-action="analyze"]');
    await popup.wait(`document.querySelector('[data-analysis-status]').textContent === 'No matching signals found. Not a safety guarantee. 0 saved · 0 page-only.'`);
    expect(await runtime.page.locator('[data-clearchoice-panel]').count()).toBe(0);
    await openPageTab(popup);
    await popup.click('[data-action="restore"]');
    expect(await runtime.page.locator('[data-clearchoice-panel]').count()).toBe(0);
    expect(await runtime.worker.evaluate(async (origin) => chrome.permissions.contains({origins:[origin+'/*']}), runtime.a)).toBe(true);
    await popup.wait(`!document.querySelector('[data-action="site-toggle"]').disabled`);
    await popup.evaluate(`document.querySelector('[data-action="site-toggle"]').addEventListener('click',e=>{window.__permissionClick={trusted:e.isTrusted,active:navigator.userActivation.isActive};});`);
    await popup.click('[data-action="site-toggle"]');
    expect(await popup.evaluate('window.__permissionClick')).toEqual({trusted:true,active:true});
    await popup.wait(`document.querySelector('[data-site-status]').textContent.startsWith('On for supported')`);
    expect((await runtime.permissions()).scripts).toHaveLength(1);
    expect((await runtime.permissions()).scripts[0].matches).toEqual([runtime.a+'/*']);
    expect(authority(await runtime.storage())).toEqual(siteAuthority(runtime.a, true));
    await popup.close();
    await runtime.page.waitForTimeout(400);
    expect(await runtime.page.locator('[data-clearchoice-panel]').count()).toBe(0);
    expect((await runtime.storage()).reviewHistory ?? []).toEqual([]);
    expect((await runtime.storage()).subscriptions ?? []).toEqual([]);
    expect(await runtime.worker.evaluate(async()=>{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});return chrome.action.getBadgeText({tabId:tab.id});})).toBe('');
    await runtime.page.goto(runtime.a+'/checkout/recurring');
    await expect(runtime.page.locator('[data-clearchoice-panel]')).toHaveCount(1);
    const history = (await runtime.storage()).reviewHistory as {id:string;origin:string}[];
    expect(history).toHaveLength(1);
    expect(history[0].origin).toBe(runtime.a);
    expect(await runtime.worker.evaluate(async()=>{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});return chrome.action.getBadgeText({tabId:tab.id});})).toBe('1');
    popup = await runtime.popup();
    await openReviewTab(popup);
    await popup.click('[data-action="review-refresh"]');
    await popup.wait(`document.querySelectorAll('[data-review-id]').length === 1`);
    await popup.click('[data-review-id] summary');
    await popup.click('[data-action="review-as-subscription"]');
    expect(await popup.evaluate(`['merchant','amount','currency','cadence'].map(n=>document.querySelector('[name="'+n+'"]').value)`)).toEqual(['','','','']);
    await popup.click('[data-subscription-action="cancel"]');
    expect((await runtime.storage()).subscriptions ?? []).toEqual([]);
    await openReviewTab(popup);
    await popup.evaluate(`document.querySelector('[data-review-id] details').open = true`);
    await popup.click('[data-action="review-as-subscription"]');
    for(const [name,value] of Object.entries({merchant:'Fake local membership',amount:'12.00',currency:'USD',cadence:'monthly'})) await popup.fill(name,value);
    await popup.click('[data-subscription-editor] [type="submit"]');
    await popup.wait(`document.querySelector('[aria-label="Subscriptions"] > [role="status"]').textContent === 'Subscription saved locally.'`);
    const subscriptions = (await runtime.storage()).subscriptions as {sourceFindingId:string}[];
    expect(subscriptions).toHaveLength(1);
    expect(subscriptions[0].sourceFindingId).toBe(history[0].id);
    await popup.close();
    await runtime.page.evaluate(()=>{document.querySelector('main')!.append(document.createElement('span'));});
    await runtime.page.waitForTimeout(400);
    expect((await runtime.storage()).reviewHistory).toHaveLength(1);
    await runtime.page.evaluate(()=>{window.history.pushState(null,'','/outside');document.querySelector('main')!.textContent='Local mock article';window.dispatchEvent(new PopStateEvent('popstate'));});
    await expect(runtime.page.locator('[data-clearchoice-panel]')).toHaveCount(0);
    await runtime.page.goto(runtime.b+'/checkout/recurring');
    await runtime.page.waitForTimeout(400);
    expect(await runtime.page.locator('[data-clearchoice-panel]').count()).toBe(0);
    expect((await runtime.storage()).reviewHistory).toHaveLength(1);
    expect(await runtime.worker.evaluate(async()=>chrome.permissions.contains({origins:['https://checkout-b.test/*']}))).toBe(false);
    const restartApi = await runtime.permissions();
    const restartStorage = await runtime.storage();
    const extensionId = runtime.extensionId;
    await runtime.restart();
    expect(await runtime.worker.evaluate(() => chrome.runtime.id)).toBe(extensionId);
    expect(new URL(runtime.worker.url()).hostname).toBe(extensionId);
    expect(await runtime.permissions()).toEqual(restartApi);
    expect((await runtime.permissions()).scripts).toHaveLength(1);
    expect(await runtime.storage()).toEqual(restartStorage);
    expect((await runtime.storage()).subscriptions).toEqual(subscriptions);
    await runtime.page.goto(runtime.a+'/checkout/recurring');
    await expect(runtime.page.locator('[data-clearchoice-panel]')).toHaveCount(1);
    expect((await runtime.storage()).reviewHistory).toHaveLength(1);
    expect(((await runtime.storage()).reviewHistory as {id:string;origin:string}[]).map(({id,origin})=>({id,origin}))).toEqual(history.map(({id,origin})=>({id,origin})));
    popup = await runtime.popup();
    await openPageTab(popup);
    await popup.wait(`!document.querySelector('[data-action="site-toggle"]').disabled`);
    await popup.click('[data-action="site-toggle"]');
    await popup.wait(`document.querySelector('[data-site-status]').textContent.includes('Detection disabled and Chrome site access removed')`);
    expect((await runtime.permissions()).scripts).toEqual([]);
    expect((await runtime.permissions()).permissions.origins).toEqual([]);
    expect(authority(await runtime.storage())).toEqual(siteAuthority(runtime.a, false));
    expect((await runtime.storage()).subscriptions).toEqual(subscriptions);
    await popup.close();
    await expect(runtime.page.locator('[data-clearchoice-panel]')).toHaveCount(0);
    expect(await badge(runtime)).toBe('');
    const revokedHistory = (await runtime.storage()).reviewHistory;
    await runtime.page.goto(runtime.a+'/checkout/identical');
    await runtime.page.waitForTimeout(500);
    expect((await runtime.storage()).reviewHistory).toEqual(revokedHistory);
    expect(await badge(runtime)).toBe('');
    expect(await runtime.page.locator('[data-clearchoice-panel]').count()).toBe(0);
    expect(await runtime.inventory()).toEqual(before);
    const finalStorage = await runtime.storage();
    await test.info().attach('real-api-readback',{body:JSON.stringify({
      scope:'Pre-granted reserved mock setup, NOT human consent QA',
      api:await runtime.permissions(), grantState:finalStorage.grantState,
      reviewIds:(finalStorage.reviewHistory as {id:string}[]).map(record=>record.id),
      subscriptions:(finalStorage.subscriptions as {id:string;sourceFindingId?:string}[]).map(({id,sourceFindingId})=>({id,sourceFindingId})),
    },null,2),contentType:'application/json'});
  } finally { await runtime.stop(); }
});

test('native packaged popup: real manual CRUD, help fallback, focus and Axe, retention selection and browser restart (NOT consent QA)', async () => {
  test.setTimeout(90_000);
  const runtime = new PackagedRuntime();
  try {
    const before = await runtime.inventory();
    await runtime.start({ pregrant: false });
    await seedBetaTelemetry(runtime);
    let popup = await runtime.popup();
    await openSavedTab(popup);
    await popup.click('[data-subscription-action="add"]');
    for(const [name,value] of Object.entries({merchant:'Netflix',amount:'12.00',currency:'USD',cadence:'monthly'})) await popup.fill(name,value);
    await popup.evaluate(await readFile('node_modules/axe-core/axe.min.js','utf8'));
    expect(await popup.evaluate(`axe.run().then(r=>r.violations.filter(v=>['serious','critical'].includes(v.impact)).map(v=>v.id))`)).toEqual([]);
    await popup.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
    await popup.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
    expect(await popup.evaluate(`document.activeElement.tagName !== 'BODY' && document.activeElement.matches(':focus-visible')`)).toBe(true);
    expect((await runtime.storage()).subscriptions ?? []).toEqual([]);
    await popup.click('[data-subscription-editor] [type="submit"]');
    await popup.wait(`document.querySelector('[aria-label="Subscriptions"] > [role="status"]').textContent === 'Subscription saved locally.'`);
    const saved = (await runtime.storage()).subscriptions as {id:string;merchant:string;sourceFindingId?:string}[];
    expect(saved).toHaveLength(1);
    expect(saved[0]).not.toHaveProperty('sourceFindingId');
    await popup.click('[data-subscription-action="help"]');
    await popup.wait(`document.querySelector('[data-subscription-list]').textContent.includes('No known provider site; check your billing provider')`);
    expect(await popup.evaluate(`document.querySelectorAll('[data-subscription-list] a').length`)).toBe(0);
    await popup.click('[data-subscription-action="edit"]');
    await popup.fill('merchant','Fake edited merchant');
    await popup.click('[data-subscription-editor] [type="submit"]');
    await popup.wait(`document.querySelector('[aria-label="Subscriptions"] > [role="status"]').textContent === 'Subscription saved locally.'`);
    const edited = (await runtime.storage()).subscriptions as {id:string;merchant:string}[];
    expect(edited[0].id).toBe(saved[0].id);
    expect(edited[0].merchant).toBe('Fake edited merchant');
    await selectRetention(runtime, popup, '7');
    expect((await runtime.storage()).retentionPolicy).toBe(7);
    await popup.close();
    await runtime.restart();
    expect((await runtime.storage()).subscriptions).toEqual(edited);
    expect((await runtime.storage()).retentionPolicy).toBe(7);
    popup = await runtime.popup();
    await openSavedTab(popup);
    await popup.click('[data-subscription-action="delete"]');
    await popup.click('[data-subscription-action="cancel"]');
    expect((await runtime.storage()).subscriptions).toEqual(edited);
    await popup.click('[data-subscription-action="delete"]');
    await popup.click('[data-subscription-action="confirm-delete"]');
    await popup.wait(`document.querySelector('[aria-label="Subscriptions"] > [role="status"]').textContent === 'Subscription deleted locally.'`);
    expect((await runtime.storage()).subscriptions).toEqual([]);
    expect(await popup.evaluate(`document.activeElement.dataset.subscriptionAction`)).toBe('add');
    expect(await runtime.inventory()).toEqual(before);
  } finally { await runtime.stop(); }
});

test('no-host native openPopup Analyze honestly denies without activeTab (NOT human toolbar QA)', async () => {
  test.setTimeout(60_000);
  const runtime = new PackagedRuntime();
  try {
    const before = await runtime.inventory();
    await runtime.start({ pregrant: false });
    await seedBetaTelemetry(runtime);
    expect((await runtime.permissions()).permissions.origins).toEqual([]);
    expect((await runtime.permissions()).scripts).toEqual([]);
    expect((await runtime.storage()).grantState ?? emptyAuthority()).toEqual(emptyAuthority());
    await runtime.page.goto(runtime.a+'/checkout/recurring');
    const popup = await runtime.popup();
    await popup.click('[data-action="analyze"]');
    // openPopup() is real Chrome UI, but unlike a human toolbar invocation it does
    // not acquire activeTab. Never seed a host grant to turn this denial into success.
    await popup.wait(`document.querySelector('[data-analysis-status]').textContent.startsWith('Chrome does not allow ClearChoice to analyze this page.')`);
    await expect(runtime.page.locator('[data-clearchoice-panel]')).toHaveCount(0);
    expect((await runtime.storage()).reviewHistory ?? []).toEqual([]);
    expect(await badge(runtime)).toBe('');
    expect((await runtime.permissions()).permissions.origins).toEqual([]);
    expect((await runtime.permissions()).scripts).toEqual([]);
    expect((await runtime.storage()).grantState ?? emptyAuthority()).toEqual(emptyAuthority());
    expect((await runtime.storage()).subscriptions ?? []).toEqual([]);
    await popup.close();
    expect(await runtime.inventory()).toEqual(before);
  } finally { await runtime.stop(); }
});

// Synthetic timestamps/capacity below use genuine storage.local, not API replacements.
// Neither fixture proves elapsed time, 500 production observations, or human consent.
test('pre-granted packaged pruning of synthetic aged production finding preserves explicit subscription and receipts across restart (NOT elapsed-time/consent QA)', async () => {
  test.setTimeout(90_000);
  const runtime = new PackagedRuntime();
  try {
    const before = await runtime.inventory();
    await runtime.start({ pregrant: false });
    await seedBetaTelemetry(runtime);
    await grantSyntheticOrigins(runtime, [runtime.a]);
    let popup = await runtime.popup();
    await openPageTab(popup);
    await popup.wait(`!document.querySelector('[data-action="site-toggle"]').disabled`);
    await popup.click('[data-action="site-toggle"]');
    await popup.wait(`document.querySelector('[data-site-status]').textContent.startsWith('On for supported')`);
    await popup.close();
    await runtime.page.goto(runtime.a+'/checkout/recurring');
    await expect(runtime.page.locator('[data-clearchoice-panel]')).toHaveCount(1);
    const original = (await runtime.storage()).reviewHistory as FindingRecord[];
    expect(original).toHaveLength(1);
    popup = await runtime.popup();
    await openReviewTab(popup);
    await popup.click('[data-action="review-refresh"]');
    await popup.wait(`document.querySelectorAll('[data-review-id]').length === 1`);
    await popup.click('[data-review-id] summary');
    await popup.click('[data-action="review-as-subscription"]');
    for (const [name,value] of Object.entries({merchant:'Local pruning membership',amount:'12.00',currency:'USD',cadence:'monthly'})) await popup.fill(name,value);
    await popup.click('[data-subscription-editor] [type="submit"]');
    await popup.wait(`document.querySelector('[aria-label="Subscriptions"] > [role="status"]').textContent === 'Subscription saved locally.'`);
    const saved = await runtime.storage();
    expect(saved.subscriptions).toHaveLength(1);
    expect((saved.subscriptions as {sourceFindingId:string}[])[0].sourceFindingId).toBe(original[0].id);
    expect(saved.receipts).toHaveLength(1);
    await popup.close();
    await runtime.page.goto(runtime.a+'/checkout/clean');
    await runtime.page.waitForTimeout(500);
    await expect(runtime.page.locator('[data-clearchoice-panel]')).toHaveCount(0);
    // Production cutoff is latestSeen <= now - policy * 86_400_000 (UTC ms).
    // Eight days is deliberately beyond seven, NOT an exact-boundary clock test.
    const aged = await runtime.worker.evaluate(async () => {
      const {reviewHistory} = await chrome.storage.local.get('reviewHistory');
      const timestamp = new Date(Date.now() - 8 * 86_400_000).toISOString();
      const records = (reviewHistory as FindingRecord[]).map(record => ({...record,firstSeen:timestamp,latestSeen:timestamp}));
      await chrome.storage.local.set({reviewHistory:records});
      return records;
    });
    expect(isFindingHistory(aged)).toBe(true);
    expect((await runtime.storage()).reviewHistory).toEqual(aged);
    expect(aged[0].id).toBe(original[0].id);
    popup = await runtime.popup();
    await selectRetention(runtime, popup, '7');
    const pruned = await runtime.storage();
    expect(pruned.reviewHistory).toEqual([]);
    expect(pruned.retentionPolicy).toBe(7);
    expect(pruned.subscriptions).toEqual(saved.subscriptions);
    // setRetentionPolicy/readReviewSnapshot prune history only, not receipts.
    expect(pruned.receipts).toEqual(saved.receipts);
    expect(pruned.grantState).toEqual(saved.grantState);
    await popup.close();
    const api = await runtime.permissions();
    const extensionId = runtime.extensionId;
    await runtime.restart();
    expect(await runtime.worker.evaluate(() => chrome.runtime.id)).toBe(extensionId);
    expect(await runtime.storage()).toEqual(pruned);
    expect(await runtime.permissions()).toEqual(api);
    popup = await runtime.popup();
    await popup.wait(`document.querySelector('[data-review-retention]').value === '7'`);
    expect((await runtime.storage()).reviewHistory).toEqual([]);
    expect((await runtime.storage()).subscriptions).toEqual(saved.subscriptions);
    await popup.close();
    expect(await runtime.inventory()).toEqual(before);
    await test.info().attach('synthetic-aging-real-api-readback',{body:JSON.stringify({scope:'Synthetic eight-day timestamps on same production finding; NOT elapsed-time or consent QA',findingId:original[0].id,historyCount:0,policy:7,subscriptionPreserved:true,receiptsPreserved:true,restartPreserved:true}),contentType:'application/json'});
  } finally { await runtime.stop(); }
});

test('pre-granted packaged synthetic 500-record capacity rejects real distinct observation without mutation and recovers after space is freed (NOT 500 production observations/consent QA)', async () => {
  test.setTimeout(90_000);
  const runtime = new PackagedRuntime();
  try {
    const before = await runtime.inventory();
    await runtime.start({ pregrant: false });
    await seedBetaTelemetry(runtime);
    await grantSyntheticOrigins(runtime, [runtime.a]);
    let popup = await runtime.popup();
    await openPageTab(popup);
    await popup.wait(`!document.querySelector('[data-action="site-toggle"]').disabled`);
    await popup.click('[data-action="site-toggle"]');
    await popup.wait(`document.querySelector('[data-site-status]').textContent.startsWith('On for supported')`);
    await popup.close();
    await runtime.page.goto(runtime.a+'/checkout/recurring');
    await expect(runtime.page.locator('[data-clearchoice-panel]')).toHaveCount(1);
    const seed = ((await runtime.storage()).reviewHistory as FindingRecord[])[0];
    popup = await runtime.popup();
    await selectRetention(runtime, popup, 'never');
    expect((await runtime.storage()).retentionPolicy).toBe('never');
    await popup.close();
    await runtime.page.goto(runtime.a+'/checkout/clean');
    await runtime.page.waitForTimeout(500);
    await expect(runtime.page.locator('[data-clearchoice-panel]')).toHaveCount(0);
    const sha = (value: string) => createHash('sha256').update(value).digest('hex');
    // Derived screened evidence and IDs follow production hashing. Preserve the
    // authentic ordinal-1 seed; identical route's ordinal-2 identity is absent.
    const capacity = [seed,...Array.from({length:499},(_,index) => {
      const screenedExcerpt = `Local synthetic membership ${index + 1} renews at $12.00 per month.`;
      const opaqueFingerprint = sha(`${seed.kind}\u0000${seed.reason}\u0000${screenedExcerpt}`);
      const id = `f_${sha(JSON.stringify([seed.origin,opaqueFingerprint,1]))}`;
      return {...seed,id,screenedExcerpt,opaqueFingerprint,ordinal:1};
    })];
    expect(isFindingHistory(capacity)).toBe(true);
    expect(capacity).toHaveLength(500);
    const newId = `f_${sha(JSON.stringify([seed.origin,seed.opaqueFingerprint,2]))}`;
    expect(capacity.some(record => record.id === newId)).toBe(false);
    const authentic = await runtime.storage();
    const api = await runtime.permissions();
    await runtime.worker.evaluate(async (reviewHistory) => {await chrome.storage.local.set({reviewHistory});},capacity);
    const full = await runtime.storage();
    expect(full).toEqual({...authentic,reviewHistory:capacity});
    // Passive real-message observation only: do not replace sendMessage/listeners
    // or synthesize a batch/acknowledgement. Production worker validates fingerprints.
    await runtime.worker.evaluate(({ origin, fixture }) => {
      const state = globalThis as typeof globalThis & {finishCapacityProof?: (requestId: string, generation: number, tabId: number | undefined) => boolean};
      if (state.finishCapacityProof) throw Error('Capacity sender observation already exists');
      let matchingCount = 0;
      let proof: { requestId: unknown; generation: unknown; tabId: number | undefined; owned: boolean } | undefined;
      const listener = (message: unknown, sender: chrome.runtime.MessageSender) => {
        const request = message as { type?: string; version?: number; generation?: number; batch?: {version?: number; requestId?: string; findings?: unknown[]} } | null;
        if (request?.type === 'CLEARCHOICE_AUTO_SUBMIT' && request.version === 2 && request.batch?.version === 3
          && Array.isArray(request.batch.findings) && request.batch.findings.length === 2 && matchingCount < 2) {
          matchingCount++;
          proof = { requestId: request.batch.requestId, generation: request.generation, tabId: sender.tab?.id,
            owned: sender.frameId === 0 && sender.origin === origin && sender.url === fixture
              && typeof sender.documentId === 'string' && sender.documentId.length > 0 };
        }
        return false;
      };
      state.finishCapacityProof = (requestId, generation, tabId) => {
        chrome.runtime.onMessage.removeListener(listener);
        delete state.finishCapacityProof;
        return matchingCount === 1 && !!proof && proof.owned && Number.isInteger(tabId) && proof.tabId === tabId
          && proof.requestId === requestId && proof.generation === generation;
      };
      chrome.runtime.onMessage.addListener(listener);
    }, { origin: runtime.a, fixture: runtime.a + '/checkout/identical' });
    const diagnostic = await capacityRejectionProof(runtime, [seed.id, newId]);
    try {
      await runtime.page.goto(runtime.a+'/checkout/identical');
      const [rejection, completion] = await diagnostic.proof;
      expect(isCorrelatedCapacityRefusal(rejection, completion, { origin: runtime.a, generation: 1, count: 2 })).toBe(true);
      const observed = await runtime.worker.evaluate(async ({requestId, generation}) => {
        const state = globalThis as typeof globalThis & {finishCapacityProof?: (id: string, g: number, tabId: number | undefined) => boolean};
        const tabs = await chrome.tabs.query({active: true, currentWindow: true});
        return state.finishCapacityProof?.(requestId, generation, tabs.length === 1 ? tabs[0].id : undefined) === true;
      }, completion as { requestId: string; generation: number });
      expect(observed).toBe(true);
      expect(runtime.page.url() === runtime.a+'/checkout/identical').toBe(true);
    } finally { await diagnostic.close(); }
    await expect(runtime.page.locator('[data-clearchoice-panel]')).toHaveCount(0);
    expect(await badge(runtime)).toBe('');
    expect(await runtime.storage()).toEqual(full);
    expect(await runtime.permissions()).toEqual(api);
    await runtime.page.goto(runtime.a+'/checkout/clean');
    await runtime.page.waitForTimeout(500);
    await runtime.worker.evaluate(async (record) => {await chrome.storage.local.set({reviewHistory:[record]});},seed);
    expect(await runtime.storage()).toEqual({...full,reviewHistory:[seed]});
    await runtime.page.goto(runtime.a+'/checkout/identical');
    await expect(runtime.page.locator('[data-clearchoice-panel] article')).toHaveCount(2);
    await expect.poll(() => badge(runtime)).toBe('2');
    const recovered = await runtime.storage();
    const records = recovered.reviewHistory as FindingRecord[];
    expect(isFindingHistory(records)).toBe(true);
    expect(records).toHaveLength(2);
    expect(records.map(record=>record.id).sort()).toEqual([seed.id,newId].sort());
    expect(records.find(record=>record.id === seed.id)?.firstSeen).toBe(seed.firstSeen);
    expect(recovered.receipts).toHaveLength((full.receipts as unknown[]).length+1);
    expect((recovered.receipts as unknown[]).slice(0,-1)).toEqual(full.receipts);
    expect(recovered.subscriptions).toEqual(full.subscriptions);
    expect(recovered.grantState).toEqual(full.grantState);
    expect(recovered.retentionPolicy).toBe('never');
    expect(await runtime.permissions()).toEqual(api);
    expect(await runtime.inventory()).toEqual(before);
    await test.info().attach('synthetic-capacity-real-api-readback',{body:JSON.stringify({scope:'499 derived schema-valid records plus one authentic seed; NOT 500 production observations or consent QA',preloadedCount:500,projectedCount:501,correlatedRefusal:true,distinctObservationSeen:true,rejectedStateUnchanged:true,rejectedPanelCount:0,rejectedBadgeEmpty:true,recoveredCount:2}),contentType:'application/json'});
  } finally { await runtime.stop(); }
});

test('pre-granted identical findings stay distinct; actual unsupported Analyze is quiet (NOT consent QA)', async () => {
  test.setTimeout(60_000);
  const runtime = new PackagedRuntime();
  try {
    const before = await runtime.inventory();
    await runtime.start({ pregrant: false });
    await seedBetaTelemetry(runtime);
    await grantSyntheticOrigins(runtime, [runtime.a]);
    let popup = await runtime.popup();
    await openPageTab(popup);
    await popup.wait(`!document.querySelector('[data-action="site-toggle"]').disabled`);
    await popup.click('[data-action="site-toggle"]');
    await popup.wait(`document.querySelector('[data-site-status]').textContent.startsWith('On for supported')`);
    await popup.close();
    await runtime.page.goto(runtime.a+'/checkout/identical');
    await expect(runtime.page.locator('[data-clearchoice-panel] article')).toHaveCount(2);
    const records = (await runtime.storage()).reviewHistory as {id:string;ordinal:number;screenedExcerpt:string;opaqueFingerprint:string}[];
    expect(records).toHaveLength(2);
    expect(new Set(records.map(record=>record.id)).size).toBe(2);
    expect(records.map(record=>record.ordinal).sort()).toEqual([1,2]);
    expect(new Set(records.map(record=>record.screenedExcerpt)).size).toBe(1);
    expect(new Set(records.map(record=>record.opaqueFingerprint)).size).toBe(1);
    expect(await badge(runtime)).toBe('2');
    expect((await runtime.storage()).subscriptions ?? []).toEqual([]);
    await runtime.page.goto(runtime.a+'/outside');
    popup = await runtime.popup();
    await popup.click('[data-action="analyze"]');
    await popup.wait(`document.querySelector('[data-analysis-status]').textContent === 'Not a supported checkout page. Open a checkout page to analyze.'`);
    await expect(runtime.page.locator('[data-clearchoice-panel]')).toHaveCount(0);
    expect(await badge(runtime)).toBe('');
    expect((await runtime.storage()).reviewHistory).toEqual(records);
    expect((await runtime.storage()).subscriptions ?? []).toEqual([]);
    await popup.close();
    expect(await runtime.inventory()).toEqual(before);
  } finally { await runtime.stop(); }
});
