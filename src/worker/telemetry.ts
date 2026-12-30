import { hasSensitiveSourceEvidence } from '../core/sensitive';
import {
  BETA_BUILD_ID,
  BETA_TELEMETRY_ENABLED,
  BETA_TELEMETRY_URL,
} from '../shared/beta-telemetry-config';
import {
  hasAcceptedCurrentBetaTelemetry,
  loadBetaTelemetryConsent,
} from '../shared/beta-telemetry';

export type TelemetryEventType =
  | 'install_consent_accepted'
  | 'manual_scan'
  | 'auto_scan'
  | 'file_scan'
  | 'site_enabled'
  | 'site_denied'
  | 'worker_error'
  | 'feedback_opened';

export interface TelemetryPayload {
  version: 1;
  build: string;
  installId: string;
  eventType: TelemetryEventType;
  timestamp: string;
  findingCount?: number;
  errorCode?: string;
  errorSummary?: string;
  osFamily?: string;
  chromeMajor?: number;
}

const VALID_EVENT_TYPES = new Set<TelemetryEventType>([
  'install_consent_accepted',
  'manual_scan',
  'auto_scan',
  'file_scan',
  'site_enabled',
  'site_denied',
  'worker_error',
  'feedback_opened',
]);

const REQUIRED_KEYS = ['version', 'build', 'installId', 'eventType', 'timestamp'] as const;
const ALLOWED_KEYS = new Set<string>([
  ...REQUIRED_KEYS,
  'findingCount',
  'errorCode',
  'errorSummary',
  'osFamily',
  'chromeMajor',
]);

const BUILD_RE = /^[0-9A-Za-z._-]{1,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_MS_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ERROR_CODE_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const OS_FAMILY_RE = /^[A-Za-z0-9 _-]{1,32}$/;
const URL_RE = /(?:[a-z][a-z0-9+.-]*:\/\/|\bfile:|\bwww\.|\bmailto:|\bdata:|\bjavascript:)/i;
const URL_STRIP_RE = /(?:[a-z][a-z0-9+.-]*:\/\/|\bfile:|\bwww\.|\bmailto:|\bdata:|\bjavascript:)[^\s)\]]*/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const EMAIL_STRIP_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const UUID_STRIP_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/;
const SSN_STRIP_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const PAN_RE = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/;
const PAN_STRIP_RE = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;
const WINDOWS_PATH_RE = /(?:[A-Za-z]:[\\/]|\\\\)/;
const WINDOWS_PATH_STRIP_RE = /(?:[A-Za-z]:[\\/]|\\\\)[^\s)\]]*/g;
const UNIX_PATH_RE = /(?:^|[\s([{:;,=])(?:\.\.?\/|\/)[^\s)\]]+/;
const UNIX_PATH_STRIP_RE = /(^|[\s([{:;,=])(?:\.\.?\/|\/)[^\s)\]]+/g;
const RELATIVE_MULTISEG_PATH_RE = /[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+){2,}/;
const RELATIVE_MULTISEG_PATH_STRIP_RE = /[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+){2,}[^\s)\]]*/g;
const QUOTE_RE = /["'`\u2018\u2019\u201c\u201d]/;
const QUOTED_SEGMENT_RE = /"[^"]*"|`[^`]*`|\u201c[^\u201d]*\u201d|(?<![A-Za-z0-9_])'(?:[^']|(?<=[A-Za-z0-9])'(?=[A-Za-z0-9]))*'(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])\u2018(?:[^\u2019]|(?<=[A-Za-z0-9])\u2019(?=[A-Za-z0-9]))*\u2019(?![A-Za-z0-9_])/g;
const WITHHELD_ERROR = 'Error details withheld';
const TELEMETRY_TIMEOUT_MS = 5000;
const MAX_ERROR_SUMMARY_LENGTH = 120;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function hasControlOrBidi(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      code <= 0x1f
      || (code >= 0x7f && code <= 0x9f)
      || code === 0x200e
      || code === 0x200f
      || (code >= 0x202a && code <= 0x202e)
      || (code >= 0x2066 && code <= 0x2069)
    ) {
      return true;
    }
  }
  return false;
}

