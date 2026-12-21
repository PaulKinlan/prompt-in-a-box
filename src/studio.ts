/**
 * Prompt in a Box Studio & Compiler Frontend
 *
 * Full-featured in-extension IDE for creating, editing, live testing,
 * and packaging standalone Chrome Extensions.
 */

import {
  getConfig,
  PROVIDER_DEFAULTS,
  PROVIDER_LABELS,
  PROVIDER_MODELS,
  type Config,
  type Provider,
} from './config';
import { CAPABILITIES, CAPABILITY_GROUPS, isOptionalPermissionAllowed, inferPermissionsFromPrompt, type PermissionInferenceResult } from './capabilities';
import { UIRenderer, extractUIBlockFromPrompt, sanitizeJsonStringLiterals, normalizeThemeName } from './ui-renderer';
import {
  compileExtensionProject,
  downloadBlob,
  exportUnpackedToDirectory,
  renderIconPngBlob,
  type ExtensionProjectData,
  type IconBrief,
} from './compiler';
import { escapeHtml } from './ui-shared';
import {
  generateExtensionFromInspiration,
  refinePromptWithAI,
  generateIconWithAI,
  generateThemeStyleWithAI,
  generateUiSkeletonWithAI,
  resolveImageModelId,
  DEFAULT_ICON_MODEL,
  chatRefineProjectWithAI,
  type InspirationAttachment,
  type ChatTurn,
} from './studio-ai';
import { type AgentLogEvent, type AgentLogChannel } from './logger';
import { VoiceDictationManager } from './voice-input';

// ─── Default Starter Templates ─────────────────────────────────────────

const SORTING_HAT_PROMPT = `# Sorting Hat — Intelligent Tab Organizer

Welcome to Sorting Hat! Organize your browser tabs around what you are actually seeing and doing — combining task context, browsing behavior, idle-aware timing, learned user edits, predictable loose-tab placement, and multi-window consolidation.

\`\`\`ui
{
  "title": "Sorting Hat Dashboard",
  "theme": "compact",
  "components": [
    { "type": "header", "text": "Tab Organizer" },
    { "type": "text", "text": "Groups tabs around active tasks, learns from manual edits, keeps loose tabs in one predictable spot, and consolidates related tabs across windows." },
    {
      "type": "metrics",
      "metrics": [
        { "label": "Open Tabs", "value": "18", "subvalue": "across 2 windows" },
        { "label": "Groups", "value": "3", "subvalue": "task-focused" }
      ]
    },
    { "type": "alert", "intent": "info", "text": "Tip: Pin a tab, pull it out of a group, or click 'Keep Active Tab Loose' to exclude key tabs from sorting." },
    {
      "type": "button",
      "id": "btn_sort_tabs",
      "text": "Sort & Group Tabs Now",
      "intent": "info",
      "action": "trigger-run",
      "payload": { "command": "sort_tabs" }
    },
    {
      "type": "button",
      "id": "btn_exclude_active_tab",
      "text": "Keep Active Tab Loose",
      "intent": "secondary",
      "action": "trigger-run",
      "payload": { "command": "exclude_active_tab" }
    },
    { "type": "divider" },
    {
      "type": "action-history",
      "id": "recent_actions",
      "text": "Recent Actions & Undo",
      "limit": 15,
      "showUndoAll": true,
      "undoAllLabel": "Undo Last Action",
      "emptyText": "No actions taken yet."
    }
  ]
}
\`\`\`

## Research-Backed Sorting Rules

1. **Timing & Spatial Memory (Wait for Idle & Clear Exclusions)**:
   - On scheduled (\`alarm\`) runs when \`waitForIdle\` is \`true\` (default), call \`idle_query({ detectionIntervalInSeconds: 60 })\` first. If \`state === "active"\`, stop immediately so active work is never interrupted. Manual button clicks always run immediately.
   - If \`command === "exclude_active_tab"\`, add the focused active tab to \`sorting_hat_memory.excludedTabIds\` via \`storage_set\`, ungroup it with \`tab_ungroup\` if grouped, show \`action_toast\`, and stop.
   - Never group, move, or close \`pinned\`, \`audible\`, or excluded tabs, and avoid disturbing the \`active\` tab during background runs.

2. **Learn From Manual Edits**:
   - Read \`"sorting_hat_memory"\` via \`storage_get\` (and inspect any passively delivered events if you get queued tabGroups.onUpdated, tabGroups.onRemoved events).
   - Compare the live tab snapshot against \`sorting_hat_memory.lastGroupedTabs\`: any tab you previously grouped that is now ungrouped (\`groupId === -1\`) was deliberately pulled out by the user — add it to \`excludedTabIds\` and never re-group it. Learn from renamed groups and manual reassignments, then persist updated memory with \`storage_set\`.

3. **Group Around User Tasks & Browsing Behavior (Leave Temporary Tabs Loose)**:
   - Use the pre-injected tab snapshot (\`title\`, \`url\`, \`domain\`, \`openerTabId\`, \`index\`, \`lastAccessed\`), plus \`history_search\` or selective \`tab_read\` (only when \`tab.canScript\` is \`true\` and the title/URL is ambiguous) to cluster multi-tab workflows — even across different domains.
   - Never use generic labels like \`"Documents"\`, \`"Pages"\`, \`"Tabs"\`, \`"Work"\`, or \`"Misc"\`. Pick specific 2–4 word task titles and harmonious non-clashing group colors, fitting into existing groups first without expanding collapsed groups.
   - Leave temporary/transient tabs ungrouped (new tab pages, login/OAuth/2FA flows, quick one-off searches/lookups, isolated singletons).

4. **Multi-Window Grouping & Cross-Window Duplicate Cleanup**:
   - Ignore incognito windows. When \`multiWindowMode === "consolidate_related"\`, pull related tabs scattered across normal Chrome windows into the window holding the matching group or majority of the task using \`tab_group\` with \`allowCrossWindow: true\`.
   - When \`dedupeAcrossWindows\` is \`true\`, close older inactive exact duplicate URLs across windows via \`tab_close\` (keeping \`active\`, \`pinned\`, \`audible\`, grouped, or most recently accessed copies).

5. **Predictable Loose-Tab Placement**:
   - Never leave loose ungrouped tabs wedged between groups. After grouping, use \`tab_move\` to place remaining ungrouped non-pinned tabs together on one predictable side (\`index: -1\` on the right when \`looseTabPlacement === "end"\`, or after pinned tabs when \`"start"\`).

6. **Fast Execution & Instant Undo**:
   - Batch all groups in a single \`tab_group\` call with \`groups\` and \`toastMessage\` (or use \`code_mode\` with \`Promise.all\` if reading multiple pages) so Action History and the Undo Toast record everything cleanly in minimal turns.
`;

const BOOKMARK_GARDENER_PROMPT = `# Bookmark Gardener — Clean & Organize Links

Declutter your bookmarks, detect duplicate URLs, and archive dead links safely.

\`\`\`ui
{
  "title": "Bookmark Gardener",
  "theme": "warm-paper",
  "components": [
    { "type": "header", "text": "Bookmark Hygiene" },
    { "type": "text", "text": "Inspect your bookmarks library to eliminate duplicates and organize folders." },
    {
      "type": "metrics",
      "metrics": [
        { "label": "Total Bookmarks", "value": "142", "subvalue": "in 6 folders" },
        { "label": "Duplicates Found", "value": "0", "subvalue": "all clean" }
      ]
    },
    { "type": "alert", "intent": "success", "text": "Bookmark library is healthy and clean." },
    {
      "type": "button",
      "id": "btn_scan_bookmarks",
      "text": "Scan & Tidy Bookmarks",
      "intent": "success",
      "action": "trigger-run",
      "payload": { "command": "scan_bookmarks" }
    },
    { "type": "divider" },
    {
      "type": "action-history",
      "id": "recent_actions",
      "text": "Action Journal",
      "limit": 10,
      "showUndoAll": true,
      "undoAllLabel": "Undo Changes"
    }
  ]
}
\`\`\`

## Guidelines
- Call \`bookmark_list\` and \`bookmark_search\` to examine bookmarks.
- Always ask or confirm before deleting bookmarks, or provide instant undo via \`action_toast\`.
`;

const STARTER_PROJECTS: ExtensionProjectData[] = [
  {
    id: 'sorting-hat',
    name: 'Sorting Hat Tab Organizer',
    slug: 'sorting-hat',
    version: '1.0.0',
    description: 'Task-aware tab organizer that waits for idle, learns from manual edits, keeps loose tabs in one spot, and consolidates related tabs across windows with instant undo.',
    prompt: SORTING_HAT_PROMPT,
    alarmMinutes: 15,
    permissions: ['storage', 'alarms', 'tabs', 'tabGroups', 'scripting', 'idle', 'history'],
    optional_permissions: [],
    host_permissions: ['<all_urls>'],
    agentSettings: [
      { id: 'waitForIdle', label: 'Wait for browser idle', hint: 'Only run scheduled sorts when idle so active work is never interrupted', type: 'boolean', default: true },
      { id: 'learnFromEdits', label: 'Learn from manual edits', hint: 'Remember ungrouped tabs and renamed groups so future sorts respect your preferences', type: 'boolean', default: true },
      {
        id: 'looseTabPlacement',
        label: 'Loose-tab placement',
        hint: 'Keep ungrouped tabs together on one predictable side',
        type: 'select',
        default: 'end',
        options: [
          { label: 'Right side (after groups)', value: 'end' },
          { label: 'Left side (after pinned tabs)', value: 'start' },
          { label: 'Leave where they are', value: 'keep' },
        ],
      },
      {
        id: 'multiWindowMode',
        label: 'Multi-window sorting',
        hint: 'Pull related tabs together across normal windows or sort per window',
        type: 'select',
        default: 'consolidate_related',
        options: [
          { label: 'Consolidate across windows', value: 'consolidate_related' },
          { label: 'Keep each window separate', value: 'same_window_only' },
        ],
      },
      { id: 'dedupeAcrossWindows', label: 'Clean up cross-window duplicates', hint: 'Safely close older inactive duplicate URLs with instant undo', type: 'boolean', default: true },
    ],
    iconBrief: { symbol: 'wand', colors: ['#8b5cf6', '#d946ef'], styleDescription: 'Magic wand with purple gradient' },
    includeStudio: false,
  },
  {
    id: 'bookmark-gardener',
    name: 'Bookmark Gardener',
    slug: 'bookmark-gardener',
    version: '1.0.0',
    description: 'Declutters browser bookmarks, finds duplicate URLs, and organizes links cleanly.',
    prompt: BOOKMARK_GARDENER_PROMPT,
    alarmMinutes: 60,
    permissions: ['storage', 'alarms', 'bookmarks'],
    optional_permissions: [],
    host_permissions: ['<all_urls>'],
    iconBrief: { symbol: 'bookmark', colors: ['#10b981', '#06b6d4'], styleDescription: 'Emerald green bookmark' },
    includeStudio: false,
  },
];

/**
 * Ensures selected capabilities live in `project.permissions` (enabled on install)
 * and migrates legacy Studio projects where checked capabilities were placed into
 * `optional_permissions` while `permissions` only held `['storage', 'alarms']`.
 */
function normalizeProjectPermissions(p: ExtensionProjectData): ExtensionProjectData {
  const coreOnly = new Set(['storage', 'alarms', 'offscreen', 'sidePanel']);
  const req = new Set<string>(['storage', 'alarms', ...(p.permissions || [])]);
  const opt = p.optional_permissions || [];

  const hasNonCoreReq = Array.from(req).some((x) => !coreOnly.has(x));
  const looksLikeFullTemplateOptDump =
    opt.includes('fontSettings') || opt.includes('nativeMessaging') || opt.length >= 15;

  if (!hasNonCoreReq && opt.length > 0 && !looksLikeFullTemplateOptDump) {
    for (const perm of opt) {
      req.add(perm);
    }
  }

  p.permissions = Array.from(req);
  p.optional_permissions = opt.filter((x) => !req.has(x) && isOptionalPermissionAllowed(x));
  return p;
}

// Build starter templates list from core starter projects and optional lazy-loaded catalog
function buildStarterTemplates(catalog: any[]): ExtensionProjectData[] {
  const seen = new Set<string>();
  const list: ExtensionProjectData[] = [];
  const baseList: ExtensionProjectData[] = [
    ...STARTER_PROJECTS.map((p) => ({ ...p })),
    ...catalog.map((ex) => ({
      id: ex.id || `example-${ex.slug}`,
      name: ex.name,
      slug: ex.slug,
      version: '1.0.0',
      description: ex.description,
      prompt: ex.prompt,
      alarmMinutes: ex.alarmMinutes ?? 30,
      permissions: ex.permissions || ['storage', 'alarms'],
      optional_permissions: ex.optional_permissions || [],
      host_permissions: ex.host_permissions || ['<all_urls>'],
      commands: ex.commands,
      omnibox: ex.omnibox,
      agentSettings: ex.agentSettings,
      uiConfig: ex.uiConfig,
      iconBrief: { symbol: 'spark', colors: ['#6366f1', '#a855f7'] },
      includeStudio: false,
    })),
  ];

  for (const item of baseList) {
    if (!seen.has(item.slug)) {
      seen.add(item.slug);
      list.push(normalizeProjectPermissions(item));
    }
  }
  return list;
}

let ALL_STARTER_TEMPLATES: ExtensionProjectData[] = buildStarterTemplates([]);

async function loadExamplesCatalog(): Promise<boolean> {
  try {
    const url = chrome.runtime.getURL('dist/examples-catalog.json');
    const res = await fetch(url);
    if (!res.ok) return false;
    const data = await res.json();
    if (Array.isArray(data) && data.length > 0) {
      ALL_STARTER_TEMPLATES = buildStarterTemplates(data);
      return true;
    }
  } catch {
    // Gracefully fall back to STARTER_PROJECTS when catalog is unavailable
  }
  return false;
}

let slugManuallyEdited = false;
let uiTitleManuallyEdited = false;
let loadedProjectId: string | null = null;
let nameUndoTimer: ReturnType<typeof setTimeout> | null = null;
let titleUndoTimer: ReturnType<typeof setTimeout> | null = null;
let editorUndoTimer: ReturnType<typeof setTimeout> | null = null;
let previewDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let saveDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let savedIndicatorTimer: ReturnType<typeof setTimeout> | null = null;
let iconRenderSeq = 0;
let toastTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleSaveProject(delayMs = 450): void {
  if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
  saveDebounceTimer = setTimeout(() => {
    saveDebounceTimer = null;
    void saveProject();
  }, delayMs);
}

async function flushPendingSave(): Promise<void> {
  if (saveDebounceTimer) {
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = null;
    await saveProject();
  }
}

function inferProviderFromModel(modelId: string, fallback: Provider): Provider {
  const id = (modelId || '').trim().toLowerCase();
  if (id.startsWith('claude-')) return 'anthropic';
  if (id.startsWith('gpt-') || id.startsWith('o1') || id.startsWith('o3') || id.startsWith('o4')) {
    return 'openai';
  }
  if (id.startsWith('gemini-')) return 'google';
  return fallback;
}

function populateAiModelSelect(cfg: Config | null): void {
  const sel = $select('aiModelSelect');
  if (!sel) return;
  const previousVal = sel.value;
  sel.innerHTML = '';

  const providers: Provider[] = ['google', 'anthropic', 'openai'];
  const allModels: string[] = [];

  for (const prov of providers) {
    const group = document.createElement('optgroup');
    group.label = PROVIDER_LABELS[prov];
    const models = PROVIDER_MODELS[prov] || [];
    for (const modelId of models) {
      const opt = document.createElement('option');
      opt.value = modelId;
      opt.textContent = modelId;
      group.appendChild(opt);
      allModels.push(modelId);
    }
    sel.appendChild(group);
  }

  const preferred =
    (cfg?.model && allModels.includes(cfg.model) ? cfg.model : null) ||
    (cfg?.provider ? PROVIDER_DEFAULTS[cfg.provider]?.model : null) ||
    (previousVal && allModels.includes(previousVal) ? previousVal : null) ||
    PROVIDER_DEFAULTS.google.model;

  if (preferred && allModels.includes(preferred)) {
    sel.value = preferred;
  }
}

function resolveAiCallCredentials(
  cfg: Config,
  modelId: string
): { provider: Provider; apiKey: string } | null {
  const provider = inferProviderFromModel(modelId, cfg.provider);
  const apiKey = cfg.keys[provider];
  if (!apiKey) {
    showToast(
      `Model "${modelId}" requires a ${PROVIDER_LABELS[provider]} API key. Configure it in Settings or choose a model for a configured provider.`,
      'error'
    );
    return null;
  }
  return { provider, apiKey };
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'untitled-extension';
}

// ─── Studio State ──────────────────────────────────────────────────────

interface EditorUndoSnapshot {
  promptText: string;
  permissions: string[];
  hostPermissions: string[];
  optionalPermissions: string[];
  tab: string;
}

interface ChatMessageWithUndo {
  role: 'user' | 'assistant';
  content: string;
  appliedChange?: {
    summary: string;
    undoSnapshot: EditorUndoSnapshot;
  };
}

let projects: ExtensionProjectData[] = [];
let currentProject: ExtensionProjectData = STARTER_PROJECTS[0];
let activeEditorTab: 'prompt' | 'manifest' | 'config' | 'tools' = 'prompt';
let activeStudioOverride = false;
let attachments: InspirationAttachment[] = [];
let previewRenderer: UIRenderer | null = null;
let currentConfig: Config | null = null;

// Editor Undo / Redo Stacks
const editorUndoStack: EditorUndoSnapshot[] = [];
const editorRedoStack: EditorUndoSnapshot[] = [];

// Structured Live Test Runner Telemetry Log Buffer
const runnerLogEntries: AgentLogEvent[] = [];

// Interactive AI Refine Chat History
const chatHistory: ChatTurn[] = [];
const chatUiMessages: ChatMessageWithUndo[] = [];

// Web Speech Voice Dictation Controller
const voiceManager = new VoiceDictationManager();

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const $input = (id: string): HTMLInputElement => document.getElementById(id) as HTMLInputElement;
const $textarea = (id: string): HTMLTextAreaElement => document.getElementById(id) as HTMLTextAreaElement;
const $select = (id: string): HTMLSelectElement => document.getElementById(id) as HTMLSelectElement;
const $btn = (id: string): HTMLButtonElement => document.getElementById(id) as HTMLButtonElement;

// ─── Initialization ────────────────────────────────────────────────────

