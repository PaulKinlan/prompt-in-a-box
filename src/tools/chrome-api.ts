/**
 * Universal Chrome Extension MV3 API Bridge Tools
 *
 * Exposes `chrome_discover`, `chrome_call`, and `permission_request` using
 * `@earendil-works/pi-schema` via `defineTool`.
 */

import { arr, bool, obj, opt, str, unknown } from '@earendil-works/pi-schema';
import { discoverChromeApis, invokeChromeApi } from '../chrome-bridge';
import { getStaticConfig } from '../config';
import { defineTool } from './define';

export interface ActivePermissionRequest {
  id: string;
  permissions: string[];
  origins: string[];
  reason: string;
  createdAt: number;
}

export const chromeDiscover = defineTool({
  description:
    'Discover available Chrome Extension MV3 APIs, their permission status, risk tier, and callable methods (inspecting both curated metadata and live runtime chrome.* namespaces).',
  parameters: obj({
    namespace: opt(
      str({
        description:
          'Optional Chrome API namespace to inspect (e.g. "action", "tabs", "declarativeNetRequest", "storage.sync", "system.cpu", "ai"). Omit to list namespaces.',
      }),
    ),
    includeUngranted: opt(
      bool({
        description:
          'When true, also include Chrome API namespaces whose optional permission is not yet granted. Defaults to false.',
      }),
    ),
  }),
  execute: async ({ namespace, includeUngranted }) => {
    return await discoverChromeApis({ namespace, includeUngranted });
  },
});

export const chromeCall = defineTool({
  description:
    'Invoke any granted Chrome Extension MV3 API method safely through the policy-enforced bridge (e.g. "action.setBadgeText", "storage.sync.get", "declarativeNetRequest.updateDynamicRules", "scripting.insertCSS", "tabs.discard", "system.cpu.getInfo"). Reserved internal storage keys and unsafe URLs are blocked automatically.',
  parameters: obj({
    api: str({
      minLength: 1,
      description:
        'Dotted Chrome API method path, e.g. "action.setBadgeText", "storage.sync.get", "declarativeNetRequest.getDynamicRules", "tabs.discard".',
    }),
    args: opt(
      arr(unknown(), {
        description: 'Positional arguments array to pass to the Chrome API method.',
      }),
    ),
  }),
  execute: async ({ api, args }) => {
    const res = await invokeChromeApi(api, args ?? []);
    if (!res.ok && res.missingPermission) {
      return {
        ok: false,
        api: res.api,
        error: res.error,
        missingPermission: res.missingPermission,
        tier: res.tier,
        hint: 'You can call permission_request to present a one-click Grant button to the user.',
      };
    }
    return res;
  },
});

export const permissionRequestPrompt = defineTool({
  description:
    'Prompt the user with a one-click Grant & Retry banner in the extension Popup and Side Panel to grant optional Chrome permissions or host origins needed for a task.',
  parameters: obj({
    permissions: arr(str({ minLength: 1 }), {
      description:
        'Chrome optional permission names to request (e.g. ["declarativeNetRequest", "cookies"]).',
    }),
    origins: opt(
      arr(str({ minLength: 1 }), {
        description:
          'Optional host permission match patterns to request (e.g. ["https://example.com/*"]).',
      }),
    ),
    reason: str({
      minLength: 1,
      description: 'Clear, concise user-facing explanation of why these permissions are needed.',
    }),
  }),
  execute: async ({ permissions, origins, reason }) => {
    const cleanPermissions = Array.from(
      new Set(permissions.map((p) => p.trim()).filter(Boolean)),
    );
    const cleanOrigins = Array.from(
      new Set((origins ?? []).map((o) => o.trim()).filter(Boolean)),
    );
    const cleanReason = reason.trim();

    if (cleanPermissions.length === 0 && cleanOrigins.length === 0) {
      return {
        ok: false,
        error: 'At least one permission or origin must be specified.',
      };
    }

    const SAFE_ORIGIN_PATTERN_RE =
      /^(?:\*|https?):\/\/(?:\*|\*\.[a-z0-9.-]+|[a-z0-9.-]+(?::\d+)?)\/.*$/i;
    const invalidOrigins = cleanOrigins.filter((o) => !SAFE_ORIGIN_PATTERN_RE.test(o));
    if (invalidOrigins.length > 0) {
      return {
        ok: false,
        error: `Invalid or unsupported origin match pattern(s): ${invalidOrigins.join(', ')}. Only http://, https://, and *:// match patterns are allowed.`,
        invalidOrigins,
      };
    }

    // Check against static extension policy (fail closed if policy lookup fails)
    try {
      const staticCfg = await getStaticConfig();
      const blocked = new Set(staticCfg?.permissions?.blocked ?? []);
      const allowed = Array.isArray(staticCfg?.permissions?.allowed)
        ? new Set(staticCfg.permissions.allowed)
        : null;

      const disallowed = cleanPermissions.filter(
        (p) => blocked.has(p) || (allowed !== null && !allowed.has(p)),
      );
      if (disallowed.length > 0) {
        return {
          ok: false,
          error: `Requested permission(s) blocked by extension policy: ${disallowed.join(', ')}.`,
          blockedPermissions: disallowed,
        };
      }
    } catch {
      return {
        ok: false,
        error: 'Unable to verify extension permission policy; request refused.',
      };
    }

    const request: ActivePermissionRequest = {
      id: `perm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      permissions: cleanPermissions,
      origins: cleanOrigins,
      reason: cleanReason,
      createdAt: Date.now(),
    };

    await chrome.storage.local.set({ activePermissionRequest: request });

    try {
      const maybePromise = chrome.runtime.sendMessage({
        type: 'permission-request-updated',
        request,
      });
      if (maybePromise && typeof (maybePromise as Promise<unknown>).catch === 'function') {
        (maybePromise as Promise<unknown>).catch(() => {});
      }
    } catch {
      // No UI listener open
    }

    try {
      if (chrome.action?.setBadgeText) {
        await chrome.action.setBadgeText({ text: '?' });
      }
      if (chrome.action?.setBadgeBackgroundColor) {
        await chrome.action.setBadgeBackgroundColor({ color: '#f59e0b' });
      }
    } catch {
      // Ignore badge failures
    }

    return {
      ok: true,
      pending: true,
      request,
      message:
        'Permission request queued for the user. A one-click Grant & Retry banner is now visible in the extension Popup and Side Panel.',
    };
  },
});
