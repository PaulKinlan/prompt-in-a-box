/**
 * Shared MV3 manifest merging logic used by both `build.js` and `scripts/use.js`.
 *
 * Guarantees:
 *   - Baseline runtime permissions (`storage`, `alarms`, `offscreen`, `sidePanel`)
 *     are ALWAYS preserved when an example declares custom `permissions`.
 *   - Mandatory LLM provider `host_permissions` are always present, while allowing
 *     examples that explicitly specify `host_permissions` (including `[]`) to
 *     intentionally narrow away `<all_urls>`.
 *   - Top-level MV3 blocks (`commands`, `omnibox`, `declarative_net_request`,
 *     `user_scripts`, `oauth2`, `content_scripts`, `chrome_url_overrides`,
 *     `externally_connectable`) from example manifests are preserved.
 *   - Sensitive packaged files (`prompt.md`, `config.json`) are never exposed to
 *     `<all_urls>` via `web_accessible_resources`.
 *   - Non-standard `prompt_in_a_box` manifest keys are stripped.
 */

export const REQUIRED_RUNTIME_PERMISSIONS = [
  'storage',
  'alarms',
  'offscreen',
  'sidePanel',
];

export const PROVIDER_HOST_PERMISSIONS = [
  'https://api.anthropic.com/*',
  'https://generativelanguage.googleapis.com/*',
  'https://api.openai.com/*',
];

// Previously tool-less optional permissions are now accessible via the universal
// `chrome_call` / `chrome.*` bridge, so none are stripped as unused by default.
export const UNUSED_OPTIONAL_PERMISSIONS = new Set();

// Permissions that Chrome MV3 forbids in `optional_permissions`.
export const NON_OPTIONAL_PERMISSIONS = new Set([
  'debugger',
  'declarativeNetRequest',
  'proxy',
]);

/**
 * Extracts backtick-quoted Chrome permissions declared under a
 * `## Required permissions` section in a prompt.md file.
 */
export function extractPermissionsFromPrompt(prompt) {
  if (!prompt) return [];
  const permMatch = prompt.match(/##\s+Required permissions\s*\n+([^#\n]+)/i);
  if (!permMatch) return [];
  const rawPerms = permMatch[1].match(/`([^`]+)`/g);
  if (!rawPerms) return [];
  const perms = [];
  for (const raw of rawPerms) {
    const p = raw.replace(/`/g, '').trim();
    if (p && !perms.includes(p)) {
      perms.push(p);
    }
  }
  return perms;
}

const SENSITIVE_WEB_RESOURCES = new Set(['prompt.md', 'config.json']);
const GLOBSTAR_SENTINEL = '__GLOBSTAR_SLASH__';

