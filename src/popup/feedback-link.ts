import { BETA_FEEDBACK_URL } from '../shared/beta-telemetry-config';

export interface FeedbackLinkInfo {
  version: string;
  os: string;
  chrome: string;
  reviewCount: number;
  savedCount: number;
  globalPolicy: string;
}

const BUILD_RE = /^[0-9A-Za-z._-]{1,64}$/;
const CHROME_VERSION_RE = /^\d{1,3}(?:\.\d{1,5}){0,3}$/;
const ALLOWED_OS = new Set(['ChromeOS', 'Linux', 'Windows', 'macOS', 'Android', 'iOS', 'unknown']);
const ALLOWED_POLICY = new Set(['on', 'off', 'unset', 'unknown']);
const MAX_COUNT = 100_000;

function sanitizeCount(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.trunc(value);
  if (rounded < 0) return '0';
  return String(Math.min(rounded, MAX_COUNT));
}

/** Extract only coarse OS family and numeric Chrome major version from a user agent string. */
export function parseFeedbackClientInfo(userAgent: string): { os: string; chrome: string } {
  let os = 'unknown';
  if (/CrOS/i.test(userAgent)) os = 'ChromeOS';
  else if (/Android/i.test(userAgent)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(userAgent)) os = 'iOS';
  else if (/Windows/i.test(userAgent)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(userAgent)) os = 'macOS';
  else if (/Linux/i.test(userAgent)) os = 'Linux';

  const chromeMatch = /\b(?:Chrome|Chromium|Edg)\/(\d{1,3})(?:\.\d|$)/.exec(userAgent);
  const chrome = chromeMatch && CHROME_VERSION_RE.test(chromeMatch[1]) ? chromeMatch[1] : 'unknown';

  return { os, chrome };
}

/** Build the external feedback URL using strictly allowlisted non-sensitive query parameters. */
export function buildFeedbackUrl(info: FeedbackLinkInfo): string {
  const url = new URL(BETA_FEEDBACK_URL);
  url.search = '';
  url.searchParams.set('v', BUILD_RE.test(info.version) ? info.version : 'unknown');
  url.searchParams.set('os', ALLOWED_OS.has(info.os) ? info.os : 'unknown');
  url.searchParams.set('chrome', CHROME_VERSION_RE.test(info.chrome) ? info.chrome : 'unknown');
  url.searchParams.set('reviewCount', sanitizeCount(info.reviewCount));
  url.searchParams.set('savedCount', sanitizeCount(info.savedCount));
  url.searchParams.set('globalPolicy', ALLOWED_POLICY.has(info.globalPolicy) ? info.globalPolicy : 'unknown');
  return url.toString();
}
