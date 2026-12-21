/**
 * Shared UI helpers used across extension surfaces (popup, sidepanel, options,
 * artifacts browser, and declarative UIRenderer).
 */

import { isOptionalPermissionAllowed } from './capabilities';
import {
  readAgentSettingsValues,
  writeAgentSettingsValues,
  type AgentSettingsConfig,
} from './config';

/**
 * Escapes HTML special characters consistently (`&`, `<`, `>`, `"`, `'`).
 */
export function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c] as string));
}

export interface RenderAgentSettingsOptions {
  cardEl: HTMLElement | null;
  fieldsEl: HTMLElement | null;
  titleEl?: HTMLElement | null;
  agentSettings?: AgentSettingsConfig | null;
  compact?: boolean;
}

/**
 * Renders the user-configured Agent Settings card for both popup and sidepanel.
 */
export async function renderAgentSettingsCard(opts: RenderAgentSettingsOptions): Promise<void> {
  const { cardEl, fieldsEl, titleEl, agentSettings, compact = false } = opts;
  if (!cardEl || !fieldsEl) return;

  const fields = agentSettings?.fields;
  if (!fields || fields.length === 0) {
    cardEl.style.display = 'none';
    return;
  }

  cardEl.style.display = 'block';
  if (agentSettings?.title && titleEl) {
    titleEl.textContent = agentSettings.title;
  }

  const values = await readAgentSettingsValues(agentSettings);

  fieldsEl.innerHTML = '';
  for (const field of fields) {
    const val = values[field.id] !== undefined ? values[field.id] : field.default;

    const row = document.createElement('div');
    row.style.display = 'flex';
    row.style.flexDirection = 'column';
    row.style.gap = '4px';

    if (field.type === 'boolean') {
      const label = document.createElement('label');
      label.style.display = 'flex';
      label.style.alignItems = 'center';
      label.style.gap = '8px';
      label.style.cursor = 'pointer';
      label.style.fontSize = compact ? '12px' : '12.5px';
      label.style.fontWeight = '500';

      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = Boolean(val);
      chk.addEventListener('change', async () => {
        values[field.id] = chk.checked;
        await writeAgentSettingsValues(agentSettings, values);
      });

      label.appendChild(chk);
      const span = document.createElement('span');
      span.textContent = field.label;
      label.appendChild(span);
      row.appendChild(label);
    } else if (field.type === 'select') {
      const topRow = document.createElement('div');
      topRow.style.display = 'flex';
      topRow.style.justifyContent = 'space-between';
      topRow.style.alignItems = 'center';
      topRow.style.gap = '8px';

      const selectId = `agent-setting-${field.id.replace(/[^a-z0-9_-]/gi, '_')}`;
      const label = document.createElement('label');
      label.htmlFor = selectId;
      label.textContent = field.label;
      label.style.fontSize = compact ? '11.5px' : '12px';
      label.style.fontWeight = '600';
      label.style.margin = '0';

      const select = document.createElement('select');
      select.id = selectId;
      select.style.padding = compact ? '2px 6px' : '3px 8px';
      select.style.fontSize = compact ? '11px' : '11.5px';
      select.style.borderRadius = '5px';
      select.style.background = 'var(--color-bg-base)';
      select.style.color = 'var(--color-text-primary)';
      select.style.border = '1px solid var(--color-border)';

      for (const opt of field.options || []) {
        const optionEl = document.createElement('option');
        optionEl.value = opt.value;
        optionEl.textContent = opt.label;
        if (opt.value === val) optionEl.selected = true;
        select.appendChild(optionEl);
      }

      select.addEventListener('change', async () => {
        values[field.id] = select.value;
        await writeAgentSettingsValues(agentSettings, values);
      });

      topRow.appendChild(label);
      topRow.appendChild(select);
      row.appendChild(topRow);
    }

    const descText = field.description || field.hint;
    if (descText) {
      const desc = document.createElement('div');
      desc.textContent = descText;
      desc.style.fontSize = compact ? '10.5px' : '11px';
      desc.style.color = 'var(--color-text-muted)';
      row.appendChild(desc);
    }

    fieldsEl.appendChild(row);
  }
}

export interface ActiveUndoToast {
  id: string;
  message: string;
  undoLabel: string;
  expiresAt: number;
}

