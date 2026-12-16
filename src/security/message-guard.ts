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
    case 'ui-interaction':
      if (ui.allowManualRun === false) {
        return {
          allowed: false,
          error: 'Manual agent runs are disabled by extension configuration.',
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