function replaceControlAndBidi(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      code <= 0x1f
      || (code >= 0x7f && code <= 0x9f)
      || code === 0x200e
      || code === 0x200f
      || (code >= 0x202a && code <= 0x202e)
      || (code >= 0x2066 && code <= 0x2069)
    ) {
      out += ' ';
    } else {
      out += text[i];
    }
  }
  return out;
}

function isValidUtcInstant(value: string): boolean {
  if (!ISO_MS_UTC_RE.test(value)) return false;
  const parsed = Date.parse(value);
  return !Number.isNaN(parsed) && new Date(parsed).toISOString() === value;
}

function isSafeErrorSummary(value: unknown): value is string {
  return typeof value === 'string'
    && value.length >= 1
    && value.length <= MAX_ERROR_SUMMARY_LENGTH
    && !hasControlOrBidi(value)
    && !URL_RE.test(value)
    && !EMAIL_RE.test(value)
    && !WINDOWS_PATH_RE.test(value)
    && !value.includes('\\')
    && !UNIX_PATH_RE.test(value)
    && !RELATIVE_MULTISEG_PATH_RE.test(value)
    && !QUOTE_RE.test(value)
    && !SSN_RE.test(value)
    && !PAN_RE.test(value)
    && !hasSensitiveSourceEvidence(value);
}

/** Strip URLs, paths, emails, quotes, credentials, and opaque tokens from error text; cap at 120 chars. */
export function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (!raw) return WITHHELD_ERROR;

  let text = replaceControlAndBidi(raw);
  text = text.replace(QUOTED_SEGMENT_RE, '[redacted]');
  text = text.replace(/["'`\u2018\u2019\u201c\u201d]/g, '');
  text = text.replace(URL_STRIP_RE, '[redacted]');
  text = text.replace(EMAIL_STRIP_RE, '[redacted]');
  text = text.replace(WINDOWS_PATH_STRIP_RE, '[redacted]');
  text = text.replace(UNIX_PATH_STRIP_RE, '$1[redacted]');
  text = text.replace(RELATIVE_MULTISEG_PATH_STRIP_RE, '[redacted]');
  text = text.replace(/\\/g, '');
  text = text.replace(UUID_STRIP_RE, '[redacted]');
  text = text
    .split(/\s+/)
    .map((part) => {
      if (!part || part === '[redacted]') return part;
      const match = /^([^.,;:!?)\]]*)([.,;:!?)\]]*)$/.exec(part);
      const body = match ? match[1] : part;
      const trailing = match ? match[2] : '';
      if (body.length >= 32 || hasSensitiveSourceEvidence(body)) {
        return `[redacted]${trailing}`;
      }
      return part;
    })
    .join(' ');
  text = text.replace(SSN_STRIP_RE, '[redacted]');
  text = text.replace(PAN_STRIP_RE, '[redacted]');
  text = text.replace(/\s+/g, ' ').trim();

  if (!text || hasSensitiveSourceEvidence(text)) return WITHHELD_ERROR;
  const bounded = text.slice(0, MAX_ERROR_SUMMARY_LENGTH).trimEnd();
  return isSafeErrorSummary(bounded) ? bounded : WITHHELD_ERROR;
}

