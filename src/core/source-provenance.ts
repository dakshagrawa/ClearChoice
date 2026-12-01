// Content-private provenance; no references or raw snapshots are serialized.
const sources = new WeakMap<object, readonly (string | null)[]>();
const elements = new WeakMap<object, readonly Element[]>();
export function recordSources<const T extends object>(finding: T, raw: readonly (string | null)[], sourceElements?: readonly Element[]): T {
  sources.set(finding, raw);
  if (sourceElements) elements.set(finding, sourceElements);
  return finding;
}
export function findingSources(finding: object): readonly (string | null)[] | undefined { return sources.get(finding); }
export function findingSourceElements(finding: object): readonly Element[] | undefined { return elements.get(finding); }