async function initStudio(): Promise<void> {
  currentConfig = await getConfig();
  populateAiModelSelect(currentConfig);

  // Load projects from storage or seed defaults
  const stored = await chrome.storage.local.get(['studioProjects', 'activeStudioProjectId', 'studioLiveOverride']);
  if (Array.isArray(stored.studioProjects) && stored.studioProjects.length > 0) {
    projects = stored.studioProjects.map((p: ExtensionProjectData) => normalizeProjectPermissions(p));
    await chrome.storage.local.set({ studioProjects: projects });
  } else {
    projects = [...STARTER_PROJECTS];
    await chrome.storage.local.set({ studioProjects: projects });
  }

  const activeId = stored.activeStudioProjectId || projects[0]?.id;
  currentProject = projects.find((p) => p.id === activeId) || projects[0];

  const liveOverride = stored.studioLiveOverride as { enabled?: boolean; projectId?: string } | undefined;
  activeStudioOverride = Boolean(liveOverride?.enabled && liveOverride.projectId === currentProject.id);

  setupPermissionsList();
  renderProjectDropdown();
  loadProjectIntoUI(currentProject);
  updateActiveOverrideButton();
  setupEventListeners();
  setupDragAndDrop();
  setupStudioChromeAndDrawers();
  renderToolsReference();
  updateLiveUiPreview();
  renderIcons();
  renderHostPermissionsUI();
  updateUndoRedoButtons();
  renderRunnerLogs();
  renderChatMessages();

  // Hydrate full examples catalog asynchronously without overwriting any selected/loaded project
  void loadExamplesCatalog().then((loaded) => {
    if (loaded) renderProjectDropdown();
  });
}

// ─── Permissions List Rendering ────────────────────────────────────────

function createTierPillElement(tier: unknown): HTMLElement | null {
  if (tier !== 'elevated' && tier !== 'privileged') return null;
  const pill = document.createElement('span');
  pill.className = `tier-pill tier-pill-${tier}`;
  pill.textContent = tier === 'privileged' ? 'Privileged' : 'Elevated';
  pill.title =
    tier === 'privileged'
      ? 'Privileged permission: grants deep browser, network, or debugging access — review carefully'
      : 'Elevated permission: accesses or modifies page content, cookies, downloads, or browsing state';
  return pill;
}

function setupPermissionsList(): void {
  const container = $('permissionsCheckboxList');
  container.innerHTML = '';

  for (const cap of CAPABILITIES) {
    const row = document.createElement('label');
    row.style.cssText = 'display: flex; align-items: flex-start; gap: 8px; font-size: 11.5px; font-weight: normal; cursor: pointer; padding: 4px; border-radius: 4px;';
    row.title = cap.hint + ' ' + cap.gates;

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = cap.id;
    cb.id = `perm_${cap.id}`;
    cb.style.marginTop = '2px';

    const reqSet = new Set(currentProject.permissions || []);
    cb.checked = cap.permissions.every((p) => reqSet.has(p)) || reqSet.has(cap.id);

    cb.addEventListener('change', () => {
      savePermissionsFromCheckboxes();
    });

    const info = document.createElement('div');
    info.style.flex = '1';

    const labelStrong = document.createElement('strong');
    labelStrong.textContent = cap.label;
    info.appendChild(labelStrong);

    const tierPill = createTierPillElement((cap as any).tier);
    if (tierPill) {
      info.appendChild(tierPill);
    }

    const permsSpan = document.createElement('span');
    permsSpan.style.cssText = 'font-size: 10px; color: var(--color-text-muted); margin-left: 4px;';
    permsSpan.textContent = `(${cap.permissions.join(', ')})`;
    info.appendChild(permsSpan);

    row.appendChild(cb);
    row.appendChild(info);
    container.appendChild(row);
  }
}

function savePermissionsFromCheckboxes(): void {
  const container = $('permissionsCheckboxList');
  const checked = new Set(
    Array.from(container.querySelectorAll<HTMLInputElement>('input:checked')).map((i) => i.value),
  );

  // Checked permissions go into `permissions` so they are enabled out-of-the-box on install.
  // Unchecked capabilities remain available in `optional_permissions` for runtime toggling in Settings.
  const required = new Set<string>(['storage', 'alarms', 'offscreen', 'sidePanel']);
  const optional = new Set<string>();

  for (const cap of CAPABILITIES) {
    if (checked.has(cap.id)) {
      for (const p of cap.permissions) required.add(p);
    } else {
      for (const p of cap.permissions) {
        if (!required.has(p) && cap.optionalAllowed !== false && isOptionalPermissionAllowed(p)) {
          optional.add(p);
        }
      }
    }
  }

  currentProject.permissions = Array.from(required);
  currentProject.optional_permissions = Array.from(optional);
  saveProject();
  updatePermissionInferenceUI(false);
  if (activeEditorTab === 'manifest') renderCodeEditor();
}

function updatePermissionsCheckboxes(): void {
  const reqSet = new Set(currentProject.permissions || []);
  const inputs = $('permissionsCheckboxList').querySelectorAll<HTMLInputElement>('input');
  for (const inp of inputs) {
    const cap = CAPABILITIES.find((c) => c.id === inp.value);
    inp.checked = cap
      ? cap.permissions.every((p) => reqSet.has(p)) || reqSet.has(cap.id)
      : reqSet.has(inp.value);
  }
}

// ─── Permission Inference from prompt.md ───────────────────────────────

function updatePermissionInferenceUI(applyImmediately = false): void {
  const promptText = activeEditorTab === 'prompt' ? $textarea('codeEditor').value : (currentProject.prompt || '');
  const descText = currentProject.description || ($textarea('extDescInput') ? $textarea('extDescInput').value : '');
  const currentPerms = [...(currentProject.permissions || [])];
  const currentHosts = currentProject.host_permissions || [];

  const res = inferPermissionsFromPrompt({
    prompt: promptText,
    description: descText,
    agentSettings: currentProject.agentSettings,
    currentPermissions: currentPerms,
    currentHostPermissions: currentHosts,
  });

  if (applyImmediately) {
    pushEditorUndoSnapshot();
    const existingReq = new Set(['storage', 'alarms', ...(currentProject.permissions || [])]);
    let addedCount = 0;
    for (const p of res.missingPermissions) {
      if (!existingReq.has(p)) {
        existingReq.add(p);
        addedCount++;
      }
    }
    currentProject.permissions = Array.from(existingReq);
    currentProject.optional_permissions = (currentProject.optional_permissions || []).filter(
      (p) => !existingReq.has(p) && isOptionalPermissionAllowed(p),
    );

    const existingHosts = new Set(currentProject.host_permissions || []);
    let addedHostsCount = 0;
    for (const hp of res.missingHostPermissions) {
      existingHosts.add(hp);
      addedHostsCount++;
    }
    currentProject.host_permissions = Array.from(existingHosts);

    updatePermissionsCheckboxes();
    renderHostPermissionsUI();
    saveProject();
    if (activeEditorTab === 'manifest') renderCodeEditor();

    if (addedCount > 0 || addedHostsCount > 0) {
      showToast(`Inferred & applied: ${[...res.missingPermissions, ...res.missingHostPermissions].join(', ')}`, 'ok');
    } else {
      showToast('All inferred permissions & host access are already granted', 'ok');
    }
  }

  // Update Status Bar #permSyncStatus & Left Rail badge dot
  const totalMissingPerms = res.missingPermissions.length + res.missingHostPermissions.length;
  const railDot = $('railPermDot');
  if (railDot) {
    railDot.classList.toggle('visible', totalMissingPerms > 0);
  }
  const statusEl = $('permSyncStatus');
  if (statusEl) {
    if (totalMissingPerms > 0) {
      statusEl.textContent = `Permissions: +${totalMissingPerms} missing (click to sync)`;
      statusEl.style.color = 'var(--color-warning, #f59e0b)';
    } else {
      statusEl.textContent = `Permissions: Synced (${res.permissions.length})`;
      statusEl.style.color = 'var(--color-success, #10b981)';
    }
  }

  // Update Inferred Banner in Blueprint Permissions Card
  const banner = $('inferredPermissionsBanner');
  const badgesContainer = $('inferredMissingBadges');
  if (banner && badgesContainer) {
    const totalMissing = res.missingPermissions.length + res.missingHostPermissions.length;
    if (totalMissing > 0) {
      banner.style.display = 'block';
      badgesContainer.innerHTML = '';
      for (const p of res.missingPermissions) {
        const reason = (res.reasons[p] || []).join('; ') || 'Referenced in prompt';
        const chip = document.createElement('span');
        chip.className = 'badge-tag';
        chip.style.cssText = 'background: var(--color-danger-bg); color: var(--color-danger); border: 1px solid var(--color-danger-border); font-size: 10px; cursor: help;';
        chip.textContent = `+ ${p}`;
        chip.title = reason;
        badgesContainer.appendChild(chip);
      }
      for (const hp of res.missingHostPermissions) {
        const reason = (res.reasons[hp] || []).join('; ') || 'URL pattern needed';
        const chip = document.createElement('span');
        chip.className = 'badge-tag';
        chip.style.cssText = 'background: var(--color-warning-bg); color: var(--color-warning); border: 1px solid var(--color-warning-border); font-size: 10px; cursor: help;';
        chip.textContent = `+ ${hp}`;
        chip.title = reason;
        badgesContainer.appendChild(chip);
      }
    } else {
      banner.style.display = 'none';
    }
  }

  // Update badges on permissions checkboxes
  const container = $('permissionsCheckboxList');
  if (container) {
    const labels = container.querySelectorAll<HTMLLabelElement>('label');
    labels.forEach((label) => {
      const cb = label.querySelector<HTMLInputElement>('input');
      if (!cb) return;
      const permId = cb.value;
      const isInf = res.permissions.includes(permId);
      const existingBadge = label.querySelector('.inferred-perm-badge');
      if (isInf) {
        const reason = (res.reasons[permId] || []).join('; ');
        if (!existingBadge) {
          const badge = document.createElement('span');
          badge.className = 'badge-tag inferred-perm-badge';
          badge.style.cssText = 'font-size: 9px; padding: 1px 4px; margin-left: 4px; background: var(--color-accent-tint); color: var(--color-accent); border: 1px solid var(--color-accent-ring); cursor: help;';
          badge.textContent = 'Inferred';
          badge.title = reason;
          label.appendChild(badge);
        } else {
          existingBadge.setAttribute('title', reason);
        }
      } else if (existingBadge) {
        existingBadge.remove();
      }
    });
  }
}

// ─── UI Sync & Project Management ──────────────────────────────────────

function renderProjectDropdown(): void {
  const sel = $('projectSelect') as HTMLSelectElement;
  sel.innerHTML = '';

  const myGroup = document.createElement('optgroup');
  myGroup.label = 'My Projects';
  for (const p of projects) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `${p.name} (v${p.version || '1.0.0'})`;
    if (p.id === currentProject.id) opt.selected = true;
    myGroup.appendChild(opt);
  }
  sel.appendChild(myGroup);

  const tplGroup = document.createElement('optgroup');
  tplGroup.label = `Starter Templates (${ALL_STARTER_TEMPLATES.length} Examples)...`;

  for (const tpl of ALL_STARTER_TEMPLATES) {
    const opt = document.createElement('option');
    opt.value = `template:${tpl.slug}`;
    opt.textContent = `+ ${tpl.name}`;
    tplGroup.appendChild(opt);
  }

  sel.appendChild(tplGroup);
}

function loadProjectIntoUI(p: ExtensionProjectData): void {
  const isProjectSwitch = loadedProjectId !== null && loadedProjectId !== p.id;
  currentProject = p;
  loadedProjectId = p.id;
  slugManuallyEdited = false;

  if (isProjectSwitch) {
    editorUndoStack.length = 0;
    editorRedoStack.length = 0;
    chatHistory.length = 0;
    chatUiMessages.length = 0;
    attachments.length = 0;
    updateUndoRedoButtons();
    renderChatMessages();
    renderAttachmentChips();
  }

  if (!currentProject.host_permissions || currentProject.host_permissions.length === 0) {
    currentProject.host_permissions = ['<all_urls>'];
  }
  $input('extNameInput').value = p.name || '';
  $input('extSlugInput').value = p.slug || '';
  $input('extAlarmInput').value = String(p.alarmMinutes ?? 30);
  $textarea('extDescInput').value = p.description || '';
  $('versionIndicator').textContent = `v${p.version || '1.0.0'}`;
  $input('checkIncludeStudio').checked = Boolean(p.includeStudio);
  $input('checkLockProvider').checked = Boolean(p.lockProvider);

  if (p.iconBrief) {
    if (p.iconBrief.colors?.[0]) $input('iconColor1').value = p.iconBrief.colors[0];
    if (p.iconBrief.colors?.[1]) $input('iconColor2').value = p.iconBrief.colors[1];
    if (p.iconBrief.symbol) $select('iconSymbolSelect').value = p.iconBrief.symbol;
    if (p.iconBrief.artStyle) $select('iconArtStyleSelect').value = p.iconBrief.artStyle;
    if (p.iconBrief.styleDescription) $textarea('iconStyleInput').value = p.iconBrief.styleDescription;
    if (p.iconBrief.clipSquircle !== undefined) $input('iconClipSquircle').checked = p.iconBrief.clipSquircle;

    const modelVal = p.iconBrief.model || DEFAULT_ICON_MODEL;
    const modelOpts = Array.from($select('iconModelSelect').options).map((o) => o.value);
    if (modelOpts.includes(modelVal)) {
      $select('iconModelSelect').value = modelVal;
      $('iconCustomModelRow').style.display = 'none';
    } else {
      $select('iconModelSelect').value = 'custom';
      $input('iconCustomModelInput').value = modelVal;
      $('iconCustomModelRow').style.display = 'block';
    }

    const hasCustomImage = Boolean(p.iconBrief.customImageDataUrl && p.iconBrief.mode !== 'vector');
    $('iconModeBadge').textContent = hasCustomImage
      ? p.iconBrief.mode === 'upload'
        ? 'Uploaded Image'
        : `AI (${p.iconBrief.model || DEFAULT_ICON_MODEL})`
      : 'Vector Glyph';
    $('btnResetVectorIcon').style.display = hasCustomImage ? 'inline-flex' : 'none';
  } else {
    $select('iconModelSelect').value = DEFAULT_ICON_MODEL;
    $select('iconArtStyleSelect').value = 'flat-vector';
    $textarea('iconStyleInput').value = '';
    $('iconModeBadge').textContent = 'Vector Glyph';
    $('btnResetVectorIcon').style.display = 'none';
    $('iconCustomModelRow').style.display = 'none';
  }

  // Shell UI options
  const ui = p.uiConfig || {};
  $input('uiShowAgentUI').checked = ui.showAgentUI !== false && ui.showAuditUI !== false;
  $input('uiShowPopupHeader').checked = ui.showPopupHeader !== false;
  $input('uiShowStatusCard').checked = ui.showStatusCard !== false;
  $input('uiShowViewSwitcher').checked = ui.showViewSwitcher !== false;
  $input('uiShowCosts').checked = ui.showCosts !== false;
  $input('uiShowHistory').checked = ui.showHistory !== false;
  $input('uiAllowSidePanel').checked = ui.allowSidePanel !== false;
  $input('uiAllowArtifacts').checked = ui.allowArtifacts !== false;
  $input('uiShowScheduleSummary').checked = ui.showScheduleSummary !== false;

  // Visual Dashboard UI Toolbar
  const schema = extractUIBlockFromPrompt(p.prompt || '');
  uiTitleManuallyEdited = Boolean(schema?.title && schema.title !== `${p.name} Dashboard`);
  if (schema) {
    if ($select('uiThemeSelect')) {
      $select('uiThemeSelect').value = normalizeThemeName(schema.theme || 'compact');
    }
    if ($select('uiLayoutModeSelect')) {
      $select('uiLayoutModeSelect').value = (schema as any).layoutMode || 'bento-grid';
    }
    if ($input('uiTitleInput')) {
      $input('uiTitleInput').value = schema.title || `${p.name} Dashboard`;
    }
    if (schema.themeConfig?.accentColor && $input('uiAccentColorInput')) {
      $input('uiAccentColorInput').value = schema.themeConfig.accentColor;
    }
  } else if ($input('uiTitleInput')) {
    $input('uiTitleInput').value = `${p.name} Dashboard`;
  }

  updatePermissionsCheckboxes();
  renderHostPermissionsUI();
  renderCodeEditor();
  renderIcons();
  updateChromePreviewHeader();
  updateLiveUiPreview();
  updatePermissionInferenceUI(false);
  checkOverrideStatus();
  if ($('chatActiveProjectName')) {
    $('chatActiveProjectName').textContent = p.name || 'Current Project';
  }
}

function updateChromePreviewHeader(): void {
  const tabTitle = $('chromePreviewTabTitle');
  if (tabTitle) {
    tabTitle.textContent = currentProject.name || 'Untitled Extension';
  }
  const urlEl = $('chromePreviewUrl');
  if (urlEl) {
    urlEl.textContent = `chrome-extension://${currentProject.slug || 'my-extension'}/popup.html`;
  }
}

async function saveProject(): Promise<void> {
  currentProject.name = $input('extNameInput').value.trim() || 'Untitled Extension';
  currentProject.slug = $input('extSlugInput').value.trim() || 'untitled-extension';
  const parsedAlarm = parseInt($input('extAlarmInput').value, 10);
  currentProject.alarmMinutes = Number.isNaN(parsedAlarm) ? 30 : Math.max(0, parsedAlarm);
  currentProject.description = $textarea('extDescInput').value.trim();
  currentProject.includeStudio = $input('checkIncludeStudio').checked;
  currentProject.lockProvider = $input('checkLockProvider').checked;

  const chosenModel =
    $select('iconModelSelect').value === 'custom'
      ? $input('iconCustomModelInput').value.trim() || DEFAULT_ICON_MODEL
      : $select('iconModelSelect').value;

  currentProject.iconBrief = {
    ...currentProject.iconBrief,
    model: chosenModel,
    artStyle: $select('iconArtStyleSelect').value as any,
    styleDescription: $textarea('iconStyleInput').value.trim(),
    symbol: $select('iconSymbolSelect').value,
    colors: [$input('iconColor1').value, $input('iconColor2').value],
    clipSquircle: $input('iconClipSquircle').checked,
  };

  currentProject.uiConfig = {
    showAgentUI: $input('uiShowAgentUI').checked,
    showAuditUI: $input('uiShowAgentUI').checked,
    showPopupHeader: $input('uiShowPopupHeader').checked,
    showStatusCard: $input('uiShowStatusCard').checked,
    showViewSwitcher: $input('uiShowViewSwitcher').checked,
    showCosts: $input('uiShowCosts').checked,
    showHistory: $input('uiShowHistory').checked,
    allowSidePanel: $input('uiAllowSidePanel').checked,
    allowArtifacts: $input('uiAllowArtifacts').checked,
    showScheduleSummary: $input('uiShowScheduleSummary').checked,
  };

  if (activeEditorTab === 'prompt') {
    currentProject.prompt = $textarea('codeEditor').value;
  }

  const idx = projects.findIndex((p) => p.id === currentProject.id);
  if (idx >= 0) {
    projects[idx] = { ...currentProject };
  } else {
    projects.push(currentProject);
  }

  await chrome.storage.local.set({
    studioProjects: projects,
    activeStudioProjectId: currentProject.id,
  });

  // If live override is active, update it
  if (activeStudioOverride) {
    await applyLiveOverride(true);
  }

  flashSavedIndicator();
}

