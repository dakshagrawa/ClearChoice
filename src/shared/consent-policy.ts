import { isCanonicalWebOrigin } from './web-origin';

export interface SiteGrant { enabled: boolean; generation: number; provisional?: true }
export interface LegacyGrantState { version: 1; sites: Record<string, SiteGrant> }
/** The sole persisted application authority; Chrome permissions are capability only. */
export interface ConsentPolicy {
  version: 2;
  global: 'unset' | 'on' | 'off';
  futureSites: 'ask' | 'approve';
  generation: number;
  sites: Record<string, { decision: 'allow' | 'exclude' | 'legacy-blocked'; generation: number }>;
  grants: Record<string, SiteGrant>;
}
export function consentDecision(policy: ConsentPolicy, origin: string): 'allow' | 'exclude' | 'legacy-blocked' | 'off' | 'ask' {
  if (!isConsentPolicy(policy)) throw new Error('Invalid consent policy');
  if (!isCanonicalWebOrigin(origin)) throw new Error('Invalid web origin');
  if (policy.global === 'off') return 'off';
  if (Object.hasOwn(policy.sites, origin) && policy.sites[origin].decision !== 'allow') return policy.sites[origin].decision;
  if (policy.global !== 'on') return 'ask';
  if (Object.hasOwn(policy.sites, origin)) return policy.sites[origin].decision;
  return policy.futureSites === 'approve' ? 'allow' : 'ask';
}
export function manualConsentAllowed(policy: ConsentPolicy, origin: string): boolean {
  const decision = consentDecision(policy, origin);
  return decision === 'allow' || decision === 'ask';
}
export function nextGeneration(generation: number): number {
  if (!isGeneration(generation) || generation === Number.MAX_SAFE_INTEGER) throw new Error('Policy generation exhausted');
  return generation + 1;
}
/** Pure preparation; only the queued storage migration may commit this envelope. */
export function prepareLegacyConsentMigration(value: unknown): ConsentPolicy {
  if (!isLegacyGrantState(value)) throw new Error('Invalid legacy grant state');
  const policy = createDefaultConsentPolicy();
  for (const [origin, grant] of Object.entries(value.sites)) {
    const completed = grant.enabled && !Object.hasOwn(grant, 'provisional');
    policy.sites[origin] = { decision: completed ? 'allow' : 'legacy-blocked', generation: grant.generation };
    policy.grants[origin] = { enabled: completed, generation: grant.generation };
    if (completed) policy.global = 'on';
  }
  return policy;
}
export function createDefaultConsentPolicy(): ConsentPolicy {
  return { version: 2, global: 'unset', futureSites: 'ask', generation: 1, sites: {}, grants: {} };
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function hasExactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Reflect.ownKeys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}
function isGeneration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function isGrants(value: unknown): value is Record<string, SiteGrant> {
  return isRecord(value) && Reflect.ownKeys(value).length <= 500 && Reflect.ownKeys(value).every((origin) => {
    if (!isCanonicalWebOrigin(origin)) return false;
    const grant = value[origin];
    return isRecord(grant) && (hasExactKeys(grant, ['enabled', 'generation'])
      || (hasExactKeys(grant, ['enabled', 'generation', 'provisional']) && grant.provisional === true && grant.enabled === true))
      && typeof grant.enabled === 'boolean' && isGeneration(grant.generation);
  });
}
export function isLegacyGrantState(value: unknown): value is LegacyGrantState {
  return isRecord(value) && hasExactKeys(value, ['version', 'sites']) && value.version === 1 && isGrants(value.sites);
}
export function isConsentPolicy(value: unknown): value is ConsentPolicy {
  if (!isRecord(value) || !hasExactKeys(value, ['version', 'global', 'futureSites', 'generation', 'sites', 'grants'])
    || value.version !== 2 || !['unset', 'on', 'off'].includes(value.global as string)
    || (value.futureSites !== 'ask' && value.futureSites !== 'approve') || !isGeneration(value.generation)
    || !isRecord(value.sites) || !isGrants(value.grants)) return false;
  const sites = value.sites;
  if (new Set([...Reflect.ownKeys(sites), ...Reflect.ownKeys(value.grants)]).size > 500) return false;
  return Reflect.ownKeys(sites).every((origin) => {
    if (!isCanonicalWebOrigin(origin)) return false;
    const entry: unknown = sites[origin];
    return isRecord(entry) && hasExactKeys(entry, ['decision', 'generation'])
      && (entry.decision === 'allow' || entry.decision === 'exclude' || entry.decision === 'legacy-blocked')
      && isGeneration(entry.generation);
  });
}
export { isCanonicalWebOrigin } from './web-origin';