function isBlockedWebResource(raw) {
  if (typeof raw !== 'string') return true;
  const normalized = raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/|\/)+/, '')
    .toLowerCase();
  if (!normalized) return true;

  const basePath = normalized.split(/[?#]/)[0];
  if (
    SENSITIVE_WEB_RESOURCES.has(basePath) ||
    basePath.endsWith('/prompt.md') ||
    basePath.endsWith('/config.json')
  ) {
    return true;
  }

  if (basePath.includes('*') || basePath.includes('?')) {
    const escaped = basePath
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*\//g, GLOBSTAR_SENTINEL)
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.')
      .replaceAll(GLOBSTAR_SENTINEL, '(?:.*/)?');
    const re = new RegExp(`^${escaped}$`, 'i');
    if (
      re.test('prompt.md') ||
      re.test('config.json') ||
      basePath === '*' ||
      basePath === '**' ||
      basePath.includes('prompt') ||
      basePath.includes('config') ||
      /^\*?\.?(?:md|json)$/i.test(basePath)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Strips `prompt.md`, `config.json`, normalized relative variants, and wildcard
 * patterns that could match them from any `web_accessible_resources` entries,
 * dropping empty entries.
 */
export function sanitizeWebAccessibleResources(war) {
  if (!Array.isArray(war)) return undefined;
  const cleaned = [];
  for (const entry of war) {
    if (!entry || typeof entry !== 'object') continue;
    const resources = Array.isArray(entry.resources)
      ? entry.resources.filter((r) => !isBlockedWebResource(r))
      : [];
    if (resources.length === 0) continue;
    cleaned.push({ ...entry, resources });
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

function titleCaseSlug(slug) {
  return String(slug || '')
    .split('-')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/**
 * Merges an example's partial or full manifest onto the baseline template manifest.
 * Pure function — does not mutate inputs or perform filesystem I/O.
 */
export function mergeExampleManifest(templateManifest, exampleManifest, exampleName = '') {
  const merged = JSON.parse(JSON.stringify(templateManifest));

  // Never expose template web_accessible_resources by default
  delete merged.web_accessible_resources;
  delete merged.prompt_in_a_box;

  // Strip unused & non-optional permissions from template baseline
  if (Array.isArray(merged.optional_permissions)) {
    merged.optional_permissions = merged.optional_permissions.filter(
      (p) => !UNUSED_OPTIONAL_PERMISSIONS.has(p) && !NON_OPTIONAL_PERMISSIONS.has(p),
    );
  }

  if (exampleManifest && typeof exampleManifest === 'object') {
    if (exampleManifest.name) merged.name = exampleManifest.name;
    if (exampleManifest.version) merged.version = exampleManifest.version;
    if (exampleManifest.description) merged.description = exampleManifest.description;

    if (exampleManifest.action && typeof exampleManifest.action === 'object') {
      merged.action = { ...(merged.action || {}), ...exampleManifest.action };
    }
    if (merged.name && !exampleManifest.action?.default_title) {
      merged.action = merged.action || {};
      merged.action.default_title = merged.name;
    }

    if (exampleManifest.side_panel && typeof exampleManifest.side_panel === 'object') {
      merged.side_panel = { ...(merged.side_panel || {}), ...exampleManifest.side_panel };
    }

    // Preserve commands, omnibox, and advanced MV3 top-level blocks (#16)
    if (exampleManifest.commands && typeof exampleManifest.commands === 'object') {
      merged.commands = JSON.parse(JSON.stringify(exampleManifest.commands));
    }
    if (exampleManifest.omnibox && typeof exampleManifest.omnibox === 'object') {
      merged.omnibox = JSON.parse(JSON.stringify(exampleManifest.omnibox));
    }
    if (
      exampleManifest.declarative_net_request &&
      typeof exampleManifest.declarative_net_request === 'object' &&
      !Array.isArray(exampleManifest.declarative_net_request)
    ) {
      merged.declarative_net_request = JSON.parse(
        JSON.stringify(exampleManifest.declarative_net_request),
      );
    }
    if (
      exampleManifest.user_scripts &&
      typeof exampleManifest.user_scripts === 'object' &&
      !Array.isArray(exampleManifest.user_scripts)
    ) {
      merged.user_scripts = JSON.parse(JSON.stringify(exampleManifest.user_scripts));
    }
    if (
      exampleManifest.oauth2 &&
      typeof exampleManifest.oauth2 === 'object' &&
      !Array.isArray(exampleManifest.oauth2)
    ) {
      merged.oauth2 = JSON.parse(JSON.stringify(exampleManifest.oauth2));
    }
    if (Array.isArray(exampleManifest.content_scripts)) {
      merged.content_scripts = JSON.parse(JSON.stringify(exampleManifest.content_scripts));
    }
    if (
      exampleManifest.chrome_url_overrides &&
      typeof exampleManifest.chrome_url_overrides === 'object' &&
      !Array.isArray(exampleManifest.chrome_url_overrides)
    ) {
      merged.chrome_url_overrides = JSON.parse(
        JSON.stringify(exampleManifest.chrome_url_overrides),
      );
    }
    if (
      exampleManifest.externally_connectable &&
      typeof exampleManifest.externally_connectable === 'object' &&
      !Array.isArray(exampleManifest.externally_connectable)
    ) {
      merged.externally_connectable = JSON.parse(
        JSON.stringify(exampleManifest.externally_connectable),
      );
    }

    // Preserve explicitly provided web_accessible_resources only after sanitizing sensitive files
    if (Array.isArray(exampleManifest.web_accessible_resources)) {
      const sanitizedWar = sanitizeWebAccessibleResources(exampleManifest.web_accessible_resources);
      if (sanitizedWar) {
        merged.web_accessible_resources = sanitizedWar;
      }
    }

    // Permissions: always include required runtime permissions alongside example permissions (#25)
    if (Array.isArray(exampleManifest.permissions)) {
      merged.permissions = Array.from(
        new Set([...REQUIRED_RUNTIME_PERMISSIONS, ...exampleManifest.permissions]),
      );
    } else if (Array.isArray(merged.permissions)) {
      merged.permissions = Array.from(
        new Set([...REQUIRED_RUNTIME_PERMISSIONS, ...merged.permissions]),
      );
    }

    // Host permissions: allow examples to narrow host_permissions explicitly while keeping provider origins (#25)
    if (Array.isArray(exampleManifest.host_permissions)) {
      merged.host_permissions = Array.from(
        new Set([...exampleManifest.host_permissions, ...PROVIDER_HOST_PERMISSIONS]),
      );
    } else {
      merged.host_permissions = Array.from(
        new Set([...(merged.host_permissions || []), ...PROVIDER_HOST_PERMISSIONS]),
      );
    }

    // Optional permissions: when an example explicitly declares optional_permissions,
    // honor that narrowed list instead of unioning all template optional permissions.
    if (Array.isArray(exampleManifest.optional_permissions)) {
      merged.optional_permissions = Array.from(
        new Set(
          exampleManifest.optional_permissions.filter(
            (p) => !UNUSED_OPTIONAL_PERMISSIONS.has(p) && !NON_OPTIONAL_PERMISSIONS.has(p),
          ),
        ),
      );
    }

    // Optional host permissions
    if (Array.isArray(exampleManifest.optional_host_permissions)) {
      merged.optional_host_permissions = Array.from(
        new Set([
          ...(merged.optional_host_permissions || []),
          ...exampleManifest.optional_host_permissions,
        ]),
      );
    }
  } else if (exampleName) {
    const titleCaseName = titleCaseSlug(exampleName);
    merged.name = titleCaseName;
    merged.description = `Standalone ${titleCaseName} Chrome Extension built with prompt-in-a-box.`;
    merged.action = merged.action || {};
    merged.action.default_title = titleCaseName;
  }

  // Deduplicate: optional permissions must never contain required or non-optional permissions
  if (Array.isArray(merged.optional_permissions)) {
    const reqSet = new Set(Array.isArray(merged.permissions) ? merged.permissions : []);
    merged.optional_permissions = merged.optional_permissions.filter(
      (p) => !reqSet.has(p) && !NON_OPTIONAL_PERMISSIONS.has(p),
    );
  }

  // Deduplicate: optional host permissions must never contain required host permissions
  if (Array.isArray(merged.optional_host_permissions) && Array.isArray(merged.host_permissions)) {
    const reqHostSet = new Set(merged.host_permissions);
    merged.optional_host_permissions = merged.optional_host_permissions.filter(
      (h) => !reqHostSet.has(h),
    );
  }

  // Always enforce standard sandbox and CSP from template
  if (templateManifest.sandbox) {
    merged.sandbox = JSON.parse(JSON.stringify(templateManifest.sandbox));
  }
  if (templateManifest.content_security_policy) {
    merged.content_security_policy = JSON.parse(
      JSON.stringify(templateManifest.content_security_policy),
    );
  }

  return merged;
}