function flashSavedIndicator(): void {
  const el = $('projectSavedIndicator');
  el.style.display = 'inline';
  if (savedIndicatorTimer) clearTimeout(savedIndicatorTimer);
  savedIndicatorTimer = setTimeout(() => {
    savedIndicatorTimer = null;
    el.style.display = 'none';
  }, 1500);
}

// ─── Live Extension Brain Override ─────────────────────────────────────

async function checkOverrideStatus(): Promise<void> {
  const stored = await chrome.storage.local.get('studioLiveOverride');
  const ov = stored.studioLiveOverride as { enabled?: boolean; projectId?: string } | undefined;
  activeStudioOverride = Boolean(ov?.enabled && ov.projectId === currentProject.id);
  updateActiveOverrideButton();
}

async function toggleLiveOverride(): Promise<void> {
  if (activeStudioOverride) {
    // Disable
    await chrome.storage.local.remove('studioLiveOverride');
    await chrome.runtime.sendMessage({ type: 'reschedule-alarm' }).catch(() => {});
    activeStudioOverride = false;
    showToast('Live extension override deactivated (using bundled prompt.md)', 'ok');
  } else {
    // Enable
    await applyLiveOverride(true);
    activeStudioOverride = true;
    showToast(`"${currentProject.name}" is now the live prompt for this extension!`, 'ok');
  }
  updateActiveOverrideButton();
}

async function applyLiveOverride(enabled: boolean): Promise<void> {
  const overrideData = {
    enabled,
    projectId: currentProject.id,
    name: currentProject.name,
    version: currentProject.version,
    prompt: currentProject.prompt,
    config: {
      schedule: { defaultAlarmMinutes: currentProject.alarmMinutes },
      ui: { ...(currentProject.uiConfig || {}), showStudio: true },
      agentSettings: currentProject.agentSettings?.length
        ? {
            storageKey: `${currentProject.slug.replace(/-/g, '_')}_settings`,
            title: `${currentProject.name} Preferences`,
            fields: currentProject.agentSettings,
          }
        : undefined,
    },
    updatedAt: Date.now(),
  };
  await chrome.storage.local.set({
    studioLiveOverride: overrideData,
    alarmMinutes: currentProject.alarmMinutes,
  });
  await chrome.runtime.sendMessage({ type: 'reschedule-alarm' }).catch(() => {});
}

function updateActiveOverrideButton(): void {
  const btn = $('btnActivateLive');
  const text = $('activateLiveText');
  if (activeStudioOverride) {
    btn.classList.add('active', 'is-active');
    text.textContent = 'Active (Live)';
    btn.title = 'Click to deactivate live override and restore bundled prompt.md';
  } else {
    btn.classList.remove('active', 'is-active');
    text.textContent = 'Activate';
    btn.title = 'Click to run this project as the active prompt in the extension popup & background loop';
  }
}

// ─── Website & URL Access (host_permissions) ──────────────────────────

function renderHostPermissionsUI(): void {
  if (!currentProject.host_permissions) {
    currentProject.host_permissions = ['<all_urls>'];
  }

  const checkAll = $input('checkAllUrls');
  if (checkAll) {
    checkAll.checked = currentProject.host_permissions.includes('<all_urls>');
  }

  const container = $('hostPermissionsList');
  if (!container) return;
  container.innerHTML = '';

  const nonAllUrls = currentProject.host_permissions.filter((p) => p !== '<all_urls>');
  if (nonAllUrls.length === 0 && !currentProject.host_permissions.includes('<all_urls>')) {
    container.innerHTML = '<span style="font-size: 10.5px; color: var(--color-warning);">⚠️ No website origins granted. Tab reading and scripting will be restricted.</span>';
    return;
  }

  for (const pat of nonAllUrls) {
    const chip = document.createElement('div');
    chip.className = 'attachment-chip';
    chip.style.cssText = 'font-family: var(--pib-font-mono); font-size: 11px;';
    chip.innerHTML = `<span>${escapeHtml(pat)}</span>`;
    const btnDel = document.createElement('button');
    btnDel.innerHTML = '&times;';
    btnDel.title = `Remove ${pat}`;
    btnDel.addEventListener('click', () => {
      currentProject.host_permissions = (currentProject.host_permissions || []).filter((x) => x !== pat);
      saveProject();
      renderHostPermissionsUI();
      if (activeEditorTab === 'manifest') renderCodeEditor();
    });
    chip.appendChild(btnDel);
    container.appendChild(chip);
  }
}

// ─── Editor Undo / Redo ────────────────────────────────────────────────

function pushEditorUndoSnapshot(): void {
  const currentPrompt = activeEditorTab === 'prompt' ? $textarea('codeEditor').value : currentProject.prompt || '';
  editorUndoStack.push({
    promptText: currentPrompt,
    permissions: [...(currentProject.permissions || ['storage', 'alarms'])],
    hostPermissions: [...(currentProject.host_permissions || ['<all_urls>'])],
    optionalPermissions: [...(currentProject.optional_permissions || [])],
    tab: activeEditorTab,
  });
  if (editorUndoStack.length > 50) {
    editorUndoStack.shift();
  }
  editorRedoStack.length = 0;
  updateUndoRedoButtons();
}

function updateUndoRedoButtons(): void {
  const undoBtn = $btn('btnEditorUndo');
  const redoBtn = $btn('btnEditorRedo');
  if (undoBtn) undoBtn.disabled = editorUndoStack.length === 0;
  if (redoBtn) redoBtn.disabled = editorRedoStack.length === 0;
}

function performEditorUndo(): void {
  if (editorUndoStack.length === 0) return;
  const currentPrompt = activeEditorTab === 'prompt' ? $textarea('codeEditor').value : currentProject.prompt || '';
  editorRedoStack.push({
    promptText: currentPrompt,
    permissions: [...(currentProject.permissions || ['storage', 'alarms'])],
    hostPermissions: [...(currentProject.host_permissions || ['<all_urls>'])],
    optionalPermissions: [...(currentProject.optional_permissions || [])],
    tab: activeEditorTab,
  });

  const snap = editorUndoStack.pop()!;
  currentProject.prompt = snap.promptText;
  currentProject.permissions = snap.permissions;
  currentProject.host_permissions = snap.hostPermissions;
  currentProject.optional_permissions = snap.optionalPermissions;

  if (activeEditorTab === 'prompt') {
    $textarea('codeEditor').value = snap.promptText;
  }
  saveProject();
  updateLiveUiPreview();
  updateEditorStatus();
  renderHostPermissionsUI();
  updatePermissionsCheckboxes();
  updateUndoRedoButtons();
  showToast('Undo', 'ok');
}

function performEditorRedo(): void {
  if (editorRedoStack.length === 0) return;
  const currentPrompt = activeEditorTab === 'prompt' ? $textarea('codeEditor').value : currentProject.prompt || '';
  editorUndoStack.push({
    promptText: currentPrompt,
    permissions: [...(currentProject.permissions || ['storage', 'alarms'])],
    hostPermissions: [...(currentProject.host_permissions || ['<all_urls>'])],
    optionalPermissions: [...(currentProject.optional_permissions || [])],
    tab: activeEditorTab,
  });

  const snap = editorRedoStack.pop()!;
  currentProject.prompt = snap.promptText;
  currentProject.permissions = snap.permissions;
  currentProject.host_permissions = snap.hostPermissions;
  currentProject.optional_permissions = snap.optionalPermissions;

  if (activeEditorTab === 'prompt') {
    $textarea('codeEditor').value = snap.promptText;
  }
  saveProject();
  updateLiveUiPreview();
  updateEditorStatus();
  renderHostPermissionsUI();
  updatePermissionsCheckboxes();
  updateUndoRedoButtons();
  showToast('Redo', 'ok');
}

// ─── Tabbed Code Editor ────────────────────────────────────────────────

function renderCodeEditor(): void {
  const editor = $('codeEditor') as HTMLTextAreaElement;
  const toolsRef = $('toolsRefView');
  const snippetBar = $('snippetBar');

  if (activeEditorTab === 'tools') {
    editor.style.display = 'none';
    snippetBar.style.display = 'none';
    toolsRef.style.display = 'block';
    return;
  }

  editor.style.display = 'block';
  toolsRef.style.display = 'none';

  if (activeEditorTab === 'prompt') {
    snippetBar.style.display = 'flex';
    editor.value = currentProject.prompt || '';
    editor.readOnly = false;
  } else if (activeEditorTab === 'manifest') {
    snippetBar.style.display = 'none';
    editor.readOnly = false;
    const manifestDraft: Record<string, unknown> = {
      manifest_version: 3,
      name: currentProject.name,
      version: currentProject.version,
      description: currentProject.description,
      permissions: currentProject.permissions,
      optional_permissions: currentProject.optional_permissions,
      host_permissions: currentProject.host_permissions || ['<all_urls>'],
    };
    if (currentProject.commands && Object.keys(currentProject.commands).length > 0) {
      manifestDraft.commands = currentProject.commands;
    }
    if (currentProject.omnibox && currentProject.omnibox.keyword) {
      manifestDraft.omnibox = currentProject.omnibox;
    }
    editor.value = JSON.stringify(manifestDraft, null, 2);
  } else if (activeEditorTab === 'config') {
    snippetBar.style.display = 'none';
    editor.readOnly = false;
    const configDraft = {
      version: currentProject.version,
      providers: {
        allowed: ['google', 'anthropic', 'openai'],
        default: currentProject.defaultProvider || 'google',
        lockProvider: Boolean(currentProject.lockProvider),
      },
      models: {
        default: currentProject.defaultModel || PROVIDER_DEFAULTS.google.model,
        lockModel: Boolean(currentProject.lockModel),
      },
      schedule: { defaultAlarmMinutes: currentProject.alarmMinutes, lockSchedule: false },
      ui: { ...(currentProject.uiConfig || {}), showStudio: Boolean(currentProject.includeStudio) },
      agentSettings: currentProject.agentSettings || [],
    };
    editor.value = JSON.stringify(configDraft, null, 2);
  }

  updateEditorStatus();
}

function updateEditorStatus(): void {
  const text = $textarea('codeEditor').value;
  $('charCount').textContent = `${text.length} chars`;
  const uiEl = $('uiValidationStatus');

  if (activeEditorTab === 'prompt') {
    const uiSchema = extractUIBlockFromPrompt(text);
    if (uiSchema) {
      uiEl.textContent = `UI: Valid (${uiSchema.theme || 'default'})`;
      uiEl.style.color = 'var(--color-success)';
    } else {
      uiEl.textContent = 'UI: None / Incomplete';
      uiEl.style.color = 'var(--color-text-muted)';
    }

    const hasCodeMode = /code_mode/i.test(text);
    const cmEl = $('codeModeStatus');
    cmEl.textContent = hasCodeMode ? 'code_mode: Enabled' : 'code_mode: Missing';
    cmEl.style.color = hasCodeMode ? 'var(--color-success)' : 'var(--color-warning)';
  } else if (activeEditorTab === 'config' || activeEditorTab === 'manifest') {
    const label = activeEditorTab === 'config' ? 'config.json' : 'manifest.json';
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        uiEl.textContent = `${label}: Valid JSON`;
        uiEl.style.color = 'var(--color-success)';
      } else {
        uiEl.textContent = `${label}: Expected JSON object`;
        uiEl.style.color = 'var(--color-danger)';
      }
    } catch (err) {
      uiEl.textContent = `${label}: Invalid JSON (${(err as Error).message.slice(0, 42)})`;
      uiEl.style.color = 'var(--color-danger)';
    }
  }

  updatePermissionInferenceUI(false);
}

// ─── Live Declarative UI Preview ───────────────────────────────────────

function scheduleLiveUiPreview(): void {
  if (previewDebounceTimer) {
    clearTimeout(previewDebounceTimer);
  }
  previewDebounceTimer = setTimeout(() => {
    previewDebounceTimer = null;
    updateLiveUiPreview();
  }, 200);
}

function updateLiveUiPreview(): void {
  const container = $('renderedDynamicUi');
  const markdown = activeEditorTab === 'prompt' ? $textarea('codeEditor').value : currentProject.prompt;
  const schema = extractUIBlockFromPrompt(markdown);

  if (!schema) {
    (previewRenderer as { destroy?: () => void } | null)?.destroy?.();
    previewRenderer = null;
    container.innerHTML = `
      <div style="padding: 24px 16px; text-align: center; color: var(--color-text-muted); font-size: 12.5px;">
        <div style="font-size: 13px; font-weight: 700; margin-bottom: 6px; text-transform: uppercase; letter-spacing: 0.04em;">No UI Block Found</div>
        <p style="margin: 6px 0 12px; font-size: 11.5px;">Include a fenced <code>\`\`\`ui ... \`\`\`</code> JSON block in prompt.md to render an interactive dashboard.</p>
        <div style="display: flex; justify-content: center; gap: 8px; flex-wrap: wrap;">
          <button id="btnGenerateUiSkeletonEmpty" class="btn btn-primary" style="font-size: 11.5px; padding: 5px 10px;">⚡ Generate UI Skeleton from Prompt</button>
          <button id="btnInsertDefaultUi" class="btn btn-secondary" style="font-size: 11.5px; padding: 5px 10px;">Insert Sample UI Block</button>
        </div>
      </div>
    `;
    const emptyGenBtn = $('btnGenerateUiSkeletonEmpty');
    if (emptyGenBtn) {
      emptyGenBtn.addEventListener('click', () => suggestUiLayoutAndComponents());
    }
    const btn = $('btnInsertDefaultUi');
    if (btn) {
      btn.addEventListener('click', () => insertSnippet('ui-block'));
    }
    return;
  }

  if (!previewRenderer) {
    container.innerHTML = '';
    previewRenderer = new UIRenderer(container, 'studio-preview', { interactiveMode: 'preview' });
  }
  previewRenderer.render(schema);
}

// ─── Icon Generation & Canvas Preview ──────────────────────────────────

let renderIconsTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleRenderIcons(delayMs = 200): void {
  if (renderIconsTimer) {
    clearTimeout(renderIconsTimer);
  }
  renderIconsTimer = setTimeout(() => {
    renderIconsTimer = null;
    renderIcons();
  }, delayMs);
}