/** Strictly validate an outbound telemetry payload against the zero-PII beta schema. */
export function isSafeTelemetryPayload(payload: unknown): payload is TelemetryPayload {
  if (!isPlainObject(payload)) return false;
  if (!REQUIRED_KEYS.every((key) => Object.hasOwn(payload, key))) return false;
  for (const key of Object.keys(payload)) {
    if (!ALLOWED_KEYS.has(key)) return false;
  }

  if (payload.version !== 1) return false;
  if (typeof payload.build !== 'string' || !BUILD_RE.test(payload.build)) return false;
  if (typeof payload.installId !== 'string' || !UUID_RE.test(payload.installId)) return false;
  if (typeof payload.eventType !== 'string' || !VALID_EVENT_TYPES.has(payload.eventType as TelemetryEventType)) {
    return false;
  }
  if (typeof payload.timestamp !== 'string' || !isValidUtcInstant(payload.timestamp)) return false;

  if (Object.hasOwn(payload, 'findingCount')) {
    const findingCount = payload.findingCount;
    if (typeof findingCount !== 'number' || !Number.isInteger(findingCount) || findingCount < 0 || findingCount > 100) {
      return false;
    }
  }

  if (Object.hasOwn(payload, 'errorCode')) {
    if (typeof payload.errorCode !== 'string' || !ERROR_CODE_RE.test(payload.errorCode)) return false;
  }

  if (Object.hasOwn(payload, 'errorSummary')) {
    if (!isSafeErrorSummary(payload.errorSummary)) return false;
  }

  if (Object.hasOwn(payload, 'osFamily')) {
    if (typeof payload.osFamily !== 'string' || !OS_FAMILY_RE.test(payload.osFamily)) return false;
  }

  if (Object.hasOwn(payload, 'chromeMajor')) {
    const chromeMajor = payload.chromeMajor;
    if (typeof chromeMajor !== 'number' || !Number.isInteger(chromeMajor) || chromeMajor < 80 || chromeMajor > 300) {
      return false;
    }
  }

  return true;
}

function parseClientInfo(): { osFamily?: string; chromeMajor?: number } {
  const ua = typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string'
    ? navigator.userAgent
    : '';
  if (!ua) return {};

  const info: { osFamily?: string; chromeMajor?: number } = {};
  let osFamily: string | undefined;
  if (/CrOS/i.test(ua)) osFamily = 'ChromeOS';
  else if (/Android/i.test(ua)) osFamily = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) osFamily = 'iOS';
  else if (/Windows/i.test(ua)) osFamily = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) osFamily = 'macOS';
  else if (/Linux/i.test(ua)) osFamily = 'Linux';
  if (osFamily && OS_FAMILY_RE.test(osFamily)) info.osFamily = osFamily;

  const chromeMatch = /\b(?:Chrome|Chromium|Edg)\/(\d{2,3})\./.exec(ua);
  if (chromeMatch) {
    const major = Number(chromeMatch[1]);
    if (Number.isInteger(major) && major >= 80 && major <= 300) {
      info.chromeMajor = major;
    }
  }
  return info;
}

/** Send one zero-PII beta telemetry event from the service worker; fail silently and return false on any refusal or error. */
export async function sendBetaTelemetry(
  eventType: TelemetryEventType,
  details?: { findingCount?: number; errorCode?: string; error?: unknown },
): Promise<boolean> {
  if (!BETA_TELEMETRY_ENABLED) return false;
  try {
    const consent = await loadBetaTelemetryConsent();
    if (!consent || !hasAcceptedCurrentBetaTelemetry(consent)) return false;

    const payload: TelemetryPayload = {
      version: 1,
      build: BETA_BUILD_ID,
      installId: consent.installId,
      eventType,
      timestamp: new Date().toISOString(),
    };
    if (details?.findingCount !== undefined) payload.findingCount = details.findingCount;
    if (details?.errorCode !== undefined) payload.errorCode = details.errorCode;
    if (details?.error !== undefined) payload.errorSummary = sanitizeErrorMessage(details.error);

    const clientInfo = parseClientInfo();
    if (clientInfo.osFamily !== undefined) payload.osFamily = clientInfo.osFamily;
    if (clientInfo.chromeMajor !== undefined) payload.chromeMajor = clientInfo.chromeMajor;

    if (!isSafeTelemetryPayload(payload)) return false;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), TELEMETRY_TIMEOUT_MS);
    try {
      const response = await fetch(BETA_TELEMETRY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'omit',
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      return response.ok;
    } finally {
      clearTimeout(timeoutId);
    }
  } catch {
    return false;
  }
}
