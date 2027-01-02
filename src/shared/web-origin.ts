/** Canonical HTTP(S) identity only; not permission, consent or HTML eligibility. */
export function isCanonicalWebOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 255) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:')
      && !url.hostname.includes('*') && url.origin === value;
  } catch { return false; }
}