function renderIcons(): void {
  const seq = ++iconRenderSeq;
  const brief: IconBrief = currentProject.iconBrief || {
    symbol: $select('iconSymbolSelect').value,
    colors: [$input('iconColor1').value, $input('iconColor2').value],
    clipSquircle: $input('iconClipSquircle').checked,
  };

  const dpr = window.devicePixelRatio || 1;
  const canvasConfigs = [
    { id: 'iconCanvas512', size: 512, displaySize: 48 },
    { id: 'iconCanvas128', size: 128, displaySize: 38 },
    { id: 'iconCanvas48', size: 48, displaySize: 28 },
    { id: 'iconCanvas16', size: 16, displaySize: 16 },
    { id: 'chromePreviewIconCanvas', size: 32, displaySize: 16 },
  ];

  for (const { id, size, displaySize } of canvasConfigs) {
    const c = $(id) as HTMLCanvasElement;
    if (!c) continue;

    c.width = Math.round(displaySize * dpr);
    c.height = Math.round(displaySize * dpr);
    c.style.width = `${displaySize}px`;
    c.style.height = `${displaySize}px`;

    renderIconPngBlob(size, brief).then((png) => {
      if (seq !== iconRenderSeq) return;
      const blob = new Blob([png as any], { type: 'image/png' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        if (seq === iconRenderSeq) {
          const ctx = c.getContext('2d');
          if (ctx) {
            ctx.clearRect(0, 0, c.width, c.height);
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(img, 0, 0, c.width, c.height);
          }
        }
        URL.revokeObjectURL(url);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
      };
      img.src = url;
    });
  }
}

// ─── AI Icon Generation ────────────────────────────────────────────────

async function handleGenerateAiIcon(): Promise<void> {
  const cfg = await getConfig();
  const progressEl = $('iconAiProgressText');
  progressEl.style.display = 'block';
  $btn('btnGenerateAiIcon').disabled = true;

  try {
    await saveProject();
    const res = await generateIconWithAI({
      name: currentProject.name,
      description: currentProject.description,
      iconBrief: currentProject.iconBrief,
      keys: cfg.keys,
      onProgress: (status) => {
        progressEl.textContent = status;
      },
    });

    currentProject.iconBrief = {
      ...currentProject.iconBrief,
      customImageDataUrl: res.dataUrl,
      mode: 'ai',
      model: res.modelUsed,
    };

    $('iconModeBadge').textContent = `AI (${res.modelUsed})`;
    $('btnResetVectorIcon').style.display = 'inline-flex';
    renderIcons();
    await saveProject();
    showToast(`Generated AI icon with ${res.modelUsed}!`, 'ok');
  } catch (err) {
    showToast(`Icon generation failed: ${(err as Error).message}`, 'error');
    console.error(err);
  } finally {
    progressEl.style.display = 'none';
    $btn('btnGenerateAiIcon').disabled = false;
  }
}

// ─── Visual UI Mutator ─────────────────────────────────────────────────

function mutatePromptUiBlock(
  mutator: (uiObj: Record<string, any>) => void,
  options: { recordUndo?: boolean } = { recordUndo: true }
): void {
  if (options.recordUndo !== false) {
    pushEditorUndoSnapshot();
  }
  const currentPrompt = activeEditorTab === 'prompt' ? $textarea('codeEditor').value : currentProject.prompt || '';
  const match = currentPrompt.match(/```(?:ui|json\s+ui|json:ui)\s*\n([\s\S]*?)\n```/i);

  let uiObj: Record<string, any>;
  if (match) {
    try {
      uiObj = JSON.parse(sanitizeJsonStringLiterals(match[1]));
    } catch {
      uiObj = {
        title: `${currentProject.name} Dashboard`,
        theme: 'default',
        components: [],
      };
    }
  } else {
    uiObj = {
      title: `${currentProject.name} Dashboard`,
      theme: 'default',
      components: [],
    };
  }

  if (!Array.isArray(uiObj.components)) {
    uiObj.components = Array.isArray(uiObj.layout) ? uiObj.layout : [];
  }

  mutator(uiObj);

  // Keep components and layout synced
  uiObj.layout = uiObj.components;

  const formattedBlock = '```ui\n' + JSON.stringify(uiObj, null, 2) + '\n```';
  let updatedPrompt: string;
  if (match) {
    updatedPrompt = currentPrompt.replace(match[0], formattedBlock);
  } else {
    updatedPrompt = `${formattedBlock}\n\n${currentPrompt}`;
  }

  currentProject.prompt = updatedPrompt;
  if (activeEditorTab === 'prompt') {
    $textarea('codeEditor').value = updatedPrompt;
  }
  updateLiveUiPreview();
  updateEditorStatus();
  saveProject();
}

// ─── Tools & Events Reference Tab ──────────────────────────────────────

function renderToolsReference(): void {
  const container = $('toolsRefView');
  if (!container) return;
  container.replaceChildren();

  const heading = document.createElement('h3');
  heading.style.cssText = 'margin-top: 0; margin-bottom: 4px; font-size: 14px;';
  heading.textContent = 'Extension Tools & Permissions Catalog';
  container.appendChild(heading);

  const subtitle = document.createElement('p');
  subtitle.style.cssText = 'color: var(--color-text-muted); font-size: 12px; margin-top: 0; margin-bottom: 12px;';
  subtitle.textContent = 'Real Chrome MV3 APIs and agent tools mapped dynamically to manifest permissions.';
  container.appendChild(subtitle);

  // Compact top callout card for the Universal chrome.* API Bridge
  const bridgeCard = document.createElement('div');
  bridgeCard.style.cssText = [
    'background: var(--studio-accent-tint)',
    'border: 1px solid var(--studio-accent-ring)',
    'border-radius: 8px',
    'padding: 11px 13px',
    'margin-bottom: 16px',
    'display: flex',
    'flex-direction: column',
    'gap: 6px',
  ].join('; ');

  const bridgeHeader = document.createElement('div');
  bridgeHeader.style.cssText = 'display: flex; align-items: center; justify-content: space-between; gap: 8px;';
  const bridgeTitle = document.createElement('strong');
  bridgeTitle.style.cssText = 'font-size: 12.5px; color: var(--studio-accent);';
  bridgeTitle.textContent = 'Universal chrome.* API Bridge';
  const bridgeTag = document.createElement('span');
  bridgeTag.className = 'badge-tag';
  bridgeTag.textContent = 'MV3 Runtime Bridge';
  bridgeHeader.appendChild(bridgeTitle);
  bridgeHeader.appendChild(bridgeTag);
  bridgeCard.appendChild(bridgeHeader);

  const bridgeDesc = document.createElement('div');
  bridgeDesc.style.cssText = 'font-size: 11.5px; color: var(--color-text-secondary); line-height: 1.45;';
  bridgeDesc.textContent =
    'Beyond built-in tools, agents can inspect and invoke any granted Chrome MV3 API directly — with automatic dry-run mocking and reversible undo tracking for supported mutations:';
  bridgeCard.appendChild(bridgeDesc);

  const bridgeList = document.createElement('div');
  bridgeList.style.cssText = [
    'display: flex',
    'flex-direction: column',
    'gap: 4px',
    'font-size: 11px',
    'font-family: var(--pib-font-mono)',
    'background: var(--color-bg-base)',
    'border: 1px solid var(--color-border)',
    'border-radius: 6px',
    'padding: 7px 9px',
    'color: var(--color-text-primary)',
  ].join('; ');

  const bridgeItems: Array<[string, string]> = [
    ['chrome_discover', 'List available chrome.<namespace> APIs and methods under granted permissions.'],
    ['chrome_call', 'Invoke any permitted chrome.<namespace>.<method>(...args) dynamically.'],
    ['code_mode', 'Call await chrome.<namespace>.<method>(...) directly inside sandboxed JS scripts.'],
    ['permission_request', 'Request optional Chrome permissions with one-click grant in Popup / Side Panel.'],
  ];

  for (const [cmd, desc] of bridgeItems) {
    const line = document.createElement('div');
    line.style.cssText = 'display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap;';
    const code = document.createElement('code');
    code.style.cssText = 'font-weight: 700; color: var(--studio-accent);';
    code.textContent = cmd;
    const sep = document.createElement('span');
    sep.style.cssText = 'font-family: var(--pib-font); color: var(--color-text-secondary);';
    sep.textContent = `— ${desc}`;
    line.appendChild(code);
    line.appendChild(sep);
    bridgeList.appendChild(line);
  }
  bridgeCard.appendChild(bridgeList);
  container.appendChild(bridgeCard);

  // Group capabilities by CAPABILITY_GROUPS (preserving forward-compatibility for any extra group IDs)
  const grouped = new Map<string, typeof CAPABILITIES>();
  const knownGroupIds = new Set<string>();
  for (const g of CAPABILITY_GROUPS) {
    knownGroupIds.add(g.id);
    grouped.set(g.id, []);
  }
  for (const cap of CAPABILITIES) {
    const gid = String(cap.group || 'other');
    if (!grouped.has(gid)) {
      grouped.set(gid, []);
    }
    grouped.get(gid)!.push(cap);
  }

  const orderedGroups: Array<{ id: string; label: string; hint: string }> = [
    ...CAPABILITY_GROUPS.map((g) => ({ id: String(g.id), label: g.label, hint: g.hint })),
    ...Array.from(grouped.keys())
      .filter((gid) => !knownGroupIds.has(gid))
      .map((gid) => ({
        id: gid,
        label: gid.charAt(0).toUpperCase() + gid.slice(1),
        hint: 'Additional Chrome API capabilities.',
      })),
  ];

  for (const group of orderedGroups) {
    const caps = grouped.get(group.id) || [];
    if (caps.length === 0) continue;

    const groupHeader = document.createElement('div');
    groupHeader.style.cssText = 'margin: 14px 0 8px; display: flex; align-items: baseline; justify-content: space-between; gap: 8px; border-bottom: 1px solid var(--color-border); padding-bottom: 4px;';

    const groupTitle = document.createElement('h4');
    groupTitle.style.cssText = 'margin: 0; font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--color-text-primary);';
    groupTitle.textContent = group.label;
    groupHeader.appendChild(groupTitle);

    const groupHint = document.createElement('span');
    groupHint.style.cssText = 'font-size: 10.5px; color: var(--color-text-muted);';
    groupHint.textContent = group.hint;
    groupHeader.appendChild(groupHint);

    container.appendChild(groupHeader);

    for (const cap of caps) {
      const card = document.createElement('div');
      card.style.cssText = 'background: var(--color-card-base); border: 1px solid var(--color-border); border-radius: 6px; padding: 10px 12px; margin-bottom: 8px;';

      const topRow = document.createElement('div');
      topRow.style.cssText = 'display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px;';

      const leftTitle = document.createElement('div');
      leftTitle.style.cssText = 'display: flex; align-items: center; flex-wrap: wrap; gap: 4px;';
      const strong = document.createElement('strong');
      strong.style.color = 'var(--color-accent)';
      strong.textContent = cap.label;
      leftTitle.appendChild(strong);

      const tierPill = createTierPillElement((cap as any).tier);
      if (tierPill) {
        leftTitle.appendChild(tierPill);
      }

      const permCode = document.createElement('code');
      permCode.style.cssText = 'font-size: 11px; background: var(--color-card-muted); padding: 1px 5px; border-radius: 4px;';
      permCode.textContent = cap.permissions.join(', ');

      topRow.appendChild(leftTitle);
      topRow.appendChild(permCode);
      card.appendChild(topRow);

      const hintDiv = document.createElement('div');
      hintDiv.style.cssText = 'font-size: 11.5px; color: var(--color-text-secondary); margin-bottom: 6px;';
      hintDiv.textContent = cap.hint;
      card.appendChild(hintDiv);

      const gatesDiv = document.createElement('div');
      gatesDiv.style.cssText = 'font-size: 11px; font-family: var(--pib-font-mono); color: var(--color-text-muted); background: var(--color-bg-base); padding: 5px 8px; border-radius: 4px;';
      gatesDiv.textContent = cap.gates;
      card.appendChild(gatesDiv);

      container.appendChild(card);
    }
  }
}

// ─── Snippets ──────────────────────────────────────────────────────────

function insertSnippet(type: string): void {
  pushEditorUndoSnapshot();
  const editor = $('codeEditor') as HTMLTextAreaElement;
  let snippet = '';

  switch (type) {
    case 'ui-skeleton':
      suggestUiLayoutAndComponents();
      return;
    case 'ui-block':
      snippet = `\`\`\`ui\n{\n  "title": "${currentProject.name} Dashboard",\n  "theme": "compact",\n  "components": [\n    { "type": "header", "text": "Quick Actions" },\n    { "type": "text", "text": "Execute operations with instant undo." },\n    { "type": "metrics", "metrics": [{ "label": "Active Items", "value": "12" }] },\n    { "type": "button", "id": "btn_run", "text": "Run Task Now", "intent": "info", "action": "trigger-run" },\n    { "type": "action-history", "id": "recent_actions", "limit": 10, "showUndoAll": true }\n  ]\n}\n\`\`\`\n\n`;
      break;
    case 'code-mode':
      snippet = `\n### Parallel Batching via \`code_mode\`\nWhen performing multi-item operations (e.g. checking 20 tabs), call \`code_mode\` with an async script using \`Promise.all\`. Check \`tab.canScript\` before calling \`tab_read\`, and catch errors per tab.\n`;
      break;
    case 'undo-toast':
      snippet = `\nCall \`action_toast({ message: "Action complete", undoLabel: "Undo" })\` after state changes to provide the user an instant single-click undo path in the extension popup.\n`;
      break;
    case 'action-history':
      snippet = `\nPreserve the \`action-history\` component in any \`ui_update\` calls to maintain the live undo log in the popup.\n`;
      break;
    case 'multi-window':
      snippet = `\nAlways scope tab manipulations to \`windowId\`. Never move or group tabs across browser windows. Never unpin pinned tabs.\n`;
      break;
    case 'lifecycle':
      snippet = `\n### Lifecycle Event Handling\n- \`install\`: Bootstrap state and register context menus.\n- \`ui-opened\`: Strictly read-only refresh via \`ui_update\`.\n- \`ui-interaction\`: Handle button clicks, perform actions, and update UI.\n- \`alarm\`: Process periodic background checks.\n`;
      break;
    case 'format-ui':
      formatUiBlock();
      return;
  }

  const start = editor.selectionStart;
  const end = editor.selectionEnd;
  const val = editor.value;
  editor.value = val.substring(0, start) + snippet + val.substring(end);
  editor.selectionStart = editor.selectionEnd = start + snippet.length;
  editor.focus();
  saveProject();
  updateLiveUiPreview();
  updateEditorStatus();
}

function formatUiBlock(): void {
  pushEditorUndoSnapshot();
  const editor = $('codeEditor') as HTMLTextAreaElement;
  const text = editor.value;
  const match = text.match(/```(?:ui|json\s+ui|json:ui)\s*\n([\s\S]*?)\n```/i);
  if (!match) {
    showToast('No UI block found to format', 'error');
    return;
  }
  try {
    const parsed = JSON.parse(match[1]);
    const formatted = '```ui\n' + JSON.stringify(parsed, null, 2) + '\n```';
    editor.value = text.replace(match[0], formatted);
    saveProject();
    updateLiveUiPreview();
    showToast('Formatted UI JSON block', 'ok');
  } catch (err) {
    showToast(`Invalid JSON in UI block: ${(err as Error).message}`, 'error');
  }
}

// ─── Drag & Drop Inspiration ───────────────────────────────────────────

function setupDragAndDrop(): void {
  const dropzone = $('dropzone');
  const composerBox = $('aiComposerBox');
  const fileInput = $('fileInput') as HTMLInputElement;

  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });

  const dropTargets = [dropzone, composerBox].filter((el): el is HTMLElement => Boolean(el));
  for (const target of dropTargets) {
    target.addEventListener('dragover', (e) => {
      e.preventDefault();
      (composerBox || target).classList.add('dragover');
    });

    target.addEventListener('dragleave', (e) => {
      if (composerBox && e.relatedTarget instanceof Node && composerBox.contains(e.relatedTarget)) {
        return;
      }
      (composerBox || target).classList.remove('dragover');
    });

    target.addEventListener('drop', (e) => {
      e.preventDefault();
      (composerBox || target).classList.remove('dragover');
      if (e.dataTransfer?.files?.length) {
        handleFiles(Array.from(e.dataTransfer.files));
      }
    });
  }

  fileInput.addEventListener('change', () => {
    if (fileInput.files?.length) {
      handleFiles(Array.from(fileInput.files));
      fileInput.value = '';
    }
  });

  // Support pasting image directly from clipboard
  window.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedFiles: File[] = [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].kind === 'file') {
        const f = items[i].getAsFile();
        if (f) pastedFiles.push(f);
      }
    }
    if (pastedFiles.length > 0) {
      handleFiles(pastedFiles);
      showToast(`Pasted ${pastedFiles.length} inspiration file(s)`, 'ok');
    }
  });
}

// ─── Collapsible Rail Drawer & Anchored Native Popovers ───────────────

