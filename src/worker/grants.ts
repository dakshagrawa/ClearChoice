import { isGrantOrigin, loadGrantState, saveGrantState as saveStoredGrantState, migrateGrantState } from '../shared/storage';
import { consentDecision, manualConsentAllowed, nextGeneration } from '../shared/consent-policy';
import { CLEARCHOICE_DISABLE } from '../shared/messages';
import type { GrantState } from '../shared/storage';
import type { createWorkerStore } from './store';

type Queue = Pick<ReturnType<typeof createWorkerStore>, 'enqueue'>;
const prefix = 'clearchoice-site-';
const match = (origin: string) => `${origin}/*`;

async function saveGrantState(state: GrantState, beforeWrite?: () => boolean): Promise<void> {
  // Chrome returns origin dictionaries in key order. Keep their wire order
  // canonical so strict persisted readback does not reject a new earlier origin.
  const ordered = <T>(entries: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  await saveStoredGrantState({ ...state, sites: ordered(state.sites), grants: ordered(state.grants) }, beforeWrite);
}

async function scriptId(origin: string): Promise<string> {
  const bytes = new TextEncoder().encode(origin);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return prefix + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function registered(origin: string, id: string): Promise<boolean> {
  const scripts = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
  return scripts.length === 1 && scripts[0].id === id && scripts[0].matches?.length === 1
    && scripts[0].matches[0] === match(origin) && scripts[0].js?.length === 1
    && scripts[0].js[0] === 'content.js' && scripts[0].allFrames === false
    && scripts[0].persistAcrossSessions === true && scripts[0].world === 'ISOLATED';
}

async function unregister(id: string): Promise<void> {
  const scripts = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
  if (scripts.length) await chrome.scripting.unregisterContentScripts({ ids: [id] });
}

export function createGrantManager(store: Queue) {
  // A failed browser/storage cleanup must not authorize an old scan in this worker.
  const locallyDisabled = new Set<string>();
  let globalVeto = false;
  let globalDenial = Symbol();
  let revision = 0;
  let known: GrantState | undefined;
  let cleanupBarrier: Promise<void> = Promise.resolve();
  async function readState(): Promise<GrantState> { const state = await loadGrantState(); known = state; return state; }
  function veto(origin?: string): void {
    revision++;
    if (origin) { locallyDisabled.add(origin); provisionalOwners.delete(origin); }
    else { globalDenial = Symbol(); globalVeto = true; provisionalOwners.clear(); }
  }
  // Never restored from storage. The journal records unfinished work, not consent.
  const provisionalOwners = new Map<string, { generation: number; current: () => Promise<boolean> }>();
  async function enabled(origin: string, generation: number, policyGeneration?: number): Promise<boolean> {
    if (!isGrantOrigin(origin) || locallyDisabled.has(origin) || !Number.isSafeInteger(generation) || generation < 1) return false;
    const captured = revision;
    const state = await readState();
    if (globalVeto || (policyGeneration !== undefined && state.generation !== policyGeneration) || consentDecision(state, origin) !== 'allow') return false;
    const grant = state.grants[origin];
    const owner = provisionalOwners.get(origin);
    const current = async () => captured === revision && !globalVeto && !locallyDisabled.has(origin) && ((!grant?.provisional && !owner)
      || (owner?.generation === generation && provisionalOwners.get(origin) === owner && await owner.current()
        && provisionalOwners.get(origin) === owner && !locallyDisabled.has(origin)));
    return grant?.enabled === true && grant.generation === generation && await current()
      && await chrome.permissions.contains({ origins: [match(origin)] })
      && await registered(origin, await scriptId(origin)) && await current();
  }

  async function disable(origin: string, reason: 'exclude' | 'uncertain' | 'pause' = 'exclude'): Promise<void> {
    if (!isGrantOrigin(origin)) throw new Error('Invalid HTTP(S) origin');
    if (reason !== 'pause') locallyDisabled.add(origin);
    provisionalOwners.delete(origin);
    let failure: unknown;
    let failed = false;
    let storageFailed = false;
    try {
      const state = await readState();
      const previous = state.grants[origin];
      if (reason !== 'pause') {
        const generation = nextGeneration(state.generation);
        const next: GrantState = { ...state, generation,
          sites: { ...state.sites, [origin]: { decision: reason === 'exclude' ? 'exclude' : (state.sites[origin]?.decision === 'exclude' ? 'exclude' : 'legacy-blocked'), generation } },
          grants: { ...state.grants, [origin]: { enabled: false, generation: previous ? nextGeneration(previous.generation) : 1 } } };
        await saveGrantState(next); known = next;
      }
    } catch (error) { failure = error; failed = true; storageFailed = true; }
    try { await unregister(await scriptId(origin)); }
    catch (error) { if (!failed) { failure = error; failed = true; } }
    // Even a failed storage or scripting operation must not skip best-effort UI cleanup.
    try {
      const tabs = await chrome.tabs.query({});
      await Promise.all(tabs.filter((tab) => tab.id !== undefined).map(async (tab) => {
        const tabId = tab.id!;
        const tabOrigin = (() => { try { return typeof tab.url === 'string' ? new URL(tab.url).origin : undefined; } catch { return undefined; } })();
        const automaticKey = `clearchoice.automatic.${tabId}`;
        const manualKey = `clearchoice.document.${tabId}`;
        let tracked = false;
        for (const key of [automaticKey, manualKey]) {
          try {
            const record: unknown = (await chrome.storage.session.get(key))[key];
            if (typeof record !== 'object' || record === null || Array.isArray(record)) continue;
            const fields = record as Record<string, unknown>;
            if (Object.keys(fields).length !== 3 || fields.tabId !== tabId || fields.origin !== origin
              || typeof fields.documentId !== 'string' || fields.documentId.length === 0) continue;
            tracked = true;
            try { await chrome.tabs.sendMessage(tabId, { type: CLEARCHOICE_DISABLE }, { documentId: fields.documentId }); }
            catch { /* The exact document may have closed. */ }
            if (key === automaticKey) await chrome.storage.session.remove(key);
          } catch { /* Continue independently for the other document record. */ }
        }
        if (tabOrigin === origin || (tabOrigin === undefined && tracked)) {
          try { await chrome.action.setBadgeText({ tabId, text: '' }); } catch { /* Best effort. */ }
        }
      }));
    } catch { /* Badge and message cleanup are best effort; the persisted grant is disabled when storage succeeds. */ }
    if (storageFailed) {
      throw new Error(`Revocation could not be confirmed for ${origin}. In Chrome settings, remove site access for ${origin} before restarting the browser; a worker restart may restore previous consent or resume future-site approval.`, { cause: failure });
    }
    if (failed) throw failure;
  }

  // Independent of local policy/history reads and their mutation queue. Never
  // infer consent or manufacture a replacement envelope from cleanup evidence.
  async function cleanupOwned(): Promise<void> {
    const results = await Promise.allSettled([
      (async () => {
        const scripts = await chrome.scripting.getRegisteredContentScripts();
        const ids = scripts.filter(script => /^clearchoice-site-[a-f0-9]{64}$/.test(script.id)).map(script => script.id);
        if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
      })(),
      (async () => {
        const session = await chrome.storage.session.get(null);
        const records = await Promise.allSettled(Object.entries(session).map(async ([key, value]) => {
          const owned = /^clearchoice\.(automatic|document)\.(\d+)$/.exec(key);
          if (!owned || typeof value !== 'object' || value === null || Array.isArray(value)) return;
          const record = value as Record<string, unknown>;
          if (Object.keys(record).length !== 3 || !Number.isSafeInteger(record.tabId)
            || String(record.tabId) !== owned[2] || !isGrantOrigin(record.origin)
            || typeof record.documentId !== 'string' || !record.documentId) return;
          try { await chrome.tabs.sendMessage(record.tabId as number, { type: CLEARCHOICE_DISABLE }, { documentId: record.documentId }); }
          catch { /* Exact document may have closed. */ }
          if (owned[1] === 'automatic') await chrome.storage.session.remove(key);
          try { await chrome.action.setBadgeText({ tabId: record.tabId as number, text: '' }); }
          catch { /* Display cleanup is best effort. */ }
        }));
        if (records.some(result => result.status === 'rejected')) throw new Error('Revocation cleanup failed');
      })(),
    ]);
    if (results.some(result => result.status === 'rejected')) throw new Error('Revocation cleanup failed');
  }

  return {
    veto,
    scanningOff(): boolean { return globalVeto || known?.global === 'off'; },
    knownEnableEligible(): boolean { return !!known && known.global !== 'off' && !globalVeto; },
    policy(): Promise<GrantState> { return readState(); },
    async manualAllowed(origin: string, generation?: number): Promise<boolean> {
      const captured = revision;
      if (globalVeto || locallyDisabled.has(origin)) return false;
      const state = await readState();
      return captured === revision && !globalVeto && !locallyDisabled.has(origin)
        && (generation === undefined || state.generation === generation) && manualConsentAllowed(state, origin);
    },
    setPolicy(change: { global?: 'on' | 'off'; futureSites?: 'ask' | 'approve' }, options: { persist?: boolean; emergency?: boolean } = {}): Promise<GrantState> {
      if (change.global === 'off') veto();
      else revision++;
      const denialAtInvocation = globalDenial;
      let emergencyFailed: Promise<boolean> = Promise.resolve(false);
      if (change.global === 'off' && options.emergency) {
        // Start now, not behind a potentially stuck history/initialization job.
        const cleanup = cleanupOwned();
        emergencyFailed = cleanup.then(() => false, () => true);
        cleanupBarrier = Promise.allSettled([cleanupBarrier, cleanup]).then(() => undefined);
      }
      const barrier = cleanupBarrier;
      if (options.persist === false) return barrier.then(() => { throw new Error('Revocation could not be confirmed: readiness unavailable'); });
      return store.enqueue(async () => {
        // Later On cannot confirm while older emergency cleanup can still act.
        if (change.global !== 'off') await barrier;
        const state = await readState();
        if (state.global === 'off' && change.futureSites === 'approve') throw new Error('Turn on globally first');
        let next = state;
        let persistenceFailure: unknown;
        let persistenceFailed = false;
        try {
          next = { ...state, ...change, generation: nextGeneration(state.generation) };
          const current = () => change.global !== 'on' || globalDenial === denialAtInvocation;
          await saveGrantState(next, current);
          known = next;
        }
        catch (error) { persistenceFailed = true; persistenceFailure = error; }
        if (change.global === 'off') {
          // These cleanups can write uncertainty blocks; keep them sequential even
          // inside our single outer queue callback to avoid stale-envelope races.
          let cleanupFailed = await emergencyFailed;
          const cleanupOrigins = new Set([...Object.keys(state.grants), ...Object.keys(state.sites)]);
          try {
            for (const tab of await chrome.tabs.query({})) {
              try { if (tab.url && isGrantOrigin(new URL(tab.url).origin)) cleanupOrigins.add(new URL(tab.url).origin); } catch { /* Unsupported tab. */ }
            }
          } catch { /* Persisted policy still vetoes scanning; continue known-document cleanup. */ }
          try {
            const session = await chrome.storage.session.get(null);
            for (const [key, value] of Object.entries(session)) {
              if (!/^clearchoice\.(?:automatic|document)\.\d+$/.test(key) || typeof value !== 'object' || value === null) continue;
              const record = value as Record<string, unknown>;
              if (Object.keys(record).length === 3 && Number.isSafeInteger(record.tabId)
                && typeof record.documentId === 'string' && isGrantOrigin(record.origin)) cleanupOrigins.add(record.origin);
            }
          } catch { /* Best effort; live-tab and saved-origin cleanup remains independent. */ }
          for (const origin of cleanupOrigins) {
            try { await disable(origin, state.grants[origin]?.provisional ? 'uncertain' : 'pause'); }
            catch { cleanupFailed = true; }
          }
          if (persistenceFailed) throw new Error('Revocation could not be confirmed: global Off was not durably saved; remove browser access before restarting.', { cause: persistenceFailure });
          if (cleanupFailed) throw new Error('Revocation cleanup failed');
        }
        if (persistenceFailed) throw persistenceFailure;
        const result = await readState();
        // A persisted write alone does not authorize scanning; confirm the final policy.
        if (change.global === 'on') {
          if (globalDenial !== denialAtInvocation || result.global !== 'on' || result.generation !== next.generation) throw new Error('Consent changed');
          globalVeto = false;
        }
        return result;
      });
    },
    /** Caller must hold exact-origin permission; newly enabled grants require completeEnable after bootstrap. */
    enable(origin: string, stillActive?: () => Promise<boolean>, automatic = false): Promise<{ generation: number; newlyEnabled: boolean }> {
      return store.enqueue(async () => {
        if (!isGrantOrigin(origin)) throw new Error('Invalid HTTP(S) origin');
        if (stillActive && !await stillActive()) throw new Error('Active site changed');
        const id = await scriptId(origin);
        let state = await readState();
        const captured = revision;
        if (globalVeto || state.global === 'off' || (automatic && (locallyDisabled.has(origin) || consentDecision(state, origin) !== 'allow'))) throw new Error('Consent denied');
        if (!await chrome.permissions.contains({ origins: [match(origin)] })) {
          if (state.grants[origin]?.enabled) await disable(origin, 'uncertain');
          else await unregister(id);
          throw new Error('Origin permission not granted');
        }
        if (captured !== revision || globalVeto) throw new Error('Consent changed');
        const policyChanged = !automatic && (state.global === 'unset' || state.sites[origin]?.decision !== 'allow' || locallyDisabled.has(origin));
        if (policyChanged) {
          const generation = nextGeneration(state.generation);
          state = { ...state, global: 'on', generation, sites: { ...state.sites, [origin]: { decision: 'allow', generation } } };
          // Commit fresh approval together with its provisional activation below.
          // A crash before that write must not leave an unattended-enrollable allow.
          if (captured !== revision || globalVeto) throw new Error('Consent changed');
        }
        if (!policyChanged && state.grants[origin]?.enabled && !state.grants[origin].provisional && !locallyDisabled.has(origin) && await registered(origin, id)) {
          if (stillActive && !await stillActive()) throw new Error('Active site changed');
          return { generation: state.grants[origin].generation, newlyEnabled: false };
        }
        // Never leave a mismatched/old registration active while enabling.
        await unregister(id);
        const previous = state.grants[origin]?.generation ?? 0;
        if (previous === Number.MAX_SAFE_INTEGER) throw new Error('Grant generation exhausted');
        try {
          if (stillActive && !await stillActive()) throw new Error('Active site changed');
          await chrome.scripting.registerContentScripts([{ id, matches: [match(origin)], js: ['content.js'], allFrames: false, persistAcrossSessions: true, world: 'ISOLATED' }]);
          if (stillActive && !await stillActive()) throw new Error('Active site changed');
          await saveGrantState({ ...state, grants: { ...state.grants, [origin]: { enabled: true, generation: previous + 1, provisional: true } } });
          if (captured !== revision || globalVeto || (stillActive && !await stillActive())) throw new Error('Consent changed');
          provisionalOwners.set(origin, { generation: previous + 1, current: stillActive ?? (async () => true) });
          locallyDisabled.delete(origin);
          return { generation: previous + 1, newlyEnabled: true };
        } catch (error) {
          locallyDisabled.add(origin);
          // If a former grant was enabled, invalidate it before reporting failure.
          if (state.grants[origin]?.enabled) {
            try { await saveGrantState({ ...state, grants: { ...state.grants, [origin]: { enabled: false, generation: previous + 1 } } }); } catch { /* A missing script still fails isEnabled. */ }
          }
          try { await unregister(id); } catch { /* Reconciliation cleans up orphans on restart. */ }
          throw error;
        }
      });
    },
    completeEnable(origin: string, generation: number): Promise<void> {
      return store.enqueue(async () => {
        const state = await loadGrantState();
        const grant = state.grants[origin];
        const owner = provisionalOwners.get(origin);
        if (!owner || owner.generation !== generation || !grant?.provisional || grant.generation !== generation || !await enabled(origin, generation))
          throw new Error('Enable no longer authorized');
        await saveGrantState({ ...state, grants: { ...state.grants, [origin]: { enabled: true, generation } } });
        // The completion write is not atomic with cancellation. Keep its captured
        // owner authoritative until the post-write checkpoint has passed.
        if (provisionalOwners.get(origin) !== owner || !await owner.current().catch(() => false)
          || provisionalOwners.get(origin) !== owner) {
          if (provisionalOwners.get(origin) === owner) locallyDisabled.add(origin);
          const latest = await loadGrantState();
          if (latest.grants[origin]?.generation === generation) {
            // Already inside the queue: enqueueing rollback here would deadlock.
            await disable(origin, 'uncertain');
          }
          throw new Error('Enable no longer authorized');
        }
        provisionalOwners.delete(origin);
      });
    },
    rollbackEnable(origin: string, generation: number): Promise<void> {
      // Veto reads immediately, even when cleanup waits behind history work.
      if (provisionalOwners.get(origin)?.generation === generation) {
        locallyDisabled.add(origin);
        provisionalOwners.delete(origin);
      }
      return store.enqueue(async () => {
        const state = await loadGrantState();
        // A newer operation owns this site now; never revoke that operation's grant.
        if (state.grants[origin]?.generation !== generation || !state.grants[origin].enabled) return;
        await disable(origin, 'uncertain');
      });
    },
    revoke(origin: string): Promise<void> { veto(origin); return store.enqueue(() => disable(origin)); },
    // Read-only so it can run in upsertFindings' queued beforeCommit checkpoint (Task 9).
    // Calling enqueue here would deadlock that callback against itself.
    isEnabled(origin: string, generation: number, policyGeneration?: number): Promise<boolean> { return enabled(origin, generation, policyGeneration); },
    reconcile(): Promise<void> {
      return store.enqueue(async () => {
        let state: GrantState;
        try { state = await migrateGrantState(); known = state; }
        catch (error) {
          if (error instanceof Error && error.message === 'Corrupt grant state') {
            // Stored ownership cannot be trusted; remove only our registered scripts.
            const owned = (await chrome.scripting.getRegisteredContentScripts()).filter((script) => script.id.startsWith(prefix));
            await Promise.allSettled(owned.map((script) => unregister(script.id)));
          }
          throw error;
        }
        const scripts = await chrome.scripting.getRegisteredContentScripts();
        for (const [origin, grant] of Object.entries(state.grants)) {
          if (grant.provisional) { await disable(origin, 'uncertain'); continue; }
          if (state.global === 'off' || consentDecision(state, origin) !== 'allow') { await unregister(await scriptId(origin)); continue; }
          if (grant.enabled && (grant.provisional || !await chrome.permissions.contains({ origins: [match(origin)] })
            || !await registered(origin, await scriptId(origin)))) await disable(origin, 'uncertain');
        }
        const updated = await loadGrantState();
        for (const script of scripts.filter((item) => item.id.startsWith(prefix))) {
          const owners = await Promise.all(Object.keys(updated.grants).filter((origin) => updated.grants[origin].enabled).map(async (origin) => await scriptId(origin)));
          if (!owners.includes(script.id)) await unregister(script.id);
        }
      });
    },
    /** Invoke only for Chrome's permission-removal event; never remove another site's access. */
    onRemoved(_origins: string[]): Promise<void> {
      // Event patterns can be broader than a saved site; inspect current permissions instead.
      void _origins;
      return store.enqueue(async () => {
        const state = await loadGrantState();
        for (const origin of Object.keys(state.grants)) {
          if (state.grants[origin].enabled
            && !await chrome.permissions.contains({ origins: [match(origin)] })) await disable(origin, 'uncertain');
        }
      });
    },
  };
}