export interface BindUndoToastOptions {
  bannerEl: HTMLElement | null;
  msgEl?: HTMLElement | null;
  undoBtnEl?: HTMLButtonElement | null;
  dismissBtnEl?: HTMLButtonElement | null;
  onStatus?: (text: string, kind: 'ok' | 'error' | 'info') => void;
  onUndone?: () => Promise<void> | void;
}

/**
 * Checks chrome.storage.local for an active undo toast and binds click handlers.
 * Always restores `#undoToastBtn` disabled state and label if undo fails.
 */
export async function bindUndoToastBanner(opts: BindUndoToastOptions): Promise<void> {
  const { bannerEl, msgEl, undoBtnEl, dismissBtnEl, onStatus, onUndone } = opts;
  if (!bannerEl) return;

  const stored = await chrome.storage.local.get('activeUndoToast');
  const toastData = stored.activeUndoToast as ActiveUndoToast | undefined;

  if (toastData && toastData.expiresAt > Date.now()) {
    const label = toastData.undoLabel || 'Undo';
    bannerEl.style.display = 'flex';
    if (msgEl) msgEl.textContent = toastData.message;
    if (undoBtnEl) {
      undoBtnEl.disabled = false;
      undoBtnEl.textContent = label;
      undoBtnEl.onclick = async () => {
        undoBtnEl.textContent = 'Undoing…';
        undoBtnEl.disabled = true;
        try {
          const res = (await chrome.runtime.sendMessage({ type: 'action-toast-undo' })) as
            | { ok?: boolean; error?: string }
            | undefined;
          if (res && (res.ok === false || res.error)) {
            throw new Error(res.error || 'Undo operation was rejected');
          }
          bannerEl.style.display = 'none';
          undoBtnEl.disabled = false;
          undoBtnEl.textContent = label;
          onStatus?.('Action undone successfully', 'ok');
          await onUndone?.();
        } catch (err) {
          undoBtnEl.disabled = false;
          undoBtnEl.textContent = label;
          const msg = err instanceof Error ? err.message : String(err);
          onStatus?.(`Undo failed: ${msg}`, 'error');
        }
      };
    }

    if (dismissBtnEl) {
      dismissBtnEl.onclick = async () => {
        try {
          await chrome.runtime.sendMessage({ type: 'action-toast-dismiss' });
        } catch {
          // Dismiss banner locally even if SW message fails
        }
        bannerEl.style.display = 'none';
      };
    }
  } else {
    bannerEl.style.display = 'none';
  }
}

export interface ActivePermissionRequest {
  id: string;
  permissions: string[];
  origins?: string[];
  reason: string;
  createdAt: number;
}

export interface RenderPermissionRequestBannerOptions {
  onGranted?: (permissions: string[]) => void;
  onDismissed?: () => void;
  onStatus?: (text: string, kind: 'ok' | 'error' | 'info') => void;
}

async function clearPermissionQuestionBadge(): Promise<void> {
  try {
    const actionApi = typeof chrome !== 'undefined' ? chrome.action : undefined;
    if (!actionApi?.setBadgeText) return;
    if (typeof actionApi.getBadgeText === 'function') {
      const current = await actionApi.getBadgeText({});
      if (current && current !== '?') return;
    }
    await actionApi.setBadgeText({ text: '' });
  } catch {
    // Ignore when action badge API is unavailable
  }
}

/**
 * Renders a one-click runtime permission grant card when an agent has stored an
 * `activePermissionRequest` in `chrome.storage.local`.
 *
 * Uses strictly DOM element creation + `textContent` (MV3 CSP compliant) and
 * calls `chrome.permissions.request` synchronously inside the click handler to
 * preserve Chrome's user-gesture requirement.
 */
