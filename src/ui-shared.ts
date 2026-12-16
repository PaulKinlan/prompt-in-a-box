/**
 * Shared UI helpers used across extension surfaces (popup, sidepanel, options,
 * artifacts browser, and declarative UIRenderer).
 */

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
      auditIndex = (await chrome.runtime.sendMessage({ type: 'get-audit-index' })) || [];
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
