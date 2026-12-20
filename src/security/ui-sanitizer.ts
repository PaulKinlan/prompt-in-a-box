/**
 * Security sanitizers and allowlists for declarative UI specifications.
 *
 * Protects extension popup / side panel surfaces against prompt-injected
 * or model-supplied UI payloads:
 *   - Strict allowlist + URL validation for `action: "chrome-api"`
 *   - Fixed safe SVG glyph map / plain-text fallback for `icon` components (no raw HTML)
 *   - Safe image `src` URL validation
 *   - CSS token and `customCss` sanitization (drops model-supplied `customCss` entirely)
 */

export type UISchemaSource = 'prompt' | 'model' | 'config';

export const ALLOWED_CHROME_API_METHODS = new Set<string>([
  'tabs.create',
  'tabs.update',
  'tabs.highlight',
  'windows.update',
  'runtime.openOptionsPage',
  'sidePanel.open',
]);

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Validates that a URL is safe for browser navigation triggered from declarative UI.
 * Allows http:, https:, and chrome-extension: only.
 */
export function isSafeNavigationUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'https:' ||
      parsed.protocol === 'http:' ||
      parsed.protocol === 'chrome-extension:'
    );
  } catch {
    return false;
  }
}

/**
 * Validates that an image `src` is safe to assign to an `<img>` element.
 * Allows https:, http:, chrome-extension:, and raster base64 data URIs (png/jpeg/webp/gif).
 * Rejects javascript:, data:text/html, and data:image/svg+xml.
 */
export function isSafeImageSrc(rawSrc: unknown): boolean {
  if (typeof rawSrc !== 'string') return false;
  const trimmed = rawSrc.trim();
  if (!trimmed) return false;
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'https:' ||
      parsed.protocol === 'http:' ||
      parsed.protocol === 'chrome-extension:'
    );
  } catch {
    return false;
  }
}

export interface ChromeApiValidationResult {
  allowed: boolean;
  reason?: string;
}

/**
 * Enforces the strict allowlist and argument safety rules for `"action": "chrome-api"`.
 */
export function validateChromeApiCall(
  methodName: unknown,
  args: unknown[],
): ChromeApiValidationResult {
  if (typeof methodName !== 'string' || !methodName.trim()) {
    return { allowed: false, reason: 'Missing chrome API method name.' };
  }
  const normalized = methodName.trim();
  const segments = normalized.split('.');
  if (segments.some((s) => !s || FORBIDDEN_PATH_SEGMENTS.has(s))) {
    return { allowed: false, reason: `Invalid chrome API path '${normalized}'.` };
  }
  if (!ALLOWED_CHROME_API_METHODS.has(normalized)) {
    return {
      allowed: false,
      reason: `Chrome API method 'chrome.${normalized}' is not in the UI action allowlist.`,
    };
  }

  // Validate URL arguments for tab creation/navigation methods
  if (normalized === 'tabs.create') {
    const props = args[0];
    if (props && typeof props === 'object' && 'url' in (props as Record<string, unknown>)) {
      const url = (props as Record<string, unknown>).url;
      if (url !== undefined && !isSafeNavigationUrl(url)) {
        return { allowed: false, reason: `Unsafe URL blocked for chrome.tabs.create: '${String(url)}'.` };
      }
    }
  } else if (normalized === 'tabs.update') {
    const props = typeof args[0] === 'number' ? args[1] : args[0];
    if (props && typeof props === 'object' && 'url' in (props as Record<string, unknown>)) {
      const url = (props as Record<string, unknown>).url;
      if (url !== undefined && !isSafeNavigationUrl(url)) {
        return { allowed: false, reason: `Unsafe URL blocked for chrome.tabs.update: '${String(url)}'.` };
      }
    }
  }

  return { allowed: true };
}

/**
 * Fixed set of safe 24×24 SVG paths for the declarative `icon` component.
 * Rendered programmatically via SVG DOM APIs — never via `innerHTML`.
 */