export async function renderPermissionRequestBanner(
  container: HTMLElement,
  options?: RenderPermissionRequestBannerOptions,
): Promise<void> {
  if (!container) return;

  let req: ActivePermissionRequest | undefined;
  try {
    const stored = await chrome.storage.local.get('activePermissionRequest');
    req = stored.activePermissionRequest as ActivePermissionRequest | undefined;
  } catch {
    req = undefined;
  }

  const perms = Array.isArray(req?.permissions)
    ? req.permissions.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    : [];
  const origins = Array.isArray(req?.origins)
    ? req.origins.filter((o): o is string => typeof o === 'string' && o.trim().length > 0)
    : [];

  const requestablePerms = perms.filter((p) => isOptionalPermissionAllowed(p));
  const manifestOnlyPerms = perms.filter((p) => !isOptionalPermissionAllowed(p));
  const canRequestRuntime = requestablePerms.length > 0 || origins.length > 0;

  if (!req || (perms.length === 0 && origins.length === 0)) {
    container.replaceChildren();
    container.style.display = 'none';
    return;
  }

  container.style.display = 'block';
  container.replaceChildren();

  const card = document.createElement('div');
  card.setAttribute('role', 'alert');
  card.setAttribute('aria-live', 'polite');
  card.dataset.permissionRequestId = req.id || '';
  card.style.cssText = [
    'background: var(--color-card-base, #ffffff)',
    'border: 1px solid var(--color-warning, #f59e0b)',
    'border-left: 3px solid var(--color-warning, #f59e0b)',
    'border-radius: var(--pib-radius-sm, 8px)',
    'padding: 10px 12px',
    'display: flex',
    'flex-direction: column',
    'gap: 8px',
    'box-shadow: var(--pib-shadow-sm, 0 1px 2px rgba(0, 0, 0, 0.08))',
  ].join('; ');

  // Header
  const header = document.createElement('div');
  header.style.cssText = 'display: flex; align-items: center; justify-content: space-between; gap: 8px;';

  const titleEl = document.createElement('div');
  titleEl.style.cssText = 'font-size: 12px; font-weight: 700; color: var(--color-text-primary, inherit); display: flex; align-items: center; gap: 6px;';
  const titleBadge = document.createElement('span');
  titleBadge.textContent = 'Permission Needed';
  titleEl.appendChild(titleBadge);
  header.appendChild(titleEl);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Dismiss permission request');
  closeBtn.textContent = '×';
  closeBtn.style.cssText = [
    'background: transparent',
    'border: none',
    'color: var(--color-text-muted, #64748b)',
    'font-size: 16px',
    'line-height: 1',
    'padding: 0 2px',
    'cursor: pointer',
  ].join('; ');
  header.appendChild(closeBtn);
  card.appendChild(header);

  // Requested permission & origin badges
  const badgesRow = document.createElement('div');
  badgesRow.style.cssText = 'display: flex; flex-wrap: wrap; gap: 4px;';

  for (const perm of perms) {
    const isManifestOnly = !isOptionalPermissionAllowed(perm);
    const badge = document.createElement('span');
    badge.textContent = isManifestOnly ? `${perm} (manifest-only)` : perm;
    if (isManifestOnly) {
      badge.title = 'Must be declared in manifest.json — cannot be granted via chrome.permissions.request()';
    }
    badge.style.cssText = [
      'font-family: var(--pib-font-mono, monospace)',
      'font-size: 10.5px',
      'font-weight: 600',
      'padding: 2px 6px',
      'border-radius: 4px',
      'background: var(--color-warning-bg, rgba(245, 158, 11, 0.14))',
      'color: var(--color-warning, #b45309)',
      'border: 1px solid var(--color-warning-border, rgba(245, 158, 11, 0.35))',
    ].join('; ');
    badgesRow.appendChild(badge);
  }

  for (const origin of origins) {
    const badge = document.createElement('span');
    badge.textContent = origin;
    badge.style.cssText = [
      'font-family: var(--pib-font-mono, monospace)',
      'font-size: 10.5px',
      'font-weight: 600',
      'padding: 2px 6px',
      'border-radius: 4px',
      'background: var(--color-card-muted, rgba(148, 163, 184, 0.16))',
      'color: var(--color-text-secondary, #475569)',
      'border: 1px solid var(--color-border, rgba(148, 163, 184, 0.3))',
    ].join('; ');
    badgesRow.appendChild(badge);
  }
  card.appendChild(badgesRow);

  // Reason text
  const reasonEl = document.createElement('div');
  reasonEl.textContent =
    typeof req.reason === 'string' && req.reason.trim().length > 0
      ? req.reason.trim()
      : 'The agent needs additional Chrome permissions to complete this task.';
  reasonEl.style.cssText = 'font-size: 11.5px; line-height: 1.4; color: var(--color-text-secondary, #475569);';
  card.appendChild(reasonEl);

  if (manifestOnlyPerms.length > 0) {
    const manifestNoteEl = document.createElement('div');
    const isPlural = manifestOnlyPerms.length > 1;
    manifestNoteEl.textContent = `${manifestOnlyPerms.join(', ')} ${isPlural ? 'are manifest-only permissions and must' : 'is a manifest-only permission and must'} be declared in manifest.json (enable in Studio & export) — Chrome cannot grant ${isPlural ? 'them' : 'it'} at runtime via chrome.permissions.request().`;
    manifestNoteEl.style.cssText = [
      'font-size: 11px',
      'line-height: 1.4',
      'padding: 6px 8px',
      'border-radius: 6px',
      'background: var(--color-warning-bg, rgba(245, 158, 11, 0.12))',
      'color: var(--color-warning, #b45309)',
      'border: 1px solid var(--color-warning-border, rgba(245, 158, 11, 0.3))',
    ].join('; ');
    card.appendChild(manifestNoteEl);
  }

  // Error message slot
  const errorEl = document.createElement('div');
  errorEl.style.cssText = 'display: none; font-size: 11px; line-height: 1.35; color: var(--color-danger, #dc2626);';
  card.appendChild(errorEl);

  // Actions row
  const actionsRow = document.createElement('div');
  actionsRow.style.cssText = 'display: flex; align-items: center; gap: 6px; margin-top: 2px;';

  const dismissBtn = document.createElement('button');
  dismissBtn.type = 'button';
  dismissBtn.textContent = 'Dismiss';
  dismissBtn.style.cssText = [
    ...(canRequestRuntime ? [] : ['flex: 1']),
    'background: transparent',
    'color: var(--color-text-secondary, #64748b)',
    'border: 1px solid var(--color-border, rgba(148, 163, 184, 0.35))',
    'border-radius: 6px',
    'padding: 6px 10px',
    'font-family: inherit',
    'font-size: 11.5px',
    'font-weight: 600',
    'cursor: pointer',
  ].join('; ');

  const handleDismiss = async () => {
    try {
      await chrome.storage.local.remove('activePermissionRequest');
    } catch {
      // Ignore storage errors
    }
    await clearPermissionQuestionBadge();
    container.replaceChildren();
    container.style.display = 'none';
    options?.onDismissed?.();
  };

  closeBtn.addEventListener('click', () => {
    void handleDismiss();
  });
  dismissBtn.addEventListener('click', () => {
    void handleDismiss();
  });

  if (canRequestRuntime) {
    const grantBtn = document.createElement('button');
    grantBtn.type = 'button';
    grantBtn.textContent = 'Grant & Retry';
    grantBtn.style.cssText = [
      'flex: 1',
      'background: var(--color-accent, #2563eb)',
      'color: #ffffff',
      'border: none',
      'border-radius: 6px',
      'padding: 6px 10px',
      'font-family: inherit',
      'font-size: 11.5px',
      'font-weight: 600',
      'cursor: pointer',
    ].join('; ');

    grantBtn.addEventListener('click', async () => {
      const reqPayload: chrome.permissions.Permissions = {};
      if (requestablePerms.length > 0) {
        reqPayload.permissions = requestablePerms as chrome.runtime.ManifestPermission[];
      }
      if (origins.length > 0) {
        reqPayload.origins = origins;
      }

      grantBtn.disabled = true;
      dismissBtn.disabled = true;
      const prevLabel = grantBtn.textContent || 'Grant & Retry';
      grantBtn.textContent = 'Requesting…';
      errorEl.style.display = 'none';

      try {
        // Call chrome.permissions.request synchronously inside the click handler
        // (before any awaited async work) so Chrome preserves the user gesture.
        const granted = await new Promise<boolean>((resolve, reject) => {
          try {
            chrome.permissions.request(reqPayload, (result) => {
              const lastErr = chrome.runtime?.lastError;
              if (lastErr) {
                reject(new Error(lastErr.message || 'Permission request failed'));
                return;
              }
              resolve(Boolean(result));
            });
          } catch (syncErr) {
            reject(syncErr);
          }
        });

        if (!granted) {
          grantBtn.disabled = false;
          dismissBtn.disabled = false;
          grantBtn.textContent = prevLabel;
          errorEl.textContent = 'Permission was not granted. Click "Grant & Retry" to try again or dismiss.';
          errorEl.style.display = 'block';
          options?.onStatus?.('Permission request declined', 'error');
          return;
        }

        await chrome.storage.local.remove('activePermissionRequest');
        await clearPermissionQuestionBadge();

        try {
          await chrome.runtime.sendMessage({ type: 'reschedule-alarm' });
        } catch {
          // Ignore if service worker is waking up
        }

        container.replaceChildren();
        container.style.display = 'none';

        const grantedSummary = [...requestablePerms, ...origins].join(', ');
        options?.onStatus?.(`Granted ${grantedSummary} — retrying…`, 'ok');
        options?.onGranted?.(requestablePerms);

        try {
          chrome.runtime.sendMessage({ type: 'run-now' }).catch(() => {});
        } catch {
          // Ignore
        }
      } catch (err) {
        grantBtn.disabled = false;
        dismissBtn.disabled = false;
        grantBtn.textContent = prevLabel;
        const msg = err instanceof Error ? err.message : String(err);
        errorEl.textContent = `Could not grant permission: ${msg}`;
        errorEl.style.display = 'block';
        options?.onStatus?.(`Permission grant failed: ${msg}`, 'error');
      }
    });

    actionsRow.appendChild(grantBtn);
  }
  actionsRow.appendChild(dismissBtn);
  card.appendChild(actionsRow);

  container.appendChild(card);
}

