import { UIRenderer, mergeConfigThemeIntoSpec, type UIThemeConfig } from './ui-renderer';
import {
  getConfig,
  getStaticConfig,
  getAgentSettingsStorageKey,
  LEGACY_AGENT_SETTINGS_KEY,
  activeKey,
  PROVIDER_LABELS,
  type Config,
} from './config';
import type { AuditEntry, AuditIndexEntry } from './audit';
import type { ArtifactIndexEntry } from './artifacts';
import {
  renderAgentSettingsCard,
  bindUndoToastBanner,
  renderPermissionRequestBanner,
} from './ui-shared';

const INDEX_KEY = '__pib_artifact_index';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

document.addEventListener('DOMContentLoaded', async () => {
  const container = $('app-root');
  if (!container) return;

  const renderer = new UIRenderer(container, 'sidepanel');

  // Load manifest & config metadata
  const manifest = chrome.runtime.getManifest();
  if ($('extName')) $('extName').textContent = manifest.name;
  if ($('version')) $('version').textContent = `v${manifest.version}`;

  const staticCfg = await getStaticConfig();
  const cfg = await getConfig();
  let hasConfiguredKey = Boolean(activeKey(cfg)?.trim());
  const runBtn = $('runNowBtn') as HTMLButtonElement | null;

  // Features and UI config gating
  if (staticCfg.features?.allowManualRun === false || cfg.ui?.allowManualRun === false) {
    if (runBtn) runBtn.style.display = 'none';
  }
  if (staticCfg.features?.allowArtifacts === false || cfg.ui?.allowArtifacts === false || cfg.ui?.showRecentArtifacts === false) {
    const artBtn = $('openArtifactsBtn');
    if (artBtn) artBtn.style.display = 'none';
    if ($('spRecentArtifactsHeading')) $('spRecentArtifactsHeading').style.display = 'none';
    if ($('spRecentArtifacts')) $('spRecentArtifacts').style.display = 'none';
  }
  if (cfg.ui?.showRecentRuns === false) {
    if ($('spRecentRunsHeading')) $('spRecentRunsHeading').style.display = 'none';
    if ($('spRecentRuns')) $('spRecentRuns').style.display = 'none';
  }
  const openStudioBtnEl = $('openStudioBtn');
  if (openStudioBtnEl) {
    openStudioBtnEl.style.display = cfg.ui?.showStudio === true ? '' : 'none';
  }
  if (cfg.ui?.showSidePanelStatusBar === false) {
    const sb = document.querySelector('.sp-status-bar') as HTMLElement | null;
    if (sb) sb.style.display = 'none';
  }
  if (cfg.ui?.showSidePanelHeader === false) {
    const hdr = document.querySelector('.sp-header') as HTMLElement | null;
    if (hdr) hdr.style.display = 'none';
  }
  if (cfg.ui?.showVersionBadge === false && $('version')) {
    $('version').style.display = 'none';
  }
  if (cfg.ui?.showActivityDrawer === false) {
    const drawer = document.querySelector('.sp-drawer') as HTMLElement | null;
    if (drawer) drawer.style.display = 'none';
  }
  if (cfg.ui?.allowSettingsAccess === false && $('openOptionsBtn')) {
    $('openOptionsBtn').style.display = 'none';
  }

  async function updateStatusBar(currentCfg?: Config): Promise<void> {
    const current = currentCfg ?? (await getConfig());
    const providerLabel = PROVIDER_LABELS[current.provider] || current.provider;
    $('spProviderModel').textContent = `${providerLabel} · ${current.model}`;

    hasConfiguredKey = Boolean(activeKey(current)?.trim());
    const keyBadge = $('spKeyStatus');
    const keyText = $('spKeyText');
    if (hasConfiguredKey) {
      keyBadge.className = 'status-pill status-ready';
      keyText.textContent = 'Key Ready';
    } else {
      keyBadge.className = 'status-pill status-missing';
      keyText.textContent = 'Setup Key →';
    }
    if (runBtn) {
      runBtn.disabled = !hasConfiguredKey;
    }
  }

  void updateStatusBar(cfg);

  const keyStatusBtn = $('spKeyStatus');
  if (keyStatusBtn) {
    keyStatusBtn.addEventListener('click', () => {
      chrome.runtime.openOptionsPage();
    });
  }

  // Undo Toast Banner
  await checkUndoToast();

  // Runtime Permission Request Banner
  await checkPermissionRequest();

  // Agent Settings Card
  await loadAgentSettings();

  // Keep Undo Toast, Permission Request, status bar, and agent settings synced with storage changes
  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    const agentSettingsKey = getAgentSettingsStorageKey(cfg.agentSettings);
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      if (changes.activeUndoToast || changes.lastSortSnapshot) {
        void checkUndoToast();
      }
      if (changes.activePermissionRequest) {
        void checkPermissionRequest();
      }
      if (changes.provider || changes.model || changes.keys || changes.studioLiveOverride) {
        void updateStatusBar();
      }
      if (changes[agentSettingsKey] || changes[LEGACY_AGENT_SETTINGS_KEY]) {
        void loadAgentSettings();
      }
    });
  }

  // 1. Initial render of saved or welcoming state
  void renderer.loadAndRender();

  // 2. Listen for push updates from background SW when the agent outputs a new UI or logs
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'ui-state-updated' && msg.ui) {
      const merged = mergeConfigThemeIntoSpec(
        msg.ui,
        staticCfg?.themeConfig as UIThemeConfig | undefined,
      );
      renderer.render(merged);
    } else if (msg?.type === 'permission-request-updated') {
      void checkPermissionRequest();
    } else if (msg?.type === 'agent-log' && msg.event) {
      if (msg.status?.active) {
        showStatus(msg.status.statusText, 'info');
      } else if (msg.event.channel === 'run-complete') {
        showStatus(msg.event.title, 'ok');
      } else if (msg.event.channel === 'error') {
        showStatus(msg.event.title, 'error');
      }
    }
  });

  // 3. Only auto-trigger a model run on sidepanel open when explicitly opted in (#20)
  if (
    cfg.ui?.autoRunOnSidePanelOpen === true &&
    cfg.ui?.allowManualRun !== false &&
    Boolean(activeKey(cfg)?.trim())
  ) {
    void chrome.runtime.sendMessage({ type: 'ui-opened', view: 'sidepanel' });
  }

  // 4. Wire header actions
  const statusEl = $('spRunStatus');
  let runTimer: ReturnType<typeof setTimeout> | null = null;

  function showStatus(text: string, kind: 'ok' | 'error' | 'info' = 'info'): void {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.className = `sp-run-status show ${kind === 'error' ? 'error' : kind === 'ok' ? 'ok' : ''}`;
    if (runTimer) clearTimeout(runTimer);
    if (kind !== 'info') {
      runTimer = setTimeout(() => {
        statusEl.className = 'sp-run-status';
      }, 3500);
    }
  }

  if (runBtn) {
    runBtn.addEventListener('click', async () => {
      runBtn.disabled = true;
      showStatus('Executing agent loop…', 'info');
      try {
        const result = (await chrome.runtime.sendMessage({
          type: 'run-now',
        })) as AuditEntry;

        if (result.status === 'ok') {
          showStatus(
            `Agent completed · ${result.toolCalls.length} tool call${result.toolCalls.length === 1 ? '' : 's'}`,
            'ok'
          );
        } else {
          showStatus(result.summary || 'Run failed', 'error');
        }
        await renderer.loadAndRender();
        await refreshDrawer();
        await checkUndoToast();
      } catch (err) {
        showStatus((err as Error).message || 'Execution error', 'error');
      } finally {
        runBtn.disabled = !hasConfiguredKey;
      }
    });
  }

  const studioBtn = $('openStudioBtn');
  if (studioBtn) {
    studioBtn.addEventListener('click', () => {
      chrome.tabs.create({ url: chrome.runtime.getURL('dist/studio.html') });
    });
  }

  const artBtn = $('openArtifactsBtn');
  if (artBtn) {
    artBtn.addEventListener('click', () => {
      chrome.tabs.create({ url: chrome.runtime.getURL('dist/artifacts.html') });
    });
  }

  const optBtn = $('openOptionsBtn');
  if (optBtn) {
    optBtn.addEventListener('click', () => {
      chrome.runtime.openOptionsPage();
    });
  }

  // Undo Toast Controller
  async function checkUndoToast(): Promise<void> {
    await bindUndoToastBanner({
      bannerEl: $('undoToastBanner'),
      msgEl: $('undoToastMsg'),
      undoBtnEl: document.getElementById('undoToastBtn') as HTMLButtonElement | null,
      dismissBtnEl: document.getElementById('dismissToastBtn') as HTMLButtonElement | null,
      onStatus: (text, kind) => showStatus(text, kind),
      onUndone: () => renderer.loadAndRender(),
    });
  }

  // Runtime Permission Request Banner Controller
  function ensurePermissionRequestHost(): HTMLElement {
    let host = document.getElementById('permissionRequestHost');
    if (host) return host;
    host = document.createElement('div');
    host.id = 'permissionRequestHost';
    host.style.display = 'none';
    host.style.marginBottom = '10px';

    const mainEl = document.querySelector('main');
    if (mainEl) {
      mainEl.prepend(host);
    } else if (container.parentElement) {
      container.parentElement.insertBefore(host, container);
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
        void renderer.loadAndRender();
      },
    });
  }

  // Agent Settings Controller
  async function loadAgentSettings(): Promise<void> {
    const config = await getConfig();
    await renderAgentSettingsCard({
      cardEl: $('agentSettingsCard'),
      fieldsEl: $('agentSettingsFields'),
      titleEl: $('agentSettingsTitle'),
      agentSettings: config.agentSettings,
      compact: true,
    });
  }

  // 5. Activity Drawer
  const toggleDrawerBtn = $('toggleActivityBtn');
  const drawerContent = $('activityDrawerContent');
  const chevron = $('activityChevron');

  if (toggleDrawerBtn && drawerContent) {
    toggleDrawerBtn.addEventListener('click', () => {
      const isOpen = drawerContent.classList.toggle('open');
      toggleDrawerBtn.setAttribute('aria-expanded', String(isOpen));
      if (chevron) chevron.textContent = isOpen ? '▴' : '▾';
      if (isOpen) {
        void refreshDrawer();
      }
    });
  }

  async function refreshDrawer(): Promise<void> {
    try {
      if (cfg.ui?.showRecentRuns !== false && cfg.ui?.showAuditLog !== false) {
        const runs = await chrome.runtime.sendMessage({
          type: 'get-audit-index',
        });

        const runsContainer = $('spRecentRuns');
        if (runsContainer) {
          runsContainer.innerHTML = '';
          const recentRuns = Array.isArray(runs) ? (runs as AuditIndexEntry[]).slice(0, 5) : [];
          if (recentRuns.length === 0) {
            runsContainer.innerHTML = '<div style="opacity: 0.6; font-size: 11px;">No runs recorded yet.</div>';
          } else {
            for (const r of recentRuns) {
              const row = document.createElement('button');
              row.type = 'button';
              row.className = 'drawer-item';
              const time = new Date(r.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
              const statusColor = r.status === 'ok' ? 'var(--color-success)' : r.status === 'error' ? 'var(--color-danger)' : 'var(--color-text-muted)';

              const titleDiv = document.createElement('div');
              titleDiv.className = 'drawer-item-title';
              titleDiv.title = r.summary || '';

              const dot = document.createElement('span');
              dot.style.display = 'inline-block';
              dot.style.width = '6px';
              dot.style.height = '6px';
              dot.style.borderRadius = '50%';
              dot.style.background = statusColor;
              dot.style.marginRight = '6px';
              titleDiv.appendChild(dot);
              titleDiv.appendChild(document.createTextNode(r.summary || r.trigger || ''));

              const metaDiv = document.createElement('div');
              metaDiv.className = 'drawer-item-meta';
              metaDiv.textContent = time;

              row.appendChild(titleDiv);
              row.appendChild(metaDiv);
              row.addEventListener('click', () => {
                chrome.runtime.openOptionsPage();
              });
              runsContainer.appendChild(row);
            }
          }
        }
      }

      // Recent artifacts
      if (staticCfg.features?.allowArtifacts !== false && cfg.ui?.allowArtifacts !== false && cfg.ui?.showRecentArtifacts !== false) {
        const stored = await chrome.storage.local.get(INDEX_KEY);
        const artifacts = ((stored[INDEX_KEY] as ArtifactIndexEntry[]) || []).slice(0, 5);
        const artContainer = $('spRecentArtifacts');
        if (artContainer) {
          artContainer.innerHTML = '';
          if (artifacts.length === 0) {
            artContainer.innerHTML = '<div style="opacity: 0.6; font-size: 11px;">No artifacts produced yet.</div>';
          } else {
            for (const a of artifacts) {
              const row = document.createElement('button');
              row.type = 'button';
              row.className = 'drawer-item';
              const time = new Date(a.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

              const titleDiv = document.createElement('div');
              titleDiv.className = 'drawer-item-title';
              titleDiv.title = a.title;

              const badge = document.createElement('span');
              badge.style.fontSize = '9.5px';
              badge.style.fontWeight = '700';
              badge.style.textTransform = 'uppercase';
              badge.style.color = 'var(--color-accent)';
              badge.style.marginRight = '6px';
              badge.textContent = a.kind.replace('image-', '');
              titleDiv.appendChild(badge);
              titleDiv.appendChild(document.createTextNode(a.title));

              const metaDiv = document.createElement('div');
              metaDiv.className = 'drawer-item-meta';
              metaDiv.textContent = time;

              row.appendChild(titleDiv);
              row.appendChild(metaDiv);
              row.addEventListener('click', () => {
                chrome.tabs.create({ url: chrome.runtime.getURL(`dist/artifacts.html?id=${encodeURIComponent(a.artifactId)}`) });
              });
              artContainer.appendChild(row);
            }
          }
        }
      }
    } catch {
      // Ignore background communication failures
    }
  }
});