function setupStudioChromeAndDrawers(): void {
  const drawer = $('studioDrawer');
  const drawerTitle = $('drawerTitle');
  const drawerCloseBtn = $('drawerCloseBtn');
  const railButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.rail-btn[data-rail]'));
  const drawerPanels = Array.from(document.querySelectorAll<HTMLElement>('.drawer-panel[data-drawer-panel]'));

  const PANEL_TITLES: Record<string, string> = {
    blueprint: 'Blueprint & Packaging',
    icon: 'Icon Designer',
    permissions: 'Permissions & URL Access',
  };

  let activeRail: string | null = null;

  const setActiveRail = (panelId: string | null) => {
    activeRail = panelId;
    if (!drawer) return;
    const isOpen = Boolean(panelId);
    drawer.classList.toggle('collapsed', !isOpen);
    (drawer as HTMLElement & { inert: boolean }).inert = !isOpen;

    if (panelId && drawerTitle) {
      drawerTitle.textContent = PANEL_TITLES[panelId] || panelId;
    }

    for (const btn of railButtons) {
      const isSelected = btn.getAttribute('data-rail') === panelId;
      btn.classList.toggle('active', isSelected);
      btn.setAttribute('aria-expanded', isSelected ? 'true' : 'false');
    }

    for (const panel of drawerPanels) {
      const isSelected = panel.getAttribute('data-drawer-panel') === panelId;
      panel.classList.toggle('active', isSelected);
    }

    if (panelId === 'icon') {
      renderIcons();
    }
  };

  for (const btn of railButtons) {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-rail');
      if (!target) return;
      setActiveRail(activeRail === target ? null : target);
    });
  }

  drawerCloseBtn?.addEventListener('click', () => setActiveRail(null));

  document.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape' && activeRail) {
      const anyOpenPopover = document.querySelector('[popover]:popover-open');
      if (!anyOpenPopover) {
        setActiveRail(null);
      }
    }
  });

  // Position native [popover] menus cleanly below their trigger button
  const triggerToPopover = new Map<HTMLElement, HTMLElement>();
  const popoverToTrigger = new Map<HTMLElement, HTMLElement>();
  const popoverPositioners = new Map<HTMLElement, () => void>();

  document.querySelectorAll<HTMLElement>('[popovertarget]').forEach((trigger) => {
    const targetId = trigger.getAttribute('popovertarget');
    if (!targetId) return;
    const pop = document.getElementById(targetId);
    if (!pop) return;
    triggerToPopover.set(trigger, pop);
    popoverToTrigger.set(pop, trigger);

    const positionPopover = () => {
      const triggerRect = trigger.getBoundingClientRect();
      const popRect = pop.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const margin = 8;

      let left = triggerRect.left;
      if (left + popRect.width > vw - margin) {
        left = Math.max(margin, triggerRect.right - popRect.width);
      }
      left = Math.max(margin, Math.min(left, vw - popRect.width - margin));

      let top = triggerRect.bottom + 6;
      if (top + popRect.height > vh - margin && triggerRect.top - popRect.height - 6 >= margin) {
        top = triggerRect.top - popRect.height - 6;
      }
      top = Math.max(margin, Math.min(top, vh - popRect.height - margin));

      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(top)}px`;
    };
    popoverPositioners.set(pop, positionPopover);

    pop.addEventListener('toggle', (ev: Event) => {
      const toggleEv = ev as Event & { newState?: string };
      if (toggleEv.newState === 'open') {
        requestAnimationFrame(positionPopover);
      }
    });
  });

  window.addEventListener('resize', () => {
    popoverPositioners.forEach((reposition, pop) => {
      if (pop.matches(':popover-open')) {
        reposition();
      }
    });
  });

  // Auto-close action popovers after choosing an item
  const autoCloseIds = [
    'projectActionsMenu',
    'exportMenu',
    'insertSnippetPopover',
    'componentPalettePopover',
  ];
  for (const id of autoCloseIds) {
    const pop = $(id) as (HTMLElement & { hidePopover?: () => void }) | null;
    if (!pop) continue;
    pop.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('button')) {
        pop.hidePopover?.();
      }
    });
  }

  $('btnAiStyleUi')?.addEventListener('click', () => {
    const pop = $('stylePopover') as (HTMLElement & { hidePopover?: () => void }) | null;
    pop?.hidePopover?.();
  });
}

async function handleFiles(files: File[]): Promise<void> {
  for (const f of files) {
    const isSvg = f.name.toLowerCase().endsWith('.svg') || f.type === 'image/svg+xml';
    const isImage = !isSvg && f.type.startsWith('image/');
    const isText = isSvg || f.name.endsWith('.md') || f.name.endsWith('.txt') || f.name.endsWith('.json');

    if (isImage) {
      const dataUrl = await new Promise<string>((resolve) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result as string);
        r.readAsDataURL(f);
      });
      attachments.push({
        name: f.name,
        type: f.type || 'image/png',
        size: f.size,
        dataUrl,
      });
    } else if (isText) {
      const text = await f.text();
      attachments.push({
        name: f.name,
        type: f.type || 'text/plain',
        size: f.size,
        text,
      });
    }
  }
  renderAttachmentChips();
}

function renderAttachmentChips(): void {
  const container = $('attachmentChips');
  container.innerHTML = '';
  attachments.forEach((att, idx) => {
    const chip = document.createElement('div');
    chip.className = 'attachment-chip';
    if (att.dataUrl) {
      const thumb = document.createElement('img');
      thumb.src = att.dataUrl;
      chip.appendChild(thumb);
    }
    const nameSpan = document.createElement('span');
    nameSpan.textContent = att.name;
    chip.appendChild(nameSpan);

    const del = document.createElement('button');
    del.innerHTML = '&times;';
    del.addEventListener('click', () => {
      attachments.splice(idx, 1);
      renderAttachmentChips();
    });
    chip.appendChild(del);
    container.appendChild(chip);
  });
}

// ─── AI Generation & Refinement Workflows ───────────────────────────────

async function handleAiGenerate(): Promise<void> {
  const promptText = $textarea('aiPromptInput').value.trim();
  if (!promptText && attachments.length === 0) {
    showToast('Please describe your idea or attach an inspiration screenshot', 'error');
    return;
  }

  const cfg = await getConfig();
  const modelId = $select('aiModelSelect').value;
  const creds = resolveAiCallCredentials(cfg, modelId);
  if (!creds) return;
  const { provider, apiKey } = creds;
  const progressEl = $('aiProgressText');
  progressEl.style.display = 'block';
  $btn('btnAiGenerate').disabled = true;

  try {
    const blueprint = await generateExtensionFromInspiration({
      provider,
      modelId,
      apiKey,
      userPrompt: promptText,
      attachments,
      onProgress: (status) => {
        progressEl.textContent = status;
      },
    });

    // Populate current project with generated blueprint
    if (blueprint.name) currentProject.name = blueprint.name;
    if (blueprint.slug) currentProject.slug = blueprint.slug;
    if (blueprint.description) currentProject.description = blueprint.description;
    if (blueprint.alarmMinutes !== undefined) currentProject.alarmMinutes = blueprint.alarmMinutes;
    if (blueprint.permissions || blueprint.optional_permissions) {
      const merged = new Set([
        'storage',
        'alarms',
        ...(blueprint.permissions || []),
        ...(blueprint.optional_permissions || []),
      ]);
      currentProject.permissions = Array.from(merged);
      currentProject.optional_permissions = [];
    }
    if (blueprint.host_permissions) currentProject.host_permissions = blueprint.host_permissions;
    if (blueprint.agentSettings) currentProject.agentSettings = blueprint.agentSettings;
    if (blueprint.iconBrief) {
      currentProject.iconBrief = {
        ...currentProject.iconBrief,
        ...blueprint.iconBrief,
        model: currentProject.iconBrief?.model || DEFAULT_ICON_MODEL,
        artStyle: currentProject.iconBrief?.artStyle || 'flat-vector',
        clipSquircle: currentProject.iconBrief?.clipSquircle !== false,
      };
    }
    if (blueprint.prompt) currentProject.prompt = blueprint.prompt;

    loadProjectIntoUI(currentProject);
    await saveProject();

    if ($input('iconAutoGenOnBlueprint').checked) {
      progressEl.textContent = 'Auto-generating AI icon with gemini-nano-banana-2.1...';
      try {
        await handleGenerateAiIcon();
      } catch (iconErr) {
        console.warn('Auto AI icon generation notice:', iconErr);
      }
    }

    showToast(`Generated "${currentProject.name}" extension!`, 'ok');
  } catch (err) {
    showToast(`AI Generation failed: ${(err as Error).message}`, 'error');
    console.error(err);
  } finally {
    progressEl.style.display = 'none';
    $btn('btnAiGenerate').disabled = false;
  }
}

async function handleAiRefine(): Promise<void> {
  const promptText = $textarea('aiPromptInput').value.trim();
  if (!promptText) {
    showToast('Enter instructions in the AI prompt box to refine your extension', 'error');
    return;
  }

  const cfg = await getConfig();
  const modelId = $select('aiModelSelect').value;
  const creds = resolveAiCallCredentials(cfg, modelId);
  if (!creds) return;
  const { provider, apiKey } = creds;
  const progressEl = $('aiProgressText');
  progressEl.style.display = 'block';
  $btn('btnAiRefine').disabled = true;

  pushEditorUndoSnapshot();

  try {
    const updatedPrompt = await refinePromptWithAI({
      provider,
      modelId,
      apiKey,
      currentPrompt: currentProject.prompt,
      instructions: promptText,
      onProgress: (status) => {
        progressEl.textContent = status;
      },
    });

    currentProject.prompt = updatedPrompt;
    if (activeEditorTab === 'prompt') {
      $textarea('codeEditor').value = updatedPrompt;
    }
    await saveProject();
    updateLiveUiPreview();
    updateEditorStatus();
    showToast('Prompt successfully refined with AI!', 'ok');
  } catch (err) {
    showToast(`AI Refinement failed: ${(err as Error).message}`, 'error');
  } finally {
    progressEl.style.display = 'none';
    $btn('btnAiRefine').disabled = false;
  }
}

// ─── Export & Compile Handlers ─────────────────────────────────────────

async function handleCompileZip(): Promise<void> {
  await saveProject();
  showToast('Compiling extension package...', 'ok');
  try {
    const res = await compileExtensionProject(currentProject);
    currentProject.version = res.version;
    currentProject.lastContentHash = res.contentHash;
    $('versionIndicator').textContent = `v${res.version}`;
    renderProjectDropdown();
    await saveProject();
    if (activeEditorTab === 'manifest' || activeEditorTab === 'config') {
      renderCodeEditor();
    }
    const filename = `${currentProject.slug || 'extension'}-v${res.version}.zip`;
    downloadBlob(res.zipBlob, filename);
    showToast(`Packaged ${filename} (${(res.zipBlob.size / 1024).toFixed(1)} kB)!`, 'ok');
  } catch (err) {
    showToast(`Packaging failed: ${(err as Error).message}`, 'error');
    console.error(err);
  }
}

async function handleExportFolder(): Promise<void> {
  await saveProject();
  try {
    const res = await compileExtensionProject(currentProject);
    showToast('Select a destination directory on your disk...', 'ok');
    const folderRes = await exportUnpackedToDirectory(res.files, currentProject.slug);
    currentProject.version = res.version;
    currentProject.lastContentHash = res.contentHash;
    $('versionIndicator').textContent = `v${res.version}`;
    renderProjectDropdown();
    await saveProject();
    if (activeEditorTab === 'manifest' || activeEditorTab === 'config') {
      renderCodeEditor();
    }
    showToast(`Exported unpacked extension to folder "${folderRes.folderName}" (v${res.version})! Click 'Extensions' to load it.`, 'ok');
  } catch (err) {
    if ((err as Error).name === 'AbortError') return;
    showToast(`Folder export notice: ${(err as Error).message}`, 'error');
  }
}

// ─── Live Test Runner & Structured Console ──────────────────────────────

async function runLiveTest(): Promise<void> {
  await flushPendingSave();
  const trigger = $select('runnerTriggerSelect').value;
  const customUserMessage = $input('runnerCustomMessage').value.trim() || undefined;
  const dryRun = Boolean($input('runnerDryRunToggle')?.checked);

  // Snapshot existing live override so Dry-Run never permanently overwrites the live extension
  const prevOverrideState = dryRun
    ? await chrome.storage.local.get('studioLiveOverride').catch(() => ({} as Record<string, unknown>))
    : null;
  const prevActiveOverride = activeStudioOverride;

  await applyLiveOverride(true);
  if (!dryRun) {
    activeStudioOverride = true;
    updateActiveOverrideButton();
  }

  $btn('btnRunLiveTest').disabled = true;
  runnerLogEntries.length = 0;
  renderRunnerLogs();
  appendRunnerLog({
    id: `log-${Date.now()}`,
    runId: 'test-run',
    timestamp: Date.now(),
    channel: 'step-start',
    title: dryRun
      ? `[DRY-RUN] Triggering safe mock run (${trigger}) — mutating Chrome API calls will be simulated...`
      : `Triggering live run (${trigger})...`,
  });

  try {
    const res = await chrome.runtime.sendMessage({
      type: 'studio-test-run',
      trigger,
      customUserMessage,
      dryRun,
    });

    const prefix = dryRun ? '[DRY-RUN] ' : '';
    if (res?.error) {
      appendRunnerLog({
        id: `log-${Date.now()}`,
        runId: 'test-run',
        timestamp: Date.now(),
        channel: 'error',
        title: `${prefix}Run Error: ${res.error}`,
      });
    } else {
      appendRunnerLog({
        id: `log-${Date.now()}`,
        runId: 'test-run',
        timestamp: Date.now(),
        channel: 'run-complete',
        step: res.steps || 1,
        title: `${prefix}Run complete (${res.status}) in ${res.steps || 1} steps: ${res.summary || ''}`,
        data: res,
      });
      if (res.tokens?.estimatedCost) {
        appendRunnerLog({
          id: `log-${Date.now()}`,
          runId: 'test-run',
          timestamp: Date.now(),
          channel: 'usage',
          title: `${prefix}Cost: $${res.tokens.estimatedCost.toFixed(4)} | Tokens: ${res.tokens.input} in / ${res.tokens.output} out`,
          data: res.tokens,
        });
      }
    }
  } catch (err) {
    appendRunnerLog({
      id: `log-${Date.now()}`,
      runId: 'test-run',
      timestamp: Date.now(),
      channel: 'error',
      title: `${dryRun ? '[DRY-RUN] ' : ''}Failed to execute: ${(err as Error).message}`,
    });
  } finally {
    if (dryRun) {
      if (prevOverrideState && 'studioLiveOverride' in prevOverrideState && prevOverrideState.studioLiveOverride !== undefined) {
        await chrome.storage.local.set({ studioLiveOverride: prevOverrideState.studioLiveOverride }).catch(() => {});
      } else {
        await chrome.storage.local.remove('studioLiveOverride').catch(() => {});
      }
      activeStudioOverride = prevActiveOverride;
      updateActiveOverrideButton();
      try {
        await chrome.runtime.sendMessage({ type: 'reschedule-alarm' });
      } catch {
        // Ignore
      }
    }
    const runBtn = $btn('btnRunLiveTest');
    runBtn.disabled = false;
    runBtn.textContent = $input('runnerDryRunToggle')?.checked ? 'Run Dry Test' : 'Run Live Test';
    updateLiveUiPreview();
  }
}

function matchesRunnerLogFilter(log: AgentLogEvent): boolean {
  const filterChannel = ($select('logFilterSelect')?.value || 'all') as string;
  const filterSearch = ($input('logSearchInput')?.value || '').toLowerCase().trim();
  if (filterChannel === 'error' && log.channel !== 'error') return false;
  if (filterChannel === 'tools' && log.channel !== 'tool-call' && log.channel !== 'tool-result') return false;
  if (filterChannel === 'steps' && log.channel !== 'step-start' && log.channel !== 'run-complete' && log.channel !== 'assistant') return false;
  if (filterSearch) {
    const matchTitle = (log.title || '').toLowerCase().includes(filterSearch);
    const matchBody = (log.body || '').toLowerCase().includes(filterSearch);
    const matchData = log.data ? JSON.stringify(log.data).toLowerCase().includes(filterSearch) : false;
    if (!matchTitle && !matchBody && !matchData) return false;
  }
  return true;
}

function appendRunnerLog(event: AgentLogEvent): void {
  runnerLogEntries.push(event);
  if (runnerLogEntries.length > 200) {
    runnerLogEntries.shift();
  }
  const consoleEl = $('runnerConsole');
  if (!consoleEl || !matchesRunnerLogFilter(event)) return;
  if (runnerLogEntries.length === 1 || consoleEl.firstElementChild?.classList.contains('log-card') !== true) {
    renderRunnerLogs();
    return;
  }
  consoleEl.appendChild(buildRunnerLogCard(event));
  while (consoleEl.childElementCount > 200) {
    consoleEl.firstElementChild?.remove();
  }
  consoleEl.scrollTop = consoleEl.scrollHeight;
}

function tryParseJson(str: unknown): unknown {
  if (typeof str !== 'string') return undefined;
  const trimmed = str.trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function buildJsonTreeElement(data: unknown, keyName?: string, depth = 0, defaultOpen = true): HTMLElement {
  if (typeof data === 'string') {
    const parsed = tryParseJson(data);
    if (parsed !== undefined && typeof parsed === 'object' && parsed !== null) {
      data = parsed;
    }
  }

  if (data === null || data === undefined) {
    const el = document.createElement('div');
    el.className = 'json-leaf';
    el.innerHTML = `${keyName ? `<span class="json-key">${escapeHtml(keyName)}: </span>` : ''}<span class="json-null">${data === null ? 'null' : 'undefined'}</span>`;
    return el;
  }

  if (typeof data === 'boolean') {
    const el = document.createElement('div');
    el.className = 'json-leaf';
    el.innerHTML = `${keyName ? `<span class="json-key">${escapeHtml(keyName)}: </span>` : ''}<span class="json-boolean">${data}</span>`;
    return el;
  }

  if (typeof data === 'number') {
    const el = document.createElement('div');
    el.className = 'json-leaf';
    el.innerHTML = `${keyName ? `<span class="json-key">${escapeHtml(keyName)}: </span>` : ''}<span class="json-number">${data}</span>`;
    return el;
  }

  if (typeof data === 'string') {
    const el = document.createElement('div');
    el.className = 'json-leaf';
    const isMultiLine = data.includes('\n');
    if (isMultiLine) {
      const details = document.createElement('details');
      details.className = 'json-node';
      details.innerHTML = `
        <summary class="json-summary">
          ${keyName ? `<span class="json-key">${escapeHtml(keyName)}: </span>` : ''}
          <span class="json-string">"${escapeHtml(data.slice(0, 45))}..." (${data.length} chars)</span>
        </summary>
        <pre style="margin: 4px 0 0 12px; font-size: 11px; white-space: pre-wrap; color: #86efac;">${escapeHtml(data)}</pre>
      `;
      return details;
    } else {
      el.innerHTML = `${keyName ? `<span class="json-key">${escapeHtml(keyName)}: </span>` : ''}<span class="json-string">"${escapeHtml(data)}"</span>`;
      return el;
    }
  }

  if (Array.isArray(data)) {
    const details = document.createElement('details');
    details.className = 'json-node';
    if (depth < 2 && defaultOpen) details.open = true;

    const count = data.length;
    const summary = document.createElement('summary');
    summary.className = 'json-summary';
    summary.innerHTML = `${keyName ? `<span class="json-key">${escapeHtml(keyName)}: </span>` : ''}<span>Array(${count})</span>`;
    details.appendChild(summary);

    const body = document.createElement('div');
    body.style.marginLeft = '12px';
    data.forEach((item, idx) => {
      body.appendChild(buildJsonTreeElement(item, `[${idx}]`, depth + 1, defaultOpen));
    });
    details.appendChild(body);
    return details;
  }

  if (typeof data === 'object') {
    const details = document.createElement('details');
    details.className = 'json-node';
    if (depth < 2 && defaultOpen) details.open = true;

    const keys = Object.keys(data as Record<string, unknown>);
    const summary = document.createElement('summary');
    summary.className = 'json-summary';
    summary.innerHTML = `${keyName ? `<span class="json-key">${escapeHtml(keyName)}: </span>` : ''}<span>{${keys.length} keys}</span>`;
    details.appendChild(summary);

    const body = document.createElement('div');
    body.style.marginLeft = '12px';
    for (const k of keys) {
      body.appendChild(buildJsonTreeElement((data as Record<string, unknown>)[k], k, depth + 1, defaultOpen));
    }
    details.appendChild(body);
    return details;
  }

  const fallback = document.createElement('div');
  fallback.className = 'json-leaf';
  fallback.textContent = String(data);
  return fallback;
}

function buildRunnerLogCard(log: AgentLogEvent): HTMLElement {
  const card = document.createElement('div');
  card.className = `log-card channel-${log.channel || 'step-start'}`;

  const header = document.createElement('div');
  header.className = 'log-card-header';

  const meta = document.createElement('div');
  meta.className = 'log-meta';

  const badge = document.createElement('span');
  badge.className = `log-badge badge-${log.channel || 'step-start'}`;
  badge.textContent = log.channel || 'LOG';
  meta.appendChild(badge);

  if (typeof log.title === 'string' && log.title.includes('[DRY-RUN]')) {
    const dryBadge = document.createElement('span');
    dryBadge.className = 'dry-run-badge';
    dryBadge.textContent = 'DRY-RUN';
    meta.appendChild(dryBadge);
  }

  if (log.step !== undefined) {
    const stepBadge = document.createElement('span');
    stepBadge.className = 'badge-tag';
    stepBadge.style.cssText = 'background: #27272a; color: #a1a1aa; font-size: 9.5px;';
    stepBadge.textContent = `Step ${log.step}`;
    meta.appendChild(stepBadge);
  }

  if (log.durationMs !== undefined) {
    const durBadge = document.createElement('span');
    durBadge.className = 'badge-tag';
    durBadge.style.cssText = 'background: #27272a; color: #a1a1aa; font-size: 9.5px;';
    durBadge.textContent = `${log.durationMs}ms`;
    meta.appendChild(durBadge);
  }

  const time = document.createElement('span');
  time.className = 'log-time';
  time.textContent = new Date(log.timestamp || Date.now()).toLocaleTimeString();
  meta.appendChild(time);

  header.appendChild(meta);

  const actions = document.createElement('div');
  actions.className = 'log-actions';

  const copyBtn = document.createElement('button');
  copyBtn.className = 'log-btn';
  copyBtn.title = 'Copy this log entry';
  copyBtn.textContent = 'Copy';
  copyBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const payload = {
      channel: log.channel,
      step: log.step,
      durationMs: log.durationMs,
      title: log.title,
      body: log.body,
      data: log.data,
    };
    navigator.clipboard.writeText(JSON.stringify(payload, null, 2)).then(() => {
      copyBtn.textContent = 'Copied!';
      setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
    });
  });
  actions.appendChild(copyBtn);

  if (log.channel === 'error' || (typeof log.title === 'string' && log.title.toLowerCase().includes('error'))) {
    const fixBtn = document.createElement('button');
    fixBtn.className = 'log-btn fix-chat';
    fixBtn.title = 'Fix this error in AI Refine Chat';
    fixBtn.textContent = 'Fix in Chat';
    fixBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openChatWithError(log);
    });
    actions.appendChild(fixBtn);
  }

  header.appendChild(actions);
  card.appendChild(header);

  const title = document.createElement('div');
  title.className = 'log-title';
  title.textContent = log.title || '';
  card.appendChild(title);

  if (log.body) {
    const parsedBody = tryParseJson(log.body);
    if (parsedBody && typeof parsedBody === 'object') {
      const tree = document.createElement('div');
      tree.className = 'json-tree';
      tree.appendChild(buildJsonTreeElement(parsedBody, undefined, 0, true));
      card.appendChild(tree);
    } else if (log.body.length > 200 || log.body.includes('\n')) {
      const bodyDetails = document.createElement('details');
      bodyDetails.className = 'json-node';
      bodyDetails.innerHTML = `
        <summary class="json-summary">Details (${log.body.length} chars)</summary>
        <pre style="margin: 4px 0 0; padding: 6px; background: #0d0d10; border-radius: 4px; font-size: 11px; white-space: pre-wrap; color: #cbd5e1;">${escapeHtml(log.body)}</pre>
      `;
      card.appendChild(bodyDetails);
    } else {
      const b = document.createElement('div');
      b.style.cssText = 'font-size: 11px; color: #a1a1aa; white-space: pre-wrap;';
      b.textContent = log.body;
      card.appendChild(b);
    }
  }

  if (log.data !== undefined && log.data !== null) {
    const tree = document.createElement('div');
    tree.className = 'json-tree';
    tree.appendChild(buildJsonTreeElement(log.data, undefined, 0, true));
    card.appendChild(tree);
  }

  return card;
}

function renderRunnerLogs(): void {
  const consoleEl = $('runnerConsole');
  if (!consoleEl) return;

  const filtered = runnerLogEntries.filter(matchesRunnerLogFilter);
  if (filtered.length === 0) {
    consoleEl.innerHTML = `<div style="color: #71717a; font-style: italic; padding: 12px;">${runnerLogEntries.length === 0 ? 'Live agent telemetry console ready. Click "Run Live Test" to simulate execution against real browser tabs & tools.' : 'No logs match current filter.'}</div>`;
    return;
  }

  consoleEl.innerHTML = '';
  for (const log of filtered) {
    consoleEl.appendChild(buildRunnerLogCard(log));
  }
}

function openChatWithError(log: AgentLogEvent): void {
  $('tabChat').click();
  const input = $textarea('chatInput');
  const errorMsg = log.body || (log.data ? JSON.stringify(log.data) : log.title);
  input.value = `I got this error during testing: "${log.title}". Details: ${errorMsg}. Please fix the prompt, handle the edge case, and adjust permissions if needed.`;
  input.focus();
}

// ─── AI Refinement Chat ────────────────────────────────────────────────

function renderChatMessages(): void {
  const list = $('chatMessagesList');
  if (!list) return;

  list.innerHTML = '';
  // Welcome bubble
  const welcome = document.createElement('div');
  welcome.className = 'chat-bubble assistant';
  welcome.innerHTML = `
    <div><strong>AI Extension Architect</strong> is ready to collaborate on <strong>${escapeHtml(currentProject.name)}</strong>.</div>
    <div>You can ask me to debug errors from the Test Runner, optimize prompt batching via <code>code_mode</code>, add UI components, or manage URL access.</div>
    <div style="font-size: 11px; color: var(--color-text-muted);">Try asking: <em>"I get a timeout error on tabs, please optimize with code_mode"</em> or <em>"Grant access to all URLs and add an undo toast"</em>.</div>
  `;
  list.appendChild(welcome);

  for (let i = 0; i < chatUiMessages.length; i++) {
    const msg = chatUiMessages[i];
    const bubble = document.createElement('div');
    bubble.className = `chat-bubble ${msg.role}`;

    const textDiv = document.createElement('div');
    textDiv.style.whiteSpace = 'pre-wrap';
    textDiv.textContent = msg.content;
    bubble.appendChild(textDiv);

    if (msg.appliedChange) {
      const applied = document.createElement('div');
      applied.className = 'chat-applied-badge';
      applied.innerHTML = `<span>✅ ${escapeHtml(msg.appliedChange.summary)}</span>`;

      const undoBtn = document.createElement('button');
      undoBtn.className = 'chip-btn';
      undoBtn.style.padding = '2px 6px';
      undoBtn.textContent = '↶ Undo';
      const snap = msg.appliedChange.undoSnapshot;
      undoBtn.addEventListener('click', () => {
        currentProject.prompt = snap.promptText;
        currentProject.permissions = snap.permissions;
        currentProject.host_permissions = snap.hostPermissions;
        currentProject.optional_permissions = snap.optionalPermissions;
        if (activeEditorTab === 'prompt') {
          $textarea('codeEditor').value = snap.promptText;
        }
        saveProject();
        updateLiveUiPreview();
        updateEditorStatus();
        renderHostPermissionsUI();
        updatePermissionsCheckboxes();
        undoBtn.disabled = true;
        undoBtn.textContent = 'Undone';
        showToast('Restored previous project state', 'ok');
      });
      applied.appendChild(undoBtn);
      bubble.appendChild(applied);
    }

    list.appendChild(bubble);
  }

  list.scrollTop = list.scrollHeight;
}

async function sendChatMessage(customText?: string): Promise<void> {
  const input = $textarea('chatInput');
  const userText = (customText || input.value).trim();
  if (!userText) return;

  const cfg = await getConfig();
  const modelId = $select('aiModelSelect').value;
  const creds = resolveAiCallCredentials(cfg, modelId);
  if (!creds) return;
  const { provider, apiKey } = creds;

  input.value = '';
  chatUiMessages.push({ role: 'user', content: userText });
  chatHistory.push({ role: 'user', content: userText });
  renderChatMessages();

  const progressEl = $('chatProgressText');
  progressEl.style.display = 'block';
  $btn('btnChatSend').disabled = true;

  // Gather recent test runner logs if enabled
  let logsContext = '';
  if ($input('chatIncludeLogs').checked && runnerLogEntries.length > 0) {
    logsContext = runnerLogEntries
      .slice(-15)
      .map((e) => `[${e.channel}] ${e.title} ${e.body || ''} ${e.data ? JSON.stringify(e.data) : ''}`)
      .join('\n');
  }

  try {
    const result = await chatRefineProjectWithAI({
      provider,
      modelId,
      apiKey,
      project: currentProject,
      chatHistory: chatHistory.slice(-6),
      userMessage: userText,
      recentLogsText: logsContext,
      onProgress: (status) => {
        progressEl.textContent = status;
      },
    });

    let appliedSummary = result.changeSummary;
    let undoSnapshot: EditorUndoSnapshot | undefined;

    const hasChanges = Boolean(
      result.updatedPromptMarkdown ||
      result.updatedPermissions ||
      result.updatedOptionalPermissions ||
      result.updatedHostPermissions
    );

    if (hasChanges) {
      undoSnapshot = {
        promptText: currentProject.prompt || '',
        permissions: [...(currentProject.permissions || ['storage', 'alarms'])],
        hostPermissions: [...(currentProject.host_permissions || ['<all_urls>'])],
        optionalPermissions: [...(currentProject.optional_permissions || [])],
        tab: activeEditorTab,
      };
      pushEditorUndoSnapshot();

      if (result.updatedPromptMarkdown) {
        currentProject.prompt = result.updatedPromptMarkdown;
        if (activeEditorTab === 'prompt') {
          $textarea('codeEditor').value = result.updatedPromptMarkdown;
        }
      }

      if (result.updatedPermissions || result.updatedOptionalPermissions) {
        const mergedReq = new Set([
          'storage',
          'alarms',
          ...(result.updatedPermissions ?? currentProject.permissions ?? []),
          ...(result.updatedOptionalPermissions ?? []),
        ]);
        currentProject.permissions = Array.from(mergedReq);
        currentProject.optional_permissions = (currentProject.optional_permissions || []).filter(
          (p) => !mergedReq.has(p) && isOptionalPermissionAllowed(p),
        );
        updatePermissionsCheckboxes();
      }

      if (result.updatedHostPermissions) {
        currentProject.host_permissions = result.updatedHostPermissions;
        renderHostPermissionsUI();
      }

      await saveProject();
      updateLiveUiPreview();
      updateEditorStatus();
      if (activeEditorTab === 'manifest') renderCodeEditor();
    }

    chatHistory.push({ role: 'assistant', content: result.reply });
    chatUiMessages.push({
      role: 'assistant',
      content: result.reply,
      appliedChange: hasChanges
        ? {
            summary: appliedSummary || 'Updated project configuration & prompt',
            undoSnapshot: undoSnapshot!,
          }
        : undefined,
    });
    renderChatMessages();
    showToast('AI response received', 'ok');
  } catch (err) {
    chatUiMessages.push({
      role: 'assistant',
      content: `❌ Error: ${(err as Error).message}`,
    });
    renderChatMessages();
    showToast(`AI chat failed: ${(err as Error).message}`, 'error');
  } finally {
    progressEl.style.display = 'none';
    $btn('btnChatSend').disabled = false;
  }
}

// ─── Intelligent UI Layout & Dynamic Components Suggester ──────────────

function generateUiSkeletonFromPromptAndConfig(project: ExtensionProjectData): {
  title: string;
  theme: string;
  layoutMode: string;
  themeConfig: { accentColor: string; cardOpacity?: number; blurPx?: number; borderRadiusPx?: number };
  components: any[];
} {
  const promptText = project.prompt || '';
  const descText = project.description || '';
  const fullText = `${project.name} ${descText} ${promptText}`.toLowerCase();

  // 1. Title: extract markdown # Heading if present, or use project.name
  let title = `${project.name} Dashboard`;
  const headingMatch = promptText.match(/^#\s+([^\n#]+)/m);
  if (headingMatch && headingMatch[1].trim()) {
    title = headingMatch[1].trim();
  }

  // 2. Subtitle / Summary text
  let summaryText = project.description || 'Autonomous browser agent dashboard';
  const introMatch = promptText.match(/^#\s+[^\n]+\n+([^\n#`]{10,200})/m);
  if (introMatch && introMatch[1].trim()) {
    summaryText = introMatch[1].trim();
  }

  // 3. Inferred capabilities
  const inf = inferPermissionsFromPrompt({
    prompt: promptText,
    description: descText,
    agentSettings: project.agentSettings,
    currentPermissions: project.permissions,
    currentHostPermissions: project.host_permissions,
  });
  const permsSet = new Set(inf.permissions);

  // 4. Determine Theme & Layout Mode
  let theme: 'compact' | 'dark' | 'warm-paper' | 'default' = 'compact';
  let layoutMode: 'bento-grid' | 'stack' | 'two-column' | 'tabbed' | 'chat-first' | 'compact-feed' = 'bento-grid';
  let accentColor = '#6366f1';
  const wantsSoftSurface =
    fullText.includes('glass') || fullText.includes('sleek') || fullText.includes('floating');

  if (wantsSoftSurface) {
    theme = 'default';
    accentColor = '#6366f1';
  } else if (fullText.includes('dark') || fullText.includes('cyber') || fullText.includes('dev') || fullText.includes('terminal')) {
    theme = 'dark';
    accentColor = '#38bdf8';
  } else if (fullText.includes('read') || fullText.includes('paper') || fullText.includes('editorial') || fullText.includes('article')) {
    theme = 'warm-paper';
    accentColor = '#d97706';
    layoutMode = 'two-column';
  } else if (fullText.includes('chat') || fullText.includes('assistant') || fullText.includes('dialog')) {
    theme = 'dark';
    layoutMode = 'chat-first';
    accentColor = '#a855f7';
  } else {
    theme = 'compact';
    accentColor = '#3b82f6';
  }

  const comps: any[] = [
    { type: 'header', text: title, subtitle: summaryText },
    { type: 'text', text: summaryText },
  ];

  // 5. High-signal Metrics tailored to domain
  if (permsSet.has('tabGroups')) {
    comps.push({
      type: 'metrics',
      metrics: [
        { label: 'Open Tabs', value: '16', subvalue: '2 windows' },
        { label: 'Active Groups', value: '3', subvalue: 'organized' },
        { label: 'Ungrouped', value: '4', subvalue: 'pending' },
      ],
    });
  } else if (permsSet.has('tabs')) {
    comps.push({
      type: 'metrics',
      metrics: [
        { label: 'Open Tabs', value: '—', subvalue: 'monitored' },
        { label: 'Flagged', value: '0', subvalue: 'active session' },
        { label: 'Status', value: 'Active', subvalue: 'watching tabs' },
      ],
    });
  } else if (permsSet.has('bookmarks')) {
    comps.push({
      type: 'metrics',
      metrics: [
        { label: 'Total Bookmarks', value: '142', subvalue: 'indexed' },
        { label: 'Folders', value: '8', subvalue: 'active' },
        { label: 'Cleaned', value: '0', subvalue: 'healthy' },
      ],
    });
  } else if (permsSet.has('history')) {
    comps.push({
      type: 'metrics',
      metrics: [
        { label: 'Visits Today', value: '38', subvalue: 'pages' },
        { label: 'Unique Domains', value: '12', subvalue: 'domains' },
        { label: 'Flagged', value: '0', subvalue: 'clean' },
      ],
    });
  } else if (permsSet.has('downloads')) {
    comps.push({
      type: 'metrics',
      metrics: [
        { label: 'Recent Files', value: '7', subvalue: 'last 24h' },
        { label: 'Organized', value: '5', subvalue: 'sorted' },
        { label: 'Storage', value: '120 MB', subvalue: 'managed' },
      ],
    });
  } else {
    comps.push({
      type: 'metrics',
      metrics: [
        { label: 'Agent Status', value: 'Ready', subvalue: 'idle' },
        { label: 'Schedule', value: `${project.alarmMinutes || 30}m`, subvalue: 'interval' },
      ],
    });
  }

  // 6. Action Commands (Primary and Secondary buttons)
  const cmdMatches = Array.from(promptText.matchAll(/command['"]?\s*:\s*['"]([a-zA-Z0-9_-]+)['"]/g)).map((m) => m[1]);
  const uniqueCommands = Array.from(new Set(cmdMatches));

  if (uniqueCommands.length > 0) {
    const primaryCmd = uniqueCommands[0];
    const btnLabel = primaryCmd
      .replace(/[_-]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
    comps.push({
      type: 'button',
      id: `btn_${primaryCmd}`,
      text: `${btnLabel} Now`,
      intent: 'primary',
      action: 'trigger-run',
      payload: { command: primaryCmd },
    });
    if (uniqueCommands.length > 1) {
      for (const secCmd of uniqueCommands.slice(1, 3)) {
        const secLabel = secCmd
          .replace(/[_-]+/g, ' ')
          .replace(/\b\w/g, (c) => c.toUpperCase());
        comps.push({
          type: 'button',
          id: `btn_${secCmd}`,
          text: secLabel,
          intent: secCmd.includes('undo') ? 'warning' : 'info',
          action: 'trigger-run',
          payload: { command: secCmd },
        });
      }
    }
  } else {
    if (permsSet.has('tabGroups')) {
      comps.push({
        type: 'button',
        id: 'btn_sort_tabs',
        text: 'Sort & Organize Tabs Now',
        intent: 'primary',
        action: 'trigger-run',
        payload: { command: 'sort_tabs' },
      });
    } else if (permsSet.has('bookmarks')) {
      comps.push({
        type: 'button',
        id: 'btn_audit_bookmarks',
        text: 'Audit & Clean Bookmarks Now',
        intent: 'primary',
        action: 'trigger-run',
        payload: { command: 'audit_bookmarks' },
      });
    } else {
      comps.push({
        type: 'button',
        id: 'btn_run_agent',
        text: `Run ${project.name} Now`,
        intent: 'primary',
        action: 'trigger-run',
        payload: { command: 'run' },
      });
    }
  }

  // 7. Interactive agentSettings controls (from config.json)
  if (project.agentSettings && project.agentSettings.length > 0) {
    const baseKey =
      (project.agentSettings[0] as any).storageKey ||
      `${(project.slug || 'agent').replace(/-/g, '_')}_settings`;
    for (const field of project.agentSettings.slice(0, 4)) {
      const fieldStorageKey = `${baseKey}_${field.id}`;
      if (field.type === 'boolean') {
        comps.push({
          type: 'switch',
          id: field.id,
          text: field.label || field.id,
          ...(field.hint ? { subtitle: field.hint } : {}),
          storageKey: fieldStorageKey,
          checked: field.default ?? true,
        });
      } else if (field.type === 'select' && field.options && field.options.length > 0) {
        comps.push({
          type: 'select',
          id: field.id,
          text: field.label || field.id,
          storageKey: fieldStorageKey,
          ...(field.default !== undefined ? { defaultValue: field.default } : {}),
          options: field.options.map((opt: any) => typeof opt === 'string' ? { label: opt, value: opt } : opt),
        });
      }
    }
  }

  // 8. Workflow Run Progress
  let steps = ['Scan browser state', 'Evaluate prompt criteria', 'Execute agent actions'];
  if (permsSet.has('tabGroups')) {
    steps = ['Scan open tabs & window context', 'Classify tabs into research topics', 'Apply tab groups safely'];
  } else if (permsSet.has('tabs')) {
    steps = ['Inspect open tabs & recent events', 'Evaluate prompt rules & thresholds', 'Apply tab actions & notify'];
  } else if (permsSet.has('bookmarks')) {
    steps = ['Scan bookmark tree & URLs', 'Detect broken links & duplicates', 'Reorganize folders'];
  } else if (permsSet.has('history')) {
    steps = ['Search browsing history visits', 'Cluster domain topics & frequency', 'Generate activity insights'];
  }
  comps.push({
    type: 'run-progress',
    id: 'run_progress',
    steps,
  });

  // 9. Mutating tools -> action-history
  if (
    permsSet.has('tabGroups') ||
    permsSet.has('tabs') ||
    permsSet.has('bookmarks') ||
    permsSet.has('downloads') ||
    permsSet.has('browsingData') ||
    promptText.includes('action_history') ||
    promptText.includes('action_toast')
  ) {
    comps.push({
      type: 'action-history',
      id: 'recent_actions',
      text: 'Recent Actions & Undo',
      limit: 15,
      showUndoAll: true,
      undoAllLabel: 'Undo Last Action',
    });
  }

  return {
    title,
    theme,
    layoutMode,
    themeConfig: {
      accentColor,
      cardOpacity: wantsSoftSurface ? 0.85 : 0.95,
      blurPx: wantsSoftSurface ? 16 : 8,
      borderRadiusPx: 10,
    },
    components: comps,
  };
}

