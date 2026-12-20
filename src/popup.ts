/**
 * Popup: quick glance + run trigger + recent artifacts + undo toast banner + agent settings.
 */

import {
  getConfig,
  setConfig,
  activeKey,
  PROVIDER_LABELS,
  getStaticConfig,
} from './config';
import type { AuditEntry } from './audit';
import type { ArtifactIndexEntry, ArtifactKind } from './artifacts';
import { UIRenderer, loadPromptUIBlock, mountDashboardTelemetry, type UISchema } from './ui-renderer';
import {
  escapeHtml,
  renderAgentSettingsCard,
  bindUndoToastBanner,
  renderPermissionRequestBanner,
  buildDiagnosticLogBundle,
  downloadDiagnosticLogBundle,
} from './ui-shared';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

const MAX_POPUP_ARTIFACTS = 5;

function formatTime(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hh = d.getHours().toString().padStart(2, '0');
  const mm = d.getMinutes().toString().padStart(2, '0');
  if (sameDay) return `${hh}:${mm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

function kindBadgeClass(kind: ArtifactKind): string {
  if (kind.startsWith('image-')) return 'kind-image';
  if (kind === 'json') return 'kind-json';
  if (kind === 'html') return 'kind-html';
  return '';
}

async function loadSummary(): Promise<void> {
  const cfg = await getConfig();
  const staticCfg = await getStaticConfig();
  const manifest = chrome.runtime.getManifest();

  document.title = manifest.name;
  if ($('extName')) $('extName').textContent = manifest.name;
  if ($('version')) $('version').textContent = 'v' + manifest.version;
  if ($('summaryProvider')) $('summaryProvider').textContent = PROVIDER_LABELS[cfg.provider] || cfg.provider;
  if ($('summaryModel')) $('summaryModel').textContent = cfg.model;
  const scheduleEl = document.getElementById('summarySchedule') as HTMLSelectElement | null;
  if (scheduleEl) {
    const mins = cfg.alarmMinutes <= 0 ? 0 : cfg.alarmMinutes;
    const hasOption = Array.from(scheduleEl.options).some((o) => Number(o.value) === mins);
    if (!hasOption && mins > 0) {
      const opt = document.createElement('option');
      opt.value = String(mins);
      opt.textContent = `Every ${mins}m`;
      scheduleEl.appendChild(opt);
    }
    scheduleEl.value = String(mins);
    scheduleEl.disabled = Boolean(staticCfg.schedule?.lockSchedule);
    if (!scheduleEl.dataset.wired) {
      scheduleEl.dataset.wired = 'true';
      scheduleEl.addEventListener('change', async () => {
        const nextMins = Math.max(0, parseInt(scheduleEl.value, 10) || 0);
        await setConfig({ alarmMinutes: nextMins });
        await chrome.runtime.sendMessage({ type: 'reschedule-alarm' }).catch(() => {});
      });
    }
  }

  const hasKey = Boolean(activeKey(cfg));
  const keyBadge = $('keyStatusBadge');
  const keyText = $('keyStatusText');
  const runBtn = $('runNow') as HTMLButtonElement;

  if (hasKey) {
    keyBadge.className = 'key-status ready';
    keyText.textContent = 'Key Ready';
    runBtn.disabled = false;
  } else {
    keyBadge.className = 'key-status missing';
    keyText.textContent = 'Setup Key →';
    runBtn.disabled = true;
    showStatus('No API key configured. Click "Setup Key" to configure in settings.', 'error');
  }

  // Feature flag and UI config enforcement
  if (staticCfg.features?.allowManualRun === false || cfg.ui?.allowManualRun === false) {
    runBtn.style.display = 'none';
  }
  if (staticCfg.features?.allowArtifacts === false || cfg.ui?.allowArtifacts === false || cfg.ui?.showRecentArtifacts === false) {
    if ($('artifactsSection')) $('artifactsSection').style.display = 'none';
    if ($('openArtifacts')) $('openArtifacts').style.display = 'none';
    if ($('openArtifactsTop')) $('openArtifactsTop').style.display = 'none';
  }
  if (staticCfg.features?.allowSidePanel === false || cfg.ui?.allowSidePanel === false) {
    if ($('openSidePanelBtn')) $('openSidePanelBtn').style.display = 'none';
    if ($('openSidePanel')) $('openSidePanel').style.display = 'none';
  }
  if (cfg.ui?.showStatusCard === false) {
    if ($('runtimeStatusCard')) $('runtimeStatusCard').style.display = 'none';
    else {
      const sc = document.querySelector('.status-card') as HTMLElement | null;
      if (sc) sc.style.display = 'none';
    }
  }
  if (cfg.ui?.showScheduleSummary === false && $('summarySchedule')) {
    $('summarySchedule').style.display = 'none';
  }
  if (cfg.ui?.showKeyStatusBadge === false && $('keyStatusBadge')) {
    $('keyStatusBadge').style.display = 'none';
  }
  if (cfg.ui?.showVersionBadge === false && $('version')) {
    $('version').style.display = 'none';
  }
  if (cfg.ui?.showPopupHeader === false && $('popupHeader')) {
    $('popupHeader').style.display = 'none';
  }
  if (cfg.ui?.showPopupFooter === false && $('popupFooter')) {
    $('popupFooter').style.display = 'none';
  }
  if (cfg.ui?.allowSettingsAccess === false) {
    if ($('openOptionsTop')) $('openOptionsTop').style.display = 'none';
    if ($('openOptions')) $('openOptions').style.display = 'none';
  }
  if (cfg.ui?.showStudio === true) {
    if ($('openStudioTop')) $('openStudioTop').style.display = '';
    if ($('openStudio')) $('openStudio').style.display = '';
  } else {
    if ($('openStudioTop')) $('openStudioTop').style.display = 'none';
    if ($('openStudio')) $('openStudio').style.display = 'none';
  }

  if (
    cfg.ui?.showAgentUI === false ||
    staticCfg.features?.showAgentUI === false ||
    (staticCfg as any).showAgentUI === false ||
    cfg.ui?.showAuditUI === false ||
    staticCfg.features?.showAuditUI === false ||
    (staticCfg as any).showAuditUI === false
  ) {
    if ($('viewSwitcher')) $('viewSwitcher').style.display = 'none';
    if ($('dynamicPopup')) $('dynamicPopup').style.display = 'none';
    if ($('standardPopup')) $('standardPopup').style.display = 'block';
  }

  // Load Undo Toast Banner
  await checkUndoToast();

  // Load User Agent Settings
  await loadAgentSettings();
}

async function checkUndoToast(): Promise<void> {
  await bindUndoToastBanner({
    bannerEl: $('undoToastBanner'),
    msgEl: $('undoToastMsg'),
    undoBtnEl: document.getElementById('undoToastBtn') as HTMLButtonElement | null,
    dismissBtnEl: document.getElementById('dismissToastBtn') as HTMLButtonElement | null,
    onStatus: (text, kind) => showStatus(text, kind),
  });
}

function ensurePermissionRequestHost(): HTMLElement {
  let host = document.getElementById('permissionRequestHost');
  if (host) return host;
  host = document.createElement('div');
  host.id = 'permissionRequestHost';
  host.style.display = 'none';
  host.style.margin = '10px 16px 0';

  const undoBanner = document.getElementById('undoToastBanner');
  const viewSwitcherEl = document.getElementById('viewSwitcher');
  const stdPopup = document.getElementById('standardPopup');
  const mainEl = document.querySelector('main');

  if (undoBanner && undoBanner.parentElement) {
    undoBanner.parentElement.insertBefore(host, undoBanner.nextSibling);
  } else if (viewSwitcherEl && viewSwitcherEl.parentElement) {
    viewSwitcherEl.parentElement.insertBefore(host, viewSwitcherEl);
  } else if (stdPopup && stdPopup.parentElement) {
    stdPopup.parentElement.insertBefore(host, stdPopup);
  } else if (mainEl) {
    mainEl.prepend(host);
  } else {
    document.body.prepend(host);
  }
  return host;
}

async function checkPermissionRequest(): Promise<void> {
  const host = ensurePermissionRequestHost();
  await renderPermissionRequestBanner(host, {
    onStatus: (text, kind) => showStatus(text, kind),
    onGranted: () => {
      setRunButtonState(true, 'Retrying with new permissions…');
    },
  });
}

// Live update Undo Toast & Permission Request banners
if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (changes.activeUndoToast || changes.lastSortSnapshot) {
      void checkUndoToast();
    }
    if (changes.activePermissionRequest) {
      void checkPermissionRequest();
    }
  });
}

async function loadAgentSettings(): Promise<void> {
  const cfg = await getConfig();
  await renderAgentSettingsCard({
    cardEl: $('agentSettingsCard'),
    fieldsEl: $('agentSettingsFields'),
    titleEl: $('agentSettingsTitle'),
    agentSettings: cfg.agentSettings,
  });
}

function showStatus(text: string, kind: 'ok' | 'error' | 'info' = 'info'): void {
  const el = $('status');
  el.textContent = text;
  el.className = `status-box show ${kind}`;
}

async function loadArtifacts(): Promise<void> {
  const staticCfg = await getStaticConfig();
  if (staticCfg.features?.allowArtifacts === false) return;

  const artifacts = (await chrome.runtime.sendMessage({
    type: 'list-artifacts',
  })) as ArtifactIndexEntry[] | { error: string };

  const listEl = $('artifactList');
  if (!Array.isArray(artifacts) || artifacts.length === 0) {
    listEl.innerHTML = `<div class="empty-state">No artifacts produced yet.</div>`;
    return;
  }

  const recent = artifacts.slice(0, MAX_POPUP_ARTIFACTS);
  listEl.innerHTML = '';
  for (const a of recent) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'artifact-item';
    btn.dataset.id = a.artifactId;

    const badge = document.createElement('span');
    const badgeExtra = kindBadgeClass(a.kind);
    badge.className = badgeExtra ? `kind-badge ${badgeExtra}` : 'kind-badge';
    badge.textContent = a.kind;
    btn.appendChild(badge);

    const title = document.createElement('div');
    title.className = 'artifact-title';
    title.textContent = a.title;
    btn.appendChild(title);

    const time = document.createElement('div');
    time.className = 'artifact-time';
    time.textContent = formatTime(a.createdAt);
    btn.appendChild(time);

    btn.addEventListener('click', () => {
      void chrome.tabs.create({
        url: chrome.runtime.getURL(`dist/artifacts.html?id=${encodeURIComponent(a.artifactId)}`),
      });
    });
    listEl.appendChild(btn);
  }
}

// ─── Dashboard Telemetry (Live Progress Card & Live Console Drawer) ──
const dashboardProgressMount = $('dashboardProgressMount');
const dashboardConsoleMount = $('dashboardConsoleMount');
const dashboardTelemetry = mountDashboardTelemetry(dashboardProgressMount, dashboardConsoleMount);

function setRunButtonState(running: boolean, label = 'Running agent…'): void {
  const btn = $('runNow') as HTMLButtonElement | null;
  if (!btn) return;
  const isCurrentlyRunning = btn.dataset.running === 'true';
  if (running) {
    btn.disabled = true;
    if (isCurrentlyRunning) {
      const span = btn.querySelector('span');
      if (span) span.textContent = label;
      return;
    }
    btn.dataset.running = 'true';
    btn.innerHTML = `
      <svg class="spin-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <path d="M21 12a9 9 0 1 1-6.219-8.56"></path>
      </svg>
      <span>${escapeHtml(label)}</span>
    `;
  } else {
    btn.dataset.running = 'false';
    const hasConfiguredKey = btn.dataset.hasKey !== 'false';
    btn.disabled = !hasConfiguredKey;
    btn.innerHTML = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
        <polygon points="5 3 19 12 5 21 5 3"></polygon>
      </svg>
      <span>Run Agent Now</span>
    `;
  }
}

