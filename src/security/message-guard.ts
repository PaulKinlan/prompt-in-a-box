/**
 * Service-worker message sender verification and UI policy enforcement.
 *
 * Ensures privileged runtime messages:
 *   1. Originate only from this extension's own trusted extension pages/contexts
 *      (never from external extensions or arbitrary web content scripts).
 *   2. Respect author-configured `ui.allow*` flags (`allowManualRun`,
 *      `allowClearAudit`, `allowArtifacts`, `allowDeleteArtifacts`,
 *      `allowTestConnection`, `showStudio`) at the service-worker boundary.
 */

import type { UIConfig } from '../config';

export interface SenderLike {
  id?: string;
  url?: string;
  origin?: string;
  tab?: { id?: number; url?: string };
}

/**
 * Verifies that a runtime message sender belongs to this extension and not to a
 * web page / content script or another extension.
 */
export function isAuthorizedExtensionSender(
  sender: SenderLike | undefined | null,
  extensionId: string,
  extensionBaseUrl?: string,
): boolean {
  if (!sender || !extensionId) return false;
  if (sender.id !== extensionId) return false;

  // If the message came from a tab, ensure the tab's document is an extension page
  // (e.g. options.html, artifacts.html, studio.html) and not an injected content script
  // running on an arbitrary website.
  const baseUrl = extensionBaseUrl || `chrome-extension://${extensionId}/`;
  if (sender.tab) {
    const senderUrl = sender.url || sender.tab.url || '';
    if (!senderUrl.startsWith(baseUrl)) {
      return false;
    }
  } else if (sender.url && !sender.url.startsWith(baseUrl)) {
    return false;
  }

  return true;
}

const CONTENT_SCRIPT_CHANNEL_RE = /^[a-zA-Z0-9._:-]{1,64}$/;

/**
 * Verifies that an incoming runtime message from an injected content script
 * is strictly limited to an explicit `content-script-event` envelope with a
 * validated channel name, originating from a tab owned by this extension.
 *
 * This never authorizes privileged extension RPCs — those remain gated by
 * `isAuthorizedExtensionSender`.
 */
export function isAllowedContentScriptMessage(
  sender: SenderLike | undefined | null,
  extensionId: string,
  msg: unknown,
): boolean {
  if (!sender || !extensionId) return false;
  if (sender.id !== extensionId) return false;
  if (
    !sender.tab ||
    sender.tab.id === undefined ||
    typeof sender.tab.id !== 'number' ||
    !Number.isFinite(sender.tab.id)
  ) {
    return false;
  }

  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) {
    return false;
  }
  const proto = Object.getPrototypeOf(msg);
  if (proto !== Object.prototype && proto !== null) {
    return false;
  }

  const record = msg as Record<string, unknown>;
  if (record.type !== 'content-script-event') {
    return false;
  }
  if (typeof record.channel !== 'string' || !CONTENT_SCRIPT_CHANNEL_RE.test(record.channel)) {
    return false;
  }

  return true;
}

export interface PolicyCheckResult {
  allowed: boolean;
  error?: string;
}

/**
 * Enforces configured UI capability flags in the background service worker.
 */
export function checkMessagePolicy(
  msgType: string,
  ui: Partial<UIConfig> | undefined,
): PolicyCheckResult {
  if (!ui) return { allowed: true };

  switch (msgType) {
    case 'run-now':
    case 'stop-run':
    case 'ui-interaction':
      if (ui.allowManualRun === false) {
        return {
          allowed: false,
          error: 'Manual agent runs are disabled by extension configuration.',
        };
      }
      return { allowed: true };

    case 'undo-action':
    case 'action-toast-undo':
      if (ui.allowManualRun === false && ui.showHistory === false) {
        return {
          allowed: false,
          error: 'Undo actions are disabled by extension configuration.',
        };
      }
      return { allowed: true };

    case 'get-action-history':
      if (ui.showHistory === false) {
        return {
          allowed: false,
          error: 'Action history access is disabled by extension configuration.',
        };
      }
      return { allowed: true };

    case 'get-live-logs':
    case 'clear-live-logs':
      if (ui.showAuditLog === false && ui.showToolCallDetails === false) {
        return {
          allowed: false,
          error: 'Live log access is disabled by extension configuration.',
        };
      }
      return { allowed: true };

    case 'test-provider':
      if (ui.allowTestConnection === false) {
        return {
          allowed: false,
          error: 'Provider connection testing is disabled by extension configuration.',
        };
      }
      return { allowed: true };

    case 'get-audit-index':
    case 'get-audit-entry':
      if (ui.showAuditLog === false) {
        return {
          allowed: false,
          error: 'Audit log access is disabled by extension configuration.',
        };
      }
      return { allowed: true };

    case 'clear-audit':
      if (ui.allowClearAudit === false) {
        return {
          allowed: false,
          error: 'Clearing the audit log is disabled by extension configuration.',
        };
      }
      return { allowed: true };

    case 'list-artifacts':
    case 'get-artifact':
      if (ui.allowArtifacts === false) {
        return {
          allowed: false,
          error: 'Artifacts access is disabled by extension configuration.',
        };
      }
      return { allowed: true };

    case 'delete-artifact':
    case 'clear-artifacts':
      if (ui.allowArtifacts === false || ui.allowDeleteArtifacts === false) {
        return {
          allowed: false,
          error: 'Deleting artifacts is disabled by extension configuration.',
        };
      }
      return { allowed: true };

    case 'studio-test-run':
      if (ui.showStudio !== true) {
        return {
          allowed: false,
          error: 'Studio test runs are disabled by extension configuration.',
        };
      }
      return { allowed: true };

    default:
      return { allowed: true };
  }
}