function suggestUiLayoutAndComponents(): void {
  const skel = generateUiSkeletonFromPromptAndConfig(currentProject);

  mutatePromptUiBlock((ui) => {
    ui.title = skel.title;
    ui.theme = skel.theme;
    ui.layoutMode = skel.layoutMode;
    ui.themeConfig = {
      ...(ui.themeConfig || {}),
      ...skel.themeConfig,
    };
    ui.components = skel.components;
    ui.layout = skel.components;
  });

  if ($select('uiThemeSelect')) $select('uiThemeSelect').value = skel.theme;
  if ($select('uiLayoutModeSelect')) $select('uiLayoutModeSelect').value = skel.layoutMode;
  if ($input('uiAccentColorInput')) $input('uiAccentColorInput').value = skel.themeConfig.accentColor;
  if ($input('uiTitleInput')) $input('uiTitleInput').value = skel.title;

  // Ensure showAgentUI is enabled so the generated dashboard is visible in popup
  if (!currentProject.uiConfig) {
    currentProject.uiConfig = {};
  }
  currentProject.uiConfig.showAgentUI = true;
  const showUiCheckbox = $('uiShowAgentUI') as HTMLInputElement | null;
  if (showUiCheckbox) showUiCheckbox.checked = true;

  saveProject();
  showToast(`Synthesized UI skeleton tailored to prompt & settings!`, 'ok');
}