$('runNow').addEventListener('click', async () => {
  dashboardTelemetry.startProgress('Running agent task...');
  setRunButtonState(true);
  try {
    const result = (await chrome.runtime.sendMessage({
      type: 'run-now',
    })) as AuditEntry;

    if (result.status === 'ok') {
      const cfg = await getConfig();
      const costSuffix = cfg.ui?.showCosts !== false ? ` · $${result.tokens.estimatedCost.toFixed(4)}` : '';
      showStatus(
        `✓ OK · ${result.toolCalls.length} tool call(s)${costSuffix}`,
        'ok',
      );
    } else if (result.status === 'stopped') {
      showStatus('Run stopped by user', 'ok');
    } else {
      showStatus(result.summary || 'Run completed with error', 'error');
    }
    await loadArtifacts();
    await checkUndoToast();
  } catch (err) {
    showStatus(err instanceof Error ? err.message : String(err), 'error');
  } finally {
    setRunButtonState(false);
  }
});

async function openSidePanel(): Promise<void> {
  try {
    const currentWindow = await chrome.windows.getCurrent();
    if (currentWindow?.id) {
      await chrome.sidePanel.open({ windowId: currentWindow.id });
      window.close();
    }
  } catch (err) {
    console.warn('Failed to open side panel:', err);
  }
}