export const SAFE_ICON_PATHS: Record<string, string> = {
  spark: 'M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z',
  tabs: 'M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2zm0 4h16V6H4v2zm0 10h16v-8H4v8z',
  shield: 'M12 2L4 5v6c0 5.55 3.84 10.74 8 12 4.16-1.26 8-6.45 8-12V5l-8-3z',
  folder: 'M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z',
  search: 'M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0A4.5 4.5 0 1 1 14 9.5 4.5 4.5 0 0 1 9.5 14z',
  bookmark: 'M17 3H7c-1.1 0-2 .9-2 2v16l7-3 7 3V5c0-1.1-.9-2-2-2z',
  wand: 'M7.5 5.6L5 7l1.4-2.5L5 2l2.5 1.4L10 2 8.6 4.5 10 7 7.5 5.6zm12 9.8L17 14l1.4 2.5L17 19l2.5-1.4L22 19l-1.4-2.5L22 14l-2.5 1.4zM2.81 19.78l1.41 1.41L18.4 6.99l-1.41-1.41L2.81 19.78z',
  terminal: 'M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 14H4V8h16v10zm-12-3l-1.41-1.41L9.17 11 6.59 8.41 8 7l4 4-4 4zm4 0h6v2h-6v-2z',
  chat: 'M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2z',
  check: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17z',
  info: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z',
  warning: 'M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z',
  alert: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z',
  clock: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 11h-5v-2h3V6h2v7z',
  star: 'M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z',
  zap: 'M13 2L3 14h7l-1 8 10-12h-7l1-8z',
  bell: 'M12 22a2 2 0 0 0 2-2h-4a2 2 0 0 0 2 2zm6-6v-5c0-3.07-1.63-5.64-4.5-6.32V4a1.5 1.5 0 0 0-3 0v.68C7.64 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z',
  list: 'M3 6h18v2H3V6zm0 5h18v2H3v-2zm0 5h18v2H3v-2z',
};

export type SafeIconResult =
  | { kind: 'svg'; path: string; name: string }
  | { kind: 'text'; text: string };

/**
 * Resolves a declarative `icon` / `iconName` string into either a vetted built-in SVG path
 * or sanitized plain text (e.g. an emoji). Raw HTML/SVG markup is never returned or injected.
 */
export function resolveSafeIcon(rawIcon: unknown): SafeIconResult | null {
  if (typeof rawIcon !== 'string') return null;
  const trimmed = rawIcon.trim();
  if (!trimmed) return null;

  const key = trimmed.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(SAFE_ICON_PATHS, key)) {
    return { kind: 'svg', path: SAFE_ICON_PATHS[key], name: key };
  }

  // Reject raw HTML / SVG markup rather than rendering it as HTML.
  if (/[<>]/.test(trimmed)) {
    return null;
  }

  // Allow short plain text or emoji symbols rendered strictly via textContent.
  const cleaned = trimmed.slice(0, 8);
  return cleaned ? { kind: 'text', text: cleaned } : null;
}