export interface DiagnosticLogBundleOptions {
  view?: string;
  liveStatus?: unknown;
  logs?: unknown[];
  actionHistory?: unknown[];
  auditIndex?: unknown[];
  filenameTag?: string;
}

export interface DiagnosticLogBundle {
  exportedAt: string;
  manifest: chrome.runtime.Manifest | null;
  view?: string;
  liveStatus: unknown;
  logs: unknown[];
  actionHistory: unknown[];
  auditIndex: unknown[];
}

/**
 * Builds a diagnostic log export bundle across popup, options, and UIRenderer.
 */
export async function buildDiagnosticLogBundle(
  opts: DiagnosticLogBundleOptions = {},
): Promise<DiagnosticLogBundle> {
  let liveStatus = opts.liveStatus;
  let logs = opts.logs;
  let actionHistory = opts.actionHistory;
  let auditIndex = opts.auditIndex;

  if (liveStatus === undefined || logs === undefined) {
    try {
      const liveRes = (await chrome.runtime.sendMessage({ type: 'get-live-logs' })) || {};
      if (liveStatus === undefined) liveStatus = liveRes.status;
      if (logs === undefined) logs = liveRes.logs || [];
    } catch {
      if (logs === undefined) logs = [];
    }
  }

  if (auditIndex === undefined) {
    try {
      const rawAudit = await chrome.runtime.sendMessage({ type: 'get-audit-index' });
      auditIndex = Array.isArray(rawAudit) ? rawAudit : [];
    } catch {
      auditIndex = [];
    }
  }

  if (actionHistory === undefined) {
    try {
      const historyRes = (await chrome.runtime.sendMessage({ type: 'get-action-history', limit: 50 })) || {};
      actionHistory = historyRes.history || [];
    } catch {
      actionHistory = [];
    }
  }

  const manifest =
    typeof chrome !== 'undefined' && chrome.runtime?.getManifest
      ? chrome.runtime.getManifest()
      : null;

  const bundle: DiagnosticLogBundle = {
    exportedAt: new Date().toISOString(),
    manifest,
    ...(opts.view ? { view: opts.view } : {}),
    liveStatus,
    logs: logs || [],
    actionHistory: actionHistory || [],
    auditIndex: auditIndex || [],
  };

  return bundle;
}

/**
 * Triggers a JSON file download for a diagnostic log bundle.
 */
export function downloadDiagnosticLogBundle(
  bundle: DiagnosticLogBundle,
  filenameTag = 'logs',
): void {
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const extName = (bundle.manifest?.name || 'agent').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  a.href = url;
  a.download = `${extName}-${filenameTag}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