if ($('openSidePanelBtn')) $('openSidePanelBtn').addEventListener('click', () => void openSidePanel());
if ($('openSidePanel')) $('openSidePanel').addEventListener('click', () => void openSidePanel());

if ($('keyStatusBadge')) {
  $('keyStatusBadge').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });
}

if ($('openOptionsTop')) {
  $('openOptionsTop').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });
}

if ($('openOptions')) {
  $('openOptions').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });
}

const openArtifactsBrowser = () => {
  void chrome.tabs.create({
    url: chrome.runtime.getURL('dist/artifacts.html'),
  });
};

if ($('openArtifacts')) $('openArtifacts').addEventListener('click', openArtifactsBrowser);
if ($('openArtifactsTop')) $('openArtifactsTop').addEventListener('click', openArtifactsBrowser);

export function openExtensionStudio(): void {
  const url = (typeof chrome !== 'undefined' && chrome.runtime?.getURL)
    ? chrome.runtime.getURL('dist/studio.html')
    : 'studio.html';
  if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
    chrome.tabs.create({ url });
  } else {
    window.open(url, '_blank');
  }
}

const openStudioTopBtn = $('openStudioTop');
if (openStudioTopBtn) {
  openStudioTopBtn.addEventListener('click', () => openExtensionStudio());
}