async function handleAiUiSkeleton(): Promise<void> {
  const cfg = await getConfig();
  const modelId = $select('aiModelSelect').value;
  const creds = resolveAiCallCredentials(cfg, modelId);
  if (!creds) return;
  const { provider, apiKey } = creds;

  showToast('Synthesizing bespoke UI skeleton with AI...', 'ok');
  try {
    const res = await generateUiSkeletonWithAI({
      provider,
      modelId,
      apiKey,
      projectName: currentProject.name,
      projectDescription: currentProject.description,
      promptText: currentProject.prompt || '',
      permissions: [...(currentProject.permissions || []), ...(currentProject.optional_permissions || [])],
      agentSettings: currentProject.agentSettings,
      currentTheme: $select('uiThemeSelect')?.value || 'compact',
    });

    const normalizedTheme = normalizeThemeName(res.theme || 'compact');
    mutatePromptUiBlock((ui) => {
      ui.title = res.title || `${currentProject.name} Dashboard`;
      ui.theme = normalizedTheme;
      ui.layoutMode = res.layoutMode || 'bento-grid';
      ui.themeConfig = {
        ...(ui.themeConfig || {}),
        accentColor: res.accentColor || '#6366f1',
      };
      ui.components = res.components;
      ui.layout = res.components;
    });

    if ($select('uiThemeSelect')) $select('uiThemeSelect').value = normalizedTheme;
    if ($select('uiLayoutModeSelect')) $select('uiLayoutModeSelect').value = res.layoutMode;
    if ($input('uiAccentColorInput')) $input('uiAccentColorInput').value = res.accentColor;
    if ($input('uiTitleInput')) $input('uiTitleInput').value = res.title;

    if (!currentProject.uiConfig) {
      currentProject.uiConfig = {};
    }
    currentProject.uiConfig.showAgentUI = true;
    const showUiCheckbox = $('uiShowAgentUI') as HTMLInputElement | null;
    if (showUiCheckbox) showUiCheckbox.checked = true;

    await saveProject();
    showToast(`AI UI Generated: ${res.summary || 'Custom layout applied'}`, 'ok');
  } catch (err) {
    showToast(`AI UI generation failed: ${(err as Error).message}`, 'error');
  }
}

// ─── Event Listeners ───────────────────────────────────────────────────