const CSS_DANGEROUS_PATTERN =
  /url\s*\(|(?:-(?:webkit|moz|o|ms)-)?image-set\s*\(|(?:-(?:webkit|moz|o|ms)-)?cross-fade\s*\(|@import|@charset|@namespace|@font-face|expression\s*\(|javascript:|vbscript:|-moz-binding|behavior\s*:|<\/style|<!--|-->/i;

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNC_COLOR_RE = /^(?:rgb|rgba|hsl|hsla)\(\s*[0-9.,%\s/+-]+\)$/i;
const NAMED_COLOR_RE = /^[a-z]{3,24}$/i;

/**
 * Validates a CSS color token value.
 */
export function sanitizeCssColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64) return null;
  if (CSS_DANGEROUS_PATTERN.test(trimmed) || /[;{}\\]/.test(trimmed)) return null;
  if (HEX_COLOR_RE.test(trimmed) || FUNC_COLOR_RE.test(trimmed) || NAMED_COLOR_RE.test(trimmed)) {
    return trimmed;
  }
  return null;
}

const GRADIENT_WRAPPER_RE = /^(?:(?:repeating-)?(?:linear|radial|conic)-gradient)\(([\s\S]+)\)$/i;
const NESTED_FUNC_COLOR_RE = /\b(?:rgb|rgba|hsl|hsla)\(\s*[0-9.,%\s/+-]+\)/gi;
const GRADIENT_BODY_RE = /^[a-z0-9#%,.\s/+-]+$/i;

/**
 * Validates a CSS gradient value (no url(), no rule injection; permits safe nested rgb/rgba/hsl/hsla color stops).
 */
export function sanitizeCssGradient(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 360) return null;
  if (CSS_DANGEROUS_PATTERN.test(trimmed) || /[;{}\\]/.test(trimmed)) return null;
  const match = trimmed.match(GRADIENT_WRAPPER_RE);
  if (!match) return null;
  const stripped = match[1].replace(NESTED_FUNC_COLOR_RE, '0');
  if (!stripped.trim() || /[()]/.test(stripped)) return null;
  if (GRADIENT_BODY_RE.test(stripped)) {
    return trimmed;
  }
  return null;
}

const ALLOWED_CSS_PROPERTIES = new Set([
  'color',
  'background',
  'background-color',
  'background-image',
  'border',
  'border-color',
  'border-radius',
  'border-width',
  'border-style',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'gap',
  'font-size',
  'font-weight',
  'letter-spacing',
  'line-height',
  'text-align',
  'opacity',
  'box-shadow',
]);

const SAFE_SELECTOR_RE = /^[a-z0-9._\-\s,:[\]="']+$/i;

/**
 * Sanitizes `themeConfig.customCss`.
 *
 * - Model-supplied (`source === 'model'`) `customCss` is always dropped to prevent UI spoofing.
 * - Author-supplied (`prompt` / `config`) CSS is stripped of comments, at-rules, `url()`,
 *   `expression()`, `position`, `content`, `display`, etc., scoped under `.ui-container`,
 *   and restricted to safe visual properties only.
 */
export function sanitizeCustomCss(
  rawCss: unknown,
  source: UISchemaSource = 'model',
): string {
  if (source === 'model') return '';
  if (typeof rawCss !== 'string' || !rawCss.trim()) return '';

  // Strip CSS comments and statement at-rules (@import, @charset, @namespace) first.
  const withoutComments = rawCss
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@[a-z-]+\b[^;{}]*;/gi, '')
    .trim();
  if (!withoutComments) return '';

  const safeBlocks: string[] = [];
  const blockRe = /([^{}@]+)\{([^{}]+)\}/g;
  let match: RegExpExecArray | null;

  while ((match = blockRe.exec(withoutComments)) !== null) {
    const rawSelector = match[1].trim();
    const rawBody = match[2].trim();

    if (!rawSelector || rawSelector.includes('@') || !SAFE_SELECTOR_RE.test(rawSelector)) {
      continue;
    }

    const safeDecls: string[] = [];
    for (const part of rawBody.split(';')) {
      const colonIdx = part.indexOf(':');
      if (colonIdx === -1) continue;
      const prop = part.slice(0, colonIdx).trim().toLowerCase();
      const val = part.slice(colonIdx + 1).trim();

      if (!prop || !val) continue;
      if (CSS_DANGEROUS_PATTERN.test(val) || /[<>\\]/.test(val)) continue;

      const isCustomVar = /^--ui-[a-z0-9-]+$/i.test(prop);
      if (!isCustomVar && !ALLOWED_CSS_PROPERTIES.has(prop)) {
        continue;
      }
      if (isCustomVar) {
        const lower = val.toLowerCase();
        const isSafeColor = lower === 'transparent' || lower === 'none' || Boolean(sanitizeCssColor(val));
        const isSafeGradient = Boolean(sanitizeCssGradient(val));
        const isSafeDimension = /^(?:\d{1,3}(?:\.\d{1,2})?px|\d{1,3}%|0)$/.test(val);
        const isSafeUnitless = /^(?:0(?:\.\d{1,3})?|1(?:\.0{1,3})?)$/.test(val);
        if (prop.includes('gradient')) {
          if (lower !== 'none' && !isSafeGradient && !isSafeColor) continue;
        } else if (prop.includes('opacity')) {
          if (!isSafeUnitless) continue;
        } else if (prop.includes('radius') || prop.includes('blur') || prop.includes('size') || prop.includes('gap')) {
          if (!isSafeDimension) continue;
        } else if (!isSafeColor && !isSafeDimension && !isSafeUnitless && !isSafeGradient) {
          continue;
        }
      }
      if (prop === 'background-image') {
        if (val.toLowerCase() !== 'none' && !sanitizeCssGradient(val)) {
          continue;
        }
      }
      if (prop === 'background') {
        const lower = val.toLowerCase();
        if (
          lower !== 'none' &&
          lower !== 'transparent' &&
          !sanitizeCssColor(val) &&
          !sanitizeCssGradient(val)
        ) {
          continue;
        }
      }

      safeDecls.push(`${prop}: ${val}`);
    }

    if (safeDecls.length === 0) continue;

    // Scope every selector under .ui-container so custom CSS cannot escape into chrome/host UI.
    const scopedSelectors = rawSelector
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => (/^\.ui-container(?=$|[\s.:[#>,+~])/.test(s) ? s : `.ui-container ${s}`));

    if (scopedSelectors.length > 0) {
      safeBlocks.push(`${scopedSelectors.join(', ')} { ${safeDecls.join('; ')}; }`);
    }
  }

  return safeBlocks.join('\n');
}