const openStudioBtn = $('openStudio');
if (openStudioBtn) {
  openStudioBtn.addEventListener('click', () => openExtensionStudio());
}

const exportLogsBtn = $('exportLogsBtn');
if (exportLogsBtn) {
  exportLogsBtn.addEventListener('click', async (e) => {
    e.preventDefault();
    try {
      const bundle = await buildDiagnosticLogBundle();
      downloadDiagnosticLogBundle(bundle, 'logs');
      showStatus('Logs exported successfully', 'ok');
    } catch (err) {
      showStatus(`Export failed: ${(err as Error).message}`, 'error');
    }
  });
}

// ─── Dynamic View Toggle Controller ─────────────────────────────────
const dynamicContainer = $('dynamicPopup');
const standardContainer = $('standardPopup');
const viewSwitcher = $('viewSwitcher');
const standardTab = $('switchToStandard');
const dynamicTab = $('switchToDynamic');
const renderer = new UIRenderer(dynamicContainer, 'popup');

function getComponents(spec?: UISchema | null): any[] {
  if (!spec) return [];
  if (Array.isArray(spec.layout)) return spec.layout;
  if (Array.isArray(spec.components)) return spec.components;
  return [];
}

async function checkDynamicUI(): Promise<void> {
  const cfg = await getConfig();
  const staticCfg = await getStaticConfig();

  // If showAgentUI is disabled, completely hide the Agent UI from popup and stay on standard Dashboard view
  if (
    cfg.ui?.showAgentUI === false ||
    staticCfg.features?.showAgentUI === false ||
    (staticCfg as any).showAgentUI === false ||
    cfg.ui?.showAuditUI === false ||
    staticCfg.features?.showAuditUI === false ||
    (staticCfg as any).showAuditUI === false
  ) {
    if (viewSwitcher) viewSwitcher.style.display = 'none';
    showStandard();
    return;
  }

  const data = (await chrome.storage.local.get('__pib_dynamic_ui')) as {
    __pib_dynamic_ui?: UISchema;
  };
  let spec = data.__pib_dynamic_ui;
  let comps = getComponents(spec);
  if (comps.length === 0) {
    const promptSpec = await loadPromptUIBlock();
    if (promptSpec && getComponents(promptSpec).length > 0) {
      spec = promptSpec;
      comps = getComponents(spec);
    }
  }

  if (spec && comps.length > 0) {
    if (cfg.ui?.showViewSwitcher === false) {
      viewSwitcher.style.display = 'none';
    } else {
      viewSwitcher.style.display = 'flex';
    }
    const activeData = (await chrome.storage.local.get('__pib_active_view')) as {
      __pib_active_view?: string;
    };
    const activeView = activeData.__pib_active_view || 'dynamic';
    if (activeView === 'dynamic') {
      showDynamic();
    } else {
      showStandard();
    }
  } else {
    showStandard();
    viewSwitcher.style.display = 'none';
  }
}

