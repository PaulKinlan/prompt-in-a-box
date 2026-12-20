/**
 * URL, Download Filename, and Agent OPFS Path Safety Validators
 *
 * Centralizes validation for URL-accepting browser tools, download targets,
 * and agent-accessible OPFS paths.
 */

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const WINDOWS_DRIVE_PREFIX_RE = /^[a-zA-Z]:/;

/**
 * Internal extension OPFS top-level directories that agent OPFS tools must
 * never read, write, or list.
 */
export const INTERNAL_OPFS_ROOT_DIRS = new Set([
  'audit',
  'artifacts',
  'events',
  'state',
  'screenshots',
]);

/**
 * Returns true if the given top-level OPFS entry name belongs to an internal
 * extension directory.
 */
export function isInternalOpfsDir(name: string): boolean {
  return INTERNAL_OPFS_ROOT_DIRS.has(name.trim().toLowerCase());
}

/**
 * Validates that a URL is a well-formed `http:` or `https:` URL.
 * Rejects `javascript:`, `data:`, `file:`, `chrome:`, `chrome-extension:`,
 * `blob:`, `about:`, and any other non-HTTP(S) scheme.
 */
export function assertSafeHttpUrl(rawUrl: string): string {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new Error('URL must be a non-empty string');
  }
  if (CONTROL_CHARS_RE.test(rawUrl)) {
    throw new Error('URL contains invalid control characters');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid URL: "${rawUrl}"`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Unsupported URL protocol "${parsed.protocol}". Only http: and https: URLs are allowed.`,
    );
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (
    host === '169.254.169.254' ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    /^::ffff:(?:169\.254\.|a9fe:)/i.test(host)
  ) {
    throw new Error(`Cloud metadata host "${parsed.hostname}" is blocked.`);
  }

  return parsed.href;
}

/**
 * Returns true if a URL's hostname points to a loopback, unspecified, or
 * link-local / cloud metadata address.
 */
function isBlockedDownloadHost(hostname: string): boolean {
  const normalized = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');

  if (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized === '0.0.0.0' ||
    normalized === '::' ||
    normalized === '0:0:0:0:0:0:0:0' ||
    normalized === '::1' ||
    normalized === '0:0:0:0:0:0:0:1' ||
    normalized === 'metadata.google.internal' ||
    normalized === 'metadata.goog'
  ) {
    return true;
  }

  // IPv4 loopback (127.0.0.0/8), link-local / IMDS (169.254.0.0/16), and RFC 1918 private LAN ranges
  if (
    /^127\./.test(normalized) ||
    /^169\.254\./.test(normalized) ||
    /^10\./.test(normalized) ||
    /^192\.168\./.test(normalized) ||
    /^172\.(?:1[6-9]|2\d|3[01])\./.test(normalized)
  ) {
    return true;
  }

  // IPv6 link-local (fe80::/10) and ULA (fc00::/7)
  if (/^fe[89ab][0-9a-f]?:/i.test(normalized) || /^f[cd][0-9a-f]{2}:/i.test(normalized)) {
    return true;
  }

  // IPv4-mapped IPv6 forms (e.g. ::ffff:127.0.0.1 -> ::ffff:7f00:1, ::ffff:169.254.169.254 -> ::ffff:a9fe:a9fe)
  if (
    /^::ffff:7f[0-9a-f]{2}:/i.test(normalized) ||
    /^::ffff:127\./i.test(normalized) ||
    /^::ffff:a9fe:/i.test(normalized) ||
    /^::ffff:169\.254\./i.test(normalized) ||
    /^::ffff:10\./i.test(normalized) ||
    /^::ffff:192\.168\./i.test(normalized) ||
    /^::ffff:172\.(?:1[6-9]|2\d|3[01])\./i.test(normalized) ||
    /^::ffff:0:0$/i.test(normalized) ||
    /^::ffff:0\.0\.0\.0$/i.test(normalized)
  ) {
    return true;
  }

  return false;
}

/**
 * Validates that a download URL is an HTTP(S) URL and does not target
 * loopback, unspecified, or link-local metadata hosts.
 */
export function assertSafeDownloadUrl(rawUrl: string): string {
  const safeUrl = assertSafeHttpUrl(rawUrl);
  const parsed = new URL(safeUrl);
  if (isBlockedDownloadHost(parsed.hostname)) {
    throw new Error(
      `Downloads from loopback or link-local metadata host "${parsed.hostname}" are blocked.`,
    );
  }
  return safeUrl;
}

/**
 * Validates a relative download filename for `chrome.downloads.download`.
 * Rejects empty strings, NUL/control chars, leading `/` or `\`, backslashes,
 * Windows drive prefixes (e.g. `C:`), and `.` or `..` path segments.
 */
export function assertSafeDownloadFilename(filename: string): string {
  if (typeof filename !== 'string' || filename.trim().length === 0) {
    throw new Error('Download filename must be a non-empty string');
  }
  if (CONTROL_CHARS_RE.test(filename)) {
    throw new Error('Download filename contains invalid control characters');
  }
  if (filename.startsWith('/') || filename.startsWith('\\')) {
    throw new Error('Download filename must be relative and cannot start with "/" or "\\"');
  }
  if (filename.includes('\\')) {
    throw new Error('Download filename cannot contain backslashes ("\\")');
  }
  if (WINDOWS_DRIVE_PREFIX_RE.test(filename)) {
    throw new Error('Download filename cannot contain a drive prefix');
  }

  const segments = filename.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') {
      throw new Error(
        `Invalid download filename "${filename}": empty, ".", and ".." path segments are not allowed`,
      );
    }
    if (WINDOWS_DRIVE_PREFIX_RE.test(seg)) {
      throw new Error('Download filename cannot contain a drive prefix');
    }
  }

  return filename;
}

/**
 * Validates an agent-supplied OPFS path.
 * - Rejects NUL/control chars and backslashes
 * - Rejects `.` and `..` path segments
 * - Blocks access to internal extension OPFS top-level directories
 *   (`audit`, `artifacts`, `events`, `state`, `screenshots`, case-insensitive)
 */
export function assertSafeAgentOpfsPath(path: string, allowEmpty = false): string {
  if (typeof path !== 'string') {
    throw new Error('OPFS path must be a string');
  }
  if (CONTROL_CHARS_RE.test(path)) {
    throw new Error('OPFS path contains invalid control characters');
  }
  if (path.includes('\\')) {
    throw new Error('OPFS path must use forward slashes ("/") and cannot contain backslashes');
  }

  const trimmed = path.trim();
  if (trimmed === '') {
    if (allowEmpty) return '';
    throw new Error('OPFS path must not be empty');
  }

  const rawSegments = trimmed.split('/');
  for (const seg of rawSegments) {
    if (seg === '.' || seg === '..') {
      throw new Error(`Invalid OPFS path "${path}": "." and ".." segments are not allowed`);
    }
  }

  const segments = rawSegments.filter(Boolean);
  if (segments.length === 0) {
    if (allowEmpty) return '';
    throw new Error('OPFS path must not be empty');
  }

  if (isInternalOpfsDir(segments[0])) {
    throw new Error(`Access to internal OPFS directory "${segments[0]}" is restricted`);
  }

  return segments.join('/');
}