function setupEventListeners(): void {
  // Project selection & new project & template cloning
  $('projectSelect').addEventListener('change', (e) => {
    const selVal = (e.target as HTMLSelectElement).value;
    if (selVal.startsWith('template:')) {
      const tplSlug = selVal.replace('template:', '');
      const base = ALL_STARTER_TEMPLATES.find((x) => x.slug === tplSlug) || STARTER_PROJECTS[0];
      const newP: ExtensionProjectData = {
        id: `project-${Date.now().toString(36)}`,
        name: base.name,
        slug: base.slug,
        version: '1.0.0',
        description: base.description,
        prompt: base.prompt,
        alarmMinutes: base.alarmMinutes ?? 30,
        permissions: [...(base.permissions || ['storage', 'alarms'])],
        optional_permissions: [...(base.optional_permissions || [])],
        host_permissions: [...(base.host_permissions || ['<all_urls>'])],
        commands: base.commands ? JSON.parse(JSON.stringify(base.commands)) : undefined,
        omnibox: base.omnibox ? JSON.parse(JSON.stringify(base.omnibox)) : undefined,
        agentSettings: base.agentSettings ? JSON.parse(JSON.stringify(base.agentSettings)) : undefined,
        iconBrief: base.iconBrief ? JSON.parse(JSON.stringify(base.iconBrief)) : { symbol: 'spark', colors: ['#6366f1', '#a855f7'] },
        uiConfig: base.uiConfig ? JSON.parse(JSON.stringify(base.uiConfig)) : undefined,
      };
      slugManuallyEdited = false;
      projects.push(newP);
      renderProjectDropdown();
      loadProjectIntoUI(newP);
      saveProject();
      showToast(`Loaded template "${base.name}"`, 'ok');
      return;
    }

    const p = projects.find((x) => x.id === selVal);
    if (p) loadProjectIntoUI(p);
  });

  const createNewProjectRecord = (opts?: { name?: string; description?: string }): ExtensionProjectData => {
    const cleanName = opts?.name?.trim() || 'New Custom Agent';
    const cleanDesc =
      opts?.description?.trim() || 'An autonomous Chrome extension designed with Prompt in a Box.';
    const cleanSlug = slugify(cleanName);
    const id = `project-${Date.now().toString(36)}`;
    const newP: ExtensionProjectData = {
      id,
      name: cleanName,
      slug: cleanSlug,
      version: '1.0.0',
      description: cleanDesc,
      prompt: `# ${cleanName}\n\n\`\`\`ui\n{\n  "title": "${cleanName} Dashboard",\n  "theme": "compact",\n  "components": [\n    { "type": "header", "text": "${cleanName}" },\n    { "type": "button", "id": "btn_go", "text": "Run", "intent": "info", "action": "trigger-run" }\n  ]\n}\n\`\`\`\n\n${cleanDesc}\n`,
      alarmMinutes: 30,
      permissions: ['storage', 'alarms', 'tabs'],
      optional_permissions: [],
      host_permissions: ['<all_urls>'],
      iconBrief: { symbol: 'spark', colors: ['#6366f1', '#a855f7'] },
    };
    slugManuallyEdited = false;
    projects.push(newP);
    renderProjectDropdown();
    loadProjectIntoUI(newP);
    void saveProject();
    return newP;
  };

  const newProjectDialog = $('newProjectDialog') as HTMLDialogElement | null;
  const openNewProjectDialog = () => {
    if (!newProjectDialog || typeof newProjectDialog.showModal !== 'function') {
      const created = createNewProjectRecord();
      $input('extNameInput').focus();
      $input('extNameInput').select();
      showToast(`Created "${created.name}"`, 'ok');
      return;
    }
    voiceManager.stopAll();
    const descInput = $textarea('newProjectDescInput');
    const nameInput = $input('newProjectNameInput');
    if (descInput) descInput.value = '';
    if (nameInput) nameInput.value = '';
    if (!newProjectDialog.open) {
      newProjectDialog.showModal();
    }
    descInput?.focus();
  };

  $('btnNewProject').addEventListener('click', openNewProjectDialog);
  $('btnNewProjectHeader')?.addEventListener('click', openNewProjectDialog);

  if (newProjectDialog) {
    newProjectDialog.addEventListener('close', () => {
      voiceManager.stopAll();
    });
    $('btnNewProjectClose')?.addEventListener('click', () => newProjectDialog.close());
    $('btnNewProjectCancel')?.addEventListener('click', () => newProjectDialog.close());

    newProjectDialog.querySelectorAll<HTMLButtonElement>('[data-new-idea]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const idea = chip.getAttribute('data-new-idea') || '';
        const descInput = $textarea('newProjectDescInput');
        if (descInput) {
          descInput.value = idea;
          descInput.focus();
        }
      });
    });

    const handleNewProjectBlank = () => {
      voiceManager.stopAll();
      const name = $input('newProjectNameInput')?.value.trim();
      const desc = $textarea('newProjectDescInput')?.value.trim();
      createNewProjectRecord({ name, description: desc });
      newProjectDialog.close();
      $textarea('codeEditor')?.focus();
      showToast('Created new blank extension project', 'ok');
    };

    const handleNewProjectGenerate = () => {
      voiceManager.stopAll();
      const descInput = $textarea('newProjectDescInput');
      const desc = descInput?.value.trim() || '';
      const name = $input('newProjectNameInput')?.value.trim() || '';
      if (!desc) {
        descInput?.focus();
        showToast('Describe your extension idea (or click Start Blank)', 'error');
        return;
      }
      createNewProjectRecord({
        name: name || 'New AI Extension',
        description: desc,
      });
      newProjectDialog.close();
      $textarea('aiPromptInput').value = desc;
      void handleAiGenerate();
    };

    $('btnNewProjectBlank')?.addEventListener('click', handleNewProjectBlank);
    $('btnNewProjectCreate')?.addEventListener('click', handleNewProjectGenerate);
    $textarea('newProjectDescInput')?.addEventListener('keydown', (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        handleNewProjectGenerate();
      }
    });
  }

  // Web Speech voice dictation bindings
  const voiceBindings: Array<[string, string, string]> = [
    ['btnNewProjectVoice', 'newProjectDescInput', 'newProjectVoiceStatus'],
    ['btnAiPromptVoice', 'aiPromptInput', 'aiPromptVoiceStatus'],
    ['btnChatVoice', 'chatInput', 'chatVoiceStatus'],
  ];
  for (const [btnId, inputId, statusId] of voiceBindings) {
    const button = $(btnId) as HTMLButtonElement | null;
    const textarea = $(inputId) as HTMLTextAreaElement | null;
    if (!button || !textarea) continue;
    voiceManager.bind({
      button,
      textarea,
      statusEl: $(statusId),
      onError: (msg) => showToast(msg, 'error'),
    });
  }

  $('btnDeleteProject').addEventListener('click', async () => {
    if (projects.length <= 1) {
      showToast('Cannot delete the only remaining project', 'error');
      return;
    }
    const confirmed = confirm(`Are you sure you want to delete "${currentProject.name}"?`);
    if (!confirmed) return;

    const doomedId = currentProject.id;
    const overrideCheck = await chrome.storage.local.get('studioLiveOverride');
    const liveOv = overrideCheck.studioLiveOverride as { projectId?: string } | undefined;
    if (liveOv?.projectId === doomedId || activeStudioOverride) {
      await chrome.storage.local.remove('studioLiveOverride');
      await chrome.runtime.sendMessage({ type: 'reschedule-alarm' }).catch(() => {});
      activeStudioOverride = false;
    }

    projects = projects.filter((p) => p.id !== doomedId);
    currentProject = projects[0];
    await chrome.storage.local.set({ studioProjects: projects, activeStudioProjectId: currentProject.id });
    renderProjectDropdown();
    loadProjectIntoUI(currentProject);
    showToast('Project deleted', 'ok');
  });

  // Editor Undo / Redo buttons
  $('btnEditorUndo').addEventListener('click', performEditorUndo);
  $('btnEditorRedo').addEventListener('click', performEditorRedo);

  // Keyboard shortcuts for Editor Undo / Redo
  $textarea('codeEditor').addEventListener('keydown', (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'z') {
      e.preventDefault();
      if (e.shiftKey) {
        performEditorRedo();
      } else {
        performEditorUndo();
      }
    } else if ((e.metaKey || e.ctrlKey) && e.key === 'y') {
      e.preventDefault();
      performEditorRedo();
    }
  });

  // Website & URL Access (host_permissions) listeners
  $('checkAllUrls').addEventListener('change', () => {
    const isChecked = $input('checkAllUrls').checked;
    let list = currentProject.host_permissions ? [...currentProject.host_permissions] : [];
    if (isChecked && !list.includes('<all_urls>')) {
      list.unshift('<all_urls>');
    } else if (!isChecked) {
      list = list.filter((p) => p !== '<all_urls>');
    }
    currentProject.host_permissions = list;
    saveProject();
    renderHostPermissionsUI();
    if (activeEditorTab === 'manifest') renderCodeEditor();
  });

  $('btnAddHostPattern').addEventListener('click', () => {
    const inp = $input('hostPatternInput');
    const pat = inp.value.trim();
    if (!pat) return;
    let list = currentProject.host_permissions ? [...currentProject.host_permissions] : [];
    if (!list.includes(pat)) {
      list.push(pat);
      currentProject.host_permissions = list;
      saveProject();
      renderHostPermissionsUI();
      if (activeEditorTab === 'manifest') renderCodeEditor();
      showToast(`Added URL access pattern: ${pat}`, 'ok');
    }
    inp.value = '';
  });

  $input('hostPatternInput').addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      $('btnAddHostPattern').click();
    }
  });

  document.querySelectorAll('[data-host-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = btn.getAttribute('data-host-preset');
      if (!preset) return;
      let list = currentProject.host_permissions ? [...currentProject.host_permissions] : [];
      if (!list.includes(preset)) {
        list.push(preset);
        currentProject.host_permissions = list;
        saveProject();
        renderHostPermissionsUI();
        if (activeEditorTab === 'manifest') renderCodeEditor();
        showToast(`Added preset pattern: ${preset}`, 'ok');
      }
    });
  });

  // Top header buttons
  $('btnActivateLive').addEventListener('click', toggleLiveOverride);
  $('btnExportFolder').addEventListener('click', handleExportFolder);
  $('btnCompileZip').addEventListener('click', handleCompileZip);
  $('btnOpenExtensions').addEventListener('click', () => {
    chrome.tabs.create({ url: 'chrome://extensions' });
  });

  // Extension Name and Slug inputs (live sync & auto-slug generation)
  $input('extSlugInput').addEventListener('input', () => {
    slugManuallyEdited = true;
    currentProject.slug = $input('extSlugInput').value.trim() || 'untitled-extension';
    updateChromePreviewHeader();
    saveProject();
    if (activeEditorTab === 'manifest') renderCodeEditor();
  });

  $input('extNameInput').addEventListener('input', () => {
    const rawVal = $input('extNameInput').value;
    currentProject.name = rawVal.trim() || 'Untitled Extension';
    if (!slugManuallyEdited) {
      const slugVal = slugify(currentProject.name);
      $input('extSlugInput').value = slugVal;
      currentProject.slug = slugVal;
    }
    updateChromePreviewHeader();
    const activeOpt = $select('projectSelect').querySelector<HTMLOptionElement>(`option[value="${currentProject.id}"]`);
    if (activeOpt) {
      activeOpt.textContent = `${currentProject.name} (v${currentProject.version || '1.0.0'})`;
    }
    if ($('chatActiveProjectName')) {
      $('chatActiveProjectName').textContent = currentProject.name;
    }
    if (!uiTitleManuallyEdited) {
      if (!nameUndoTimer) {
        pushEditorUndoSnapshot();
      } else {
        clearTimeout(nameUndoTimer);
      }
      nameUndoTimer = setTimeout(() => {
        nameUndoTimer = null;
      }, 600);

      if ($input('uiTitleInput')) {
        $input('uiTitleInput').value = `${currentProject.name} Dashboard`;
      }
      mutatePromptUiBlock(
        (ui) => {
          ui.title = `${currentProject.name} Dashboard`;
        },
        { recordUndo: false }
      );
    } else {
      saveProject();
    }
    if (activeEditorTab === 'manifest' || activeEditorTab === 'config') renderCodeEditor();
  });

  // Metadata & Icon & UI inputs change listeners
  const metaInputs = [
    'extAlarmInput',
    'extDescInput',
    'iconColor1',
    'iconColor2',
    'iconSymbolSelect',
    'iconArtStyleSelect',
    'iconStyleInput',
    'iconClipSquircle',
    'iconCustomModelInput',
    'checkIncludeStudio',
    'checkLockProvider',
    'uiShowAgentUI',
    'uiShowPopupHeader',
    'uiShowStatusCard',
    'uiShowViewSwitcher',
    'uiShowCosts',
    'uiShowHistory',
    'uiAllowSidePanel',
    'uiAllowArtifacts',
    'uiShowScheduleSummary',
  ];
  for (const id of metaInputs) {
    const el = $(id);
    if (!el) continue;
    const debouncedIconIds = new Set(['extDescInput', 'iconStyleInput', 'iconColor1', 'iconColor2']);
    const eventName = el.tagName === 'SELECT' || (el as HTMLInputElement).type === 'checkbox' || (el as HTMLInputElement).type === 'color' ? 'change' : 'input';
    el.addEventListener(eventName, () => {
      saveProject();
      if (debouncedIconIds.has(id)) {
        scheduleRenderIcons(200);
      } else {
        renderIcons();
      }
      if (activeEditorTab === 'config') renderCodeEditor();
    });
  }

  // Icon LLM model selector
  $('iconModelSelect').addEventListener('change', () => {
    const isCustom = $select('iconModelSelect').value === 'custom';
    $('iconCustomModelRow').style.display = isCustom ? 'block' : 'none';
    saveProject();
  });

  // AI Icon Generation button
  $('btnGenerateAiIcon').addEventListener('click', handleGenerateAiIcon);

  // Upload Custom Icon Image
  $('btnUploadIcon').addEventListener('click', () => {
    $('iconUploadInput').click();
  });

  $('iconUploadInput').addEventListener('change', (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = reader.result as string;
      currentProject.iconBrief = {
        ...currentProject.iconBrief,
        customImageDataUrl: dataUrl,
        mode: 'upload',
      };
      $('iconModeBadge').textContent = 'Uploaded Image';
      $('btnResetVectorIcon').style.display = 'inline-flex';
      renderIcons();
      await saveProject();
      showToast('Custom icon image uploaded!', 'ok');
    };
    reader.readAsDataURL(file);
  });

  // Reset Icon to Procedural Vector
  $('btnResetVectorIcon').addEventListener('click', async () => {
    if (currentProject.iconBrief) {
      currentProject.iconBrief.mode = 'vector';
      delete currentProject.iconBrief.customImageDataUrl;
    }
    $('iconModeBadge').textContent = 'Vector Glyph';
    $('btnResetVectorIcon').style.display = 'none';
    renderIcons();
    await saveProject();
    showToast('Reset icon to procedural vector glyph', 'ok');
  });

  // Visual Dashboard UI Configurator toolbar
  $('uiThemeSelect').addEventListener('change', () => {
    const theme = $select('uiThemeSelect').value;
    mutatePromptUiBlock((ui) => {
      ui.theme = theme;
    });
  });

  $('uiLayoutModeSelect').addEventListener('change', () => {
    const layout = $select('uiLayoutModeSelect').value;
    mutatePromptUiBlock((ui) => {
      ui.layoutMode = layout;
    });
  });

  $('uiTitleInput').addEventListener('input', () => {
    uiTitleManuallyEdited = true;
    const title = $input('uiTitleInput').value.trim();
    if (!titleUndoTimer) {
      pushEditorUndoSnapshot();
    } else {
      clearTimeout(titleUndoTimer);
    }
    titleUndoTimer = setTimeout(() => {
      titleUndoTimer = null;
    }, 600);
    mutatePromptUiBlock(
      (ui) => {
        ui.title = title;
      },
      { recordUndo: false }
    );
  });

  $('uiAccentColorInput').addEventListener('change', () => {
    const accent = $input('uiAccentColorInput').value;
    mutatePromptUiBlock((ui) => {
      ui.themeConfig = ui.themeConfig || {};
      ui.themeConfig.accentColor = accent;
    });
  });

  $('btnAiStyleUi').addEventListener('click', async () => {
    const cfg = await getConfig();
    const modelId = $select('aiModelSelect').value;
    const creds = resolveAiCallCredentials(cfg, modelId);
    if (!creds) return;
    const { provider, apiKey } = creds;
    const notes = $input('uiThemeInspirationInput').value.trim();
    showToast('Consulting AI designer for theme...', 'ok');
    try {
      const style = await generateThemeStyleWithAI({
        provider,
        modelId,
        apiKey,
        projectName: currentProject.name,
        projectDescription: currentProject.description,
        inspirationNotes: notes,
      });

      mutatePromptUiBlock((ui) => {
        ui.theme = style.theme;
        ui.themeConfig = {
          ...(ui.themeConfig || {}),
          accentColor: style.accentColor,
          backgroundGradient: style.backgroundGradient,
          blurPx: style.blurPx,
          cardOpacity: style.cardOpacity,
          borderRadiusPx: style.borderRadiusPx,
          customCss: style.customCss,
        };
      });

      $select('uiThemeSelect').value = style.theme;
      if (style.accentColor && $input('uiAccentColorInput')) {
        $input('uiAccentColorInput').value = style.accentColor;
      }
      showToast(`Styled: ${style.themeSummary || style.theme}`, 'ok');
    } catch (err) {
      showToast(`Style UI failed: ${(err as Error).message}`, 'error');
    }
  });

  $('btnSuggestUiLayout').addEventListener('click', () => {
    suggestUiLayoutAndComponents();
  });

  $('btnAiUiSkeleton')?.addEventListener('click', () => {
    handleAiUiSkeleton();
  });

  $('btnInferPermissions')?.addEventListener('click', () => {
    updatePermissionInferenceUI(true);
  });

  $('btnApplyInferredPerms')?.addEventListener('click', () => {
    updatePermissionInferenceUI(true);
  });

  $('btnInferPermsSnippet')?.addEventListener('click', () => {
    updatePermissionInferenceUI(true);
  });

  $('permSyncStatus')?.addEventListener('click', () => {
    updatePermissionInferenceUI(true);
  });
  $('permSyncStatus')?.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      updatePermissionInferenceUI(true);
    }
  });

  const addCompButtons = document.querySelectorAll('[data-add-ui-comp]');
  addCompButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const compType = btn.getAttribute('data-add-ui-comp');
      if (!compType) return;
      mutatePromptUiBlock((ui) => {
        switch (compType) {
          case 'select':
            ui.components.push({
              type: 'select',
              id: `select_${Date.now().toString(36)}`,
              text: 'Filter Category',
              storageKey: 'selected_category',
              options: [
                { label: 'All Items', value: 'all' },
                { label: 'Active', value: 'active' },
                { label: 'Archived', value: 'archived' },
              ],
            });
            break;
          case 'switch':
            ui.components.push({
              type: 'switch',
              id: `switch_${Date.now().toString(36)}`,
              text: 'Autonomous Sync',
              subtitle: 'Automatically run on periodic alarms',
              storageKey: 'auto_sync_enabled',
            });
            break;
          case 'radio':
            ui.components.push({
              type: 'radio',
              id: `radio_${Date.now().toString(36)}`,
              text: 'Grouping Priority',
              storageKey: 'group_priority',
              options: [
                { label: 'Domain', value: 'domain' },
                { label: 'Topic', value: 'topic' },
              ],
            });
            break;
          case 'checkbox':
            ui.components.push({
              type: 'checkbox',
              id: `check_${Date.now().toString(36)}`,
              text: 'Notify on completed run',
              storageKey: 'notify_on_complete',
            });
            break;
          case 'textarea':
            ui.components.push({
              type: 'textarea',
              id: `textarea_${Date.now().toString(36)}`,
              text: 'Custom Guidelines',
              storageKey: 'user_instructions',
              placeholder: 'Enter custom rules for agent execution...',
            });
            break;
          case 'password':
            ui.components.push({
              type: 'password',
              id: `secret_${Date.now().toString(36)}`,
              text: 'Secret Access Token',
              storageKey: 'user_secret_token',
              placeholder: 'Enter secret token...',
            });
            break;
          case 'date-time':
            ui.components.push({
              type: 'date-time',
              id: `datetime_${Date.now().toString(36)}`,
              text: 'Target Execution Time',
              storageKey: 'target_datetime',
            });
            break;
          case 'file':
            ui.components.push({
              type: 'file',
              id: `file_${Date.now().toString(36)}`,
              text: 'Attach Reference Spec',
              storageKey: 'attached_doc',
            });
            break;
          case 'slider':
            ui.components.push({
              type: 'slider',
              id: `slider_${Date.now().toString(36)}`,
              text: 'Batch Size Limit',
              storageKey: 'batch_limit',
              min: 5,
              max: 50,
              step: 5,
              defaultValue: 20,
            });
            break;
          case 'chat':
            ui.components.push({
              type: 'chat',
              id: 'agent_chat',
              title: 'Talk to Extension Agent',
              storageKey: 'chat_history',
              placeholder: 'Ask agent to inspect tabs or run a task...',
            });
            break;
          case 'task-list':
            ui.components.push({
              type: 'task-list',
              id: `tasks_${Date.now().toString(36)}`,
              text: 'Action Queue',
              storageKey: 'action_queue',
              tasks: [
                { id: '1', text: 'Inspect active tab', done: false },
                { id: '2', text: 'Process background items', done: true },
              ],
            });
            break;
          case 'summary':
            ui.components.push({
              type: 'summary',
              id: `summary_${Date.now().toString(36)}`,
              title: 'Execution Summary',
              text: 'All operations executed successfully. 0 errors detected.',
              intent: 'success',
            });
            break;
          case 'button':
            ui.components.push({
              type: 'button',
              id: `btn_action_${Date.now().toString(36)}`,
              text: 'Run Operation',
              intent: 'info',
              action: 'trigger-run',
            });
            break;
          case 'action-history':
            ui.components.push({
              type: 'action-history',
              id: 'recent_actions',
              text: 'Action History & Undo',
              limit: 15,
              showUndoAll: true,
              undoAllLabel: 'Undo Last Action',
            });
            break;
          case 'card':
            ui.components.push({
              type: 'card',
              id: `card_${Date.now().toString(36)}`,
              title: 'Status Overview',
              subtitle: 'System Health',
              text: 'Autonomous agent is idle and waiting for schedule trigger.',
            });
            break;
          case 'carousel':
            ui.components.push({
              type: 'carousel',
              id: `carousel_${Date.now().toString(36)}`,
              slides: [
                { title: 'Window 1', text: '8 active tabs' },
                { title: 'Window 2', text: '4 active tabs' },
              ],
            });
            break;
          case 'metrics':
            ui.components.push({
              type: 'metrics',
              metrics: [{ label: 'Active Items', value: '12', subvalue: 'healthy' }],
            });
            break;
          case 'table':
            ui.components.push({
              type: 'table',
              columns: [
                { key: 'name', label: 'Item Name' },
                { key: 'status', label: 'Status' },
              ],
              rows: [
                { name: 'Alpha Task', status: 'Running' },
                { name: 'Beta Task', status: 'Idle' },
              ],
            });
            break;
          case 'dialog':
            ui.components.push({
              type: 'dialog',
              id: `dialog_${Date.now().toString(36)}`,
              text: 'Review Action',
              dialogTitle: 'Confirm Operation',
              dialogContent: 'Are you sure you want to execute batch processing?',
            });
            break;
          case 'menu':
            ui.components.push({
              type: 'menu',
              id: `menu_${Date.now().toString(36)}`,
              text: 'Quick Commands',
              menuItems: [
                { label: 'Run Diagnostic', action: 'trigger-run' },
                { label: 'Clear History', action: 'trigger-run' },
              ],
            });
            break;
          case 'alert':
            ui.components.push({
              type: 'alert',
              intent: 'info',
              text: 'System is ready and operational.',
            });
            break;
          case 'icon':
            ui.components.push({
              type: 'icon',
              icon: 'spark',
              text: 'Autonomous AI Assistant',
            });
            break;
          case 'list':
            ui.components.push({
              type: 'list',
              items: [
                { title: 'First Task', subtitle: 'Completed 2m ago' },
                { title: 'Second Task', subtitle: 'Pending approval' },
              ],
            });
            break;
          case 'key-value':
            ui.components.push({
              type: 'key-value',
              items: [
                { key: 'Environment', value: 'Chrome MV3' },
                { key: 'Auto-Run', value: 'Enabled' },
              ],
            });
            break;
          case 'progress':
          case 'run-progress':
            ui.components.push({
              type: 'run-progress',
              title: 'Live Agent Execution',
              subtitle: 'Follow live progress steps in real time',
              steps: ['1. Context', '2. AI Thinking', '3. Action'],
            });
            break;
          case 'console':
            ui.components.push({
              type: 'console',
            });
            break;
        }
      });
      showToast(`Added ${compType} component to UI block`, 'ok');
    });
  });

  // Code editor tabs
  const tabs = document.querySelectorAll('.editor-tab');
  const activateEditorTab = (t: Element) => {
    tabs.forEach((x) => {
      x.classList.remove('active');
      x.setAttribute('aria-selected', 'false');
    });
    t.classList.add('active');
    t.setAttribute('aria-selected', 'true');
    activeEditorTab = t.getAttribute('data-tab') as any;
    renderCodeEditor();
  };
  tabs.forEach((t) => {
    t.addEventListener('click', () => activateEditorTab(t));
    t.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent;
      if (ke.key === 'Enter' || ke.key === ' ') {
        ke.preventDefault();
        activateEditorTab(t);
      }
    });
  });

  // Code editor typing (debounced undo snapshots + manifest metadata sync)
  $textarea('codeEditor').addEventListener('input', () => {
    if (editorUndoTimer) clearTimeout(editorUndoTimer);
    editorUndoTimer = setTimeout(() => {
      editorUndoTimer = null;
      pushEditorUndoSnapshot();
    }, 500);
    if (activeEditorTab === 'prompt') {
      currentProject.prompt = $textarea('codeEditor').value;
      scheduleLiveUiPreview();
    } else if (activeEditorTab === 'manifest') {
      try {
        const parsed = JSON.parse($textarea('codeEditor').value);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          if (typeof parsed.name === 'string' && parsed.name.trim()) {
            currentProject.name = parsed.name;
            $input('extNameInput').value = parsed.name;
          }
          if (typeof parsed.description === 'string') {
            currentProject.description = parsed.description;
            $textarea('extDescInput').value = parsed.description;
          }
          if (typeof parsed.version === 'string' && parsed.version.trim()) {
            currentProject.version = parsed.version.trim();
            $('versionIndicator').textContent = `v${currentProject.version}`;
          }
          if (Array.isArray(parsed.permissions)) {
            currentProject.permissions = parsed.permissions;
          }
          if (Array.isArray(parsed.optional_permissions)) {
            currentProject.optional_permissions = parsed.optional_permissions;
          }
          if (Array.isArray(parsed.host_permissions)) {
            currentProject.host_permissions = parsed.host_permissions;
            renderHostPermissionsUI();
          }
          if (parsed.commands && typeof parsed.commands === 'object') {
            currentProject.commands = parsed.commands;
          }
          if (parsed.omnibox && typeof parsed.omnibox === 'object') {
            currentProject.omnibox = parsed.omnibox;
          }
          updatePermissionsCheckboxes();
        }
      } catch {
        // Inline JSON validation status is shown via updateEditorStatus()
      }
    } else if (activeEditorTab === 'config') {
      try {
        const parsed = JSON.parse($textarea('codeEditor').value);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          if (
            typeof parsed.schedule?.defaultAlarmMinutes === 'number' &&
            Number.isFinite(parsed.schedule.defaultAlarmMinutes)
          ) {
            currentProject.alarmMinutes = Math.max(0, parsed.schedule.defaultAlarmMinutes);
            $input('extAlarmInput').value = String(currentProject.alarmMinutes);
          }
          if (typeof parsed.providers?.lockProvider === 'boolean') {
            const lockProvider: boolean = parsed.providers.lockProvider;
            currentProject.lockProvider = lockProvider;
            $input('checkLockProvider').checked = lockProvider;
          }
          if (typeof parsed.providers?.default === 'string') {
            currentProject.defaultProvider = parsed.providers.default;
          }
          if (typeof parsed.models?.default === 'string') {
            currentProject.defaultModel = parsed.models.default;
          }
          if (typeof parsed.models?.lockModel === 'boolean') {
            currentProject.lockModel = parsed.models.lockModel;
          }
          if (parsed.ui && typeof parsed.ui === 'object') {
            const uiMap: Array<[string, string]> = [
              ['showAgentUI', 'uiShowAgentUI'],
              ['showPopupHeader', 'uiShowPopupHeader'],
              ['showStatusCard', 'uiShowStatusCard'],
              ['showViewSwitcher', 'uiShowViewSwitcher'],
              ['showCosts', 'uiShowCosts'],
              ['showHistory', 'uiShowHistory'],
              ['allowSidePanel', 'uiAllowSidePanel'],
              ['allowArtifacts', 'uiAllowArtifacts'],
              ['showScheduleSummary', 'uiShowScheduleSummary'],
            ];
            currentProject.uiConfig = { ...(currentProject.uiConfig || {}) };
            for (const [key, domId] of uiMap) {
              if (typeof parsed.ui[key] === 'boolean') {
                currentProject.uiConfig[key] = parsed.ui[key];
                const cb = $(domId) as HTMLInputElement | null;
                if (cb) cb.checked = parsed.ui[key];
              }
            }
            if (typeof parsed.ui.showAgentUI === 'boolean') {
              currentProject.uiConfig.showAuditUI = parsed.ui.showAgentUI;
            }
            if (typeof parsed.ui.showStudio === 'boolean') {
              const includeStudio: boolean = parsed.ui.showStudio;
              currentProject.includeStudio = includeStudio;
              $input('checkIncludeStudio').checked = includeStudio;
            }
          }
          if (Array.isArray(parsed.agentSettings)) {
            currentProject.agentSettings = parsed.agentSettings;
          }
        }
      } catch {
        // Inline JSON validation status is shown via updateEditorStatus()
      }
    }
    updateEditorStatus();
    scheduleSaveProject();
  });

  window.addEventListener('beforeunload', () => {
    void flushPendingSave();
  });

  // Snippet buttons (toolbar + Insert popover)
  const snippetButtons = document.querySelectorAll('[data-snippet]');
  snippetButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const snip = btn.getAttribute('data-snippet');
      if (snip) insertSnippet(snip);
    });
  });

  // Right pane 3-subview switch
  const switchRightSubview = (view: 'preview' | 'runner' | 'chat') => {
    const tabMap = {
      preview: $('tabPreview'),
      runner: $('tabRunner'),
      chat: $('tabChat'),
    };
    (['preview', 'runner', 'chat'] as const).forEach((k) => {
      const active = k === view;
      tabMap[k].classList.toggle('active', active);
      tabMap[k].setAttribute('aria-selected', active ? 'true' : 'false');
    });
    $('previewContainer').style.display = view === 'preview' ? 'flex' : 'none';
    const stageActions = $('previewStageActions');
    if (stageActions) {
      stageActions.style.display = view === 'preview' ? 'flex' : 'none';
    }
    $('runnerContainer').style.display = view === 'runner' ? 'flex' : 'none';
    $('chatContainer').style.display = view === 'chat' ? 'flex' : 'none';
    if (view === 'chat') {
      renderChatMessages();
    }
  };

  $('tabPreview').addEventListener('click', () => switchRightSubview('preview'));
  $('tabRunner').addEventListener('click', () => switchRightSubview('runner'));
  $('tabChat').addEventListener('click', () => switchRightSubview('chat'));
  (
    [
      ['tabPreview', 'preview'],
      ['tabRunner', 'runner'],
      ['tabChat', 'chat'],
    ] as const
  ).forEach(([id, view]) => {
    $(id).addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        switchRightSubview(view);
      }
    });
  });

  // Log Toolbar Controls
  $('logFilterSelect').addEventListener('change', renderRunnerLogs);
  $('logSearchInput').addEventListener('input', renderRunnerLogs);

  $('btnExpandAllLogs').addEventListener('click', () => {
    const details = $('runnerConsole').querySelectorAll<HTMLDetailsElement>('details.json-node');
    details.forEach((d) => { d.open = true; });
  });

  $('btnCollapseAllLogs').addEventListener('click', () => {
    const details = $('runnerConsole').querySelectorAll<HTMLDetailsElement>('details.json-node');
    details.forEach((d) => { d.open = false; });
  });

  $('btnCopyAllLogs').addEventListener('click', () => {
    const formatted = runnerLogEntries.map((e) => {
      let str = `[${e.channel || 'log'}] ${e.title || ''}`;
      if (e.body) str += `\n${e.body}`;
      if (e.data) str += `\n${JSON.stringify(e.data, null, 2)}`;
      return str;
    }).join('\n\n---\n\n');
    navigator.clipboard.writeText(formatted || 'No logs').then(() => {
      showToast(`Copied ${runnerLogEntries.length} log entries to clipboard!`, 'ok');
    });
  });

  $('btnClearLogs').addEventListener('click', () => {
    runnerLogEntries.length = 0;
    renderRunnerLogs();
    showToast('Cleared logs', 'ok');
  });

  // AI Refine Chat Controls
  $('btnChatSend').addEventListener('click', () => sendChatMessage());

  $textarea('chatInput').addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendChatMessage();
    }
  });

  $('btnClearChat').addEventListener('click', () => {
    chatHistory.length = 0;
    chatUiMessages.length = 0;
    renderChatMessages();
    showToast('Chat history cleared', 'ok');
  });

  document.querySelectorAll('[data-chat-suggest]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const suggest = btn.getAttribute('data-chat-suggest');
      if (suggest) {
        sendChatMessage(suggest);
      }
    });
  });

  // AI Generator and Refine in Left Pane
  $('btnAiGenerate').addEventListener('click', handleAiGenerate);
  $('btnAiRefine').addEventListener('click', handleAiRefine);

  // Live test runner
  $('btnRunLiveTest').addEventListener('click', runLiveTest);

  const dryRunToggle = $input('runnerDryRunToggle');
  if (dryRunToggle) {
    const syncDryRunUi = () => {
      const isDry = Boolean(dryRunToggle.checked);
      const dryBadge = $('runnerDryRunBadge');
      if (dryBadge) dryBadge.style.display = isDry ? 'inline-flex' : 'none';
      const runBtnEl = $btn('btnRunLiveTest');
      if (runBtnEl && !runBtnEl.disabled) {
        runBtnEl.textContent = isDry ? 'Run Dry-Run Test' : 'Run Live Test';
      }
    };
    dryRunToggle.addEventListener('change', syncDryRunUi);
    syncDryRunUi();
  }

  // Listen for agent logs broadcast from background
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'agent-log' && msg.event) {
      appendRunnerLog(msg.event);
    }
  });
}

function showToast(msg: string, type: 'ok' | 'error' = 'ok'): void {
  const t = $('toast');
  t.textContent = msg;
  t.className = `toast show ${type}`;
  if (toastTimer) {
    clearTimeout(toastTimer);
  }
  toastTimer = setTimeout(() => {
    t.className = 'toast';
    toastTimer = null;
  }, 3500);
}

// ─── Entry Point ───────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {
  initStudio().catch((err) => {
    console.error('Studio initialization error:', err);
  });
});