function showDynamic(): void {
  dynamicContainer.style.display = 'block';
  standardContainer.style.display = 'none';
  dynamicTab.classList.add('active');
  standardTab.classList.remove('active');
  dynamicTab.setAttribute('aria-selected', 'true');
  standardTab.setAttribute('aria-selected', 'false');
  void chrome.storage.local.set({ __pib_active_view: 'dynamic' });
  void renderer.loadAndRender();
}

function showStandard(): void {
  dynamicContainer.style.display = 'none';
  standardContainer.style.display = 'block';
  standardTab.classList.add('active');
  dynamicTab.classList.remove('active');
  standardTab.setAttribute('aria-selected', 'true');
  dynamicTab.setAttribute('aria-selected', 'false');
  void chrome.storage.local.set({ __pib_active_view: 'standard' });
}

standardTab.addEventListener('click', (e) => {
  e.preventDefault();
  showStandard();
});

dynamicTab.addEventListener('click', (e) => {
  e.preventDefault();
  showDynamic();
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'ui-state-updated') {
    if (msg.ui && $('dynamicPopup')?.style.display !== 'none' && renderer) {
      renderer.render(msg.ui);
    } else {
      void checkDynamicUI();
    }
  } else if (msg?.type === 'permission-request-updated') {
    void checkPermissionRequest();
  } else if (msg?.type === 'agent-log' && msg.event) {
    if (msg.status?.active) {
      showStatus(msg.status.statusText, 'info');
      setRunButtonState(true, msg.status.statusText || 'Running agent…');
    } else if (msg.event.channel === 'run-complete') {
      showStatus(msg.event.title, 'ok');
      setRunButtonState(false);
    } else if (msg.event.channel === 'error') {
      showStatus(msg.event.title, 'error');
      setRunButtonState(false);
    } else if (msg.status && msg.status.active === false) {
      setRunButtonState(false);
    }
  }
});

// Check if a run is currently active when opening popup
void (async () => {
  try {
    const status = await chrome.runtime.sendMessage({ type: 'get-run-status' });
    if (status?.active) {
      setRunButtonState(true, status.status?.statusText || status.statusText || 'Running agent…');
    }
  } catch {
    // ignore
  }
})();

void loadSummary();
void checkPermissionRequest();
void loadArtifacts();
void checkDynamicUI();
