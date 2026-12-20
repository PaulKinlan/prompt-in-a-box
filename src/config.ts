/**
 * Extension configuration.
 *
 * Precedence:
 *   1. Static policy locks in `config.json` (plus Studio live override only when `ui.showStudio === true`)
 *   2. `chrome.storage.local` (user-provided via options / onboarding, constrained by allowed lists)
 *   3. `config.json` defaults (with legacy fallback to manifest's `prompt_in_a_box` block)
 *   4. Hardcoded fallbacks (`DEFAULT_STATIC_CONFIG` / `PROVIDER_DEFAULTS`)
 *
 * API keys are stored *per provider*, not as a single field, so the
 * user can have keys for multiple providers and switch without losing
 * any of them. Only the key for the currently-selected provider is
 * used at run time.
 */

export type Provider = 'anthropic' | 'google' | 'openai';

export interface AgentSettingOption {
  label: string;
  value: string;
}

export interface AgentSettingField {
  id: string;
  label: string;
  hint?: string;
  description?: string;
  type: 'boolean' | 'select';
  default: boolean | string;
  options?: AgentSettingOption[];
}

export interface AgentSettingsConfig {
  storageKey: string;
  title?: string;
  fields: AgentSettingField[];
}

export interface UIConfig {
  // Global / Cross-surface
  showCosts: boolean;
  showTokenUsage: boolean;
  showToolCallDetails: boolean;
  showHistory: boolean;
  showVersionBadge: boolean;
  showPolicyBadge: boolean;
  showStudio: boolean;

  // Popup
  showAgentUI: boolean;
  showAuditUI: boolean;
  showPopupHeader: boolean;
  showViewSwitcher: boolean;
  showStatusCard: boolean;
  showKeyStatusBadge: boolean;
  showScheduleSummary: boolean;
  showRecentArtifacts: boolean;
  showPopupFooter: boolean;
  allowSettingsAccess: boolean;
  allowSidePanel: boolean;

  // Side Panel
  showSidePanelHeader: boolean;
  showSidePanelStatusBar: boolean;
  showActivityDrawer: boolean;
  showRecentRuns: boolean;
  autoRunOnSidePanelOpen: boolean;

  // Options — Settings
  showOnboardingBanner: boolean;
  showProviderSelector: boolean;
  showApiKeyInput: boolean;
  showModelSelector: boolean;
  showProviderTools: boolean;
  showPermissionsManager: boolean;
  showSchedule: boolean;
  allowTestConnection: boolean;
  allowManualRun: boolean;

  // Options — Audit & History
  showAuditLog: boolean;
  showAuditStats: boolean;
  showAuditFilters: boolean;
  allowExportAudit: boolean;
  allowClearAudit: boolean;

  // Artifacts
  allowArtifacts: boolean;
  showArtifactStats: boolean;
  showArtifactFilters: boolean;
  allowCopyArtifact: boolean;
  allowDownloadArtifact: boolean;
  allowDeleteArtifacts: boolean;
}

export const DEFAULT_UI_CONFIG: UIConfig = {
  // Global / Cross-surface
  showCosts: true,
  showTokenUsage: true,
  showToolCallDetails: true,
  showHistory: true,
  showVersionBadge: true,
  showPolicyBadge: true,
  showStudio: false,

  // Popup
  showAgentUI: true,
  showAuditUI: true,
  showPopupHeader: true,
  showViewSwitcher: true,
  showStatusCard: true,
  showKeyStatusBadge: true,
  showScheduleSummary: true,
  showRecentArtifacts: true,
  showPopupFooter: true,
  allowSettingsAccess: true,
  allowSidePanel: true,

  // Side Panel
  showSidePanelHeader: true,
  showSidePanelStatusBar: true,
  showActivityDrawer: true,
  showRecentRuns: true,
  autoRunOnSidePanelOpen: false,

  // Options — Settings
  showOnboardingBanner: true,
  showProviderSelector: true,
  showApiKeyInput: true,
  showModelSelector: true,
  showProviderTools: true,
  showPermissionsManager: true,
  showSchedule: true,
  allowTestConnection: true,
  allowManualRun: true,

  // Options — Audit & History
  showAuditLog: true,
  showAuditStats: true,
  showAuditFilters: true,
  allowExportAudit: true,
  allowClearAudit: true,

  // Artifacts
  allowArtifacts: true,
  showArtifactStats: true,
  showArtifactFilters: true,
  allowCopyArtifact: true,
  allowDownloadArtifact: true,
  allowDeleteArtifacts: true,
};

export interface ExtensionConfig {
  version?: string;
  prompt?: string;
  pack_hash?: string;
  showAgentUI?: boolean;
  showAuditUI?: boolean;
  providers?: {
    allowed?: Provider[];
    default?: Provider;
    lockProvider?: boolean;
  };
  models?: {
    default?: string;
    lockModel?: boolean;
    allowCustomModelInput?: boolean;
    allowed?: Partial<Record<Provider, string[]>>;
  };
  schedule?: {
    defaultAlarmMinutes?: number;
    lockSchedule?: boolean;
  };
  providerTools?: {
    disabledByDefault?: string[];
    lockProviderTools?: boolean;
  };
  permissions?: {
    allowed?: string[];
    blocked?: string[];
  };
  ui?: Partial<UIConfig>;
  themeConfig?: Record<string, unknown>;
  agentSettings?: AgentSettingsConfig | null;
  features?: {
    showAgentUI?: boolean;
    showAuditUI?: boolean;
    showProviderSelector?: boolean;
    showModelSelector?: boolean;
    showProviderTools?: boolean;
    showPermissionsManager?: boolean;
    showSchedule?: boolean;
    showAuditLog?: boolean;
    allowExportAudit?: boolean;
    allowClearAudit?: boolean;
    allowSidePanel?: boolean;
    allowArtifacts?: boolean;
    allowManualRun?: boolean;
  };
}

export type StaticConfig = ExtensionConfig;

export interface Config {
  provider: Provider;
  model: string;
  alarmMinutes: number;
  /** Per-provider API keys. Only the selected provider's key is used at run time. */
  keys: Record<Provider, string>;
  /** Whether the user has completed the onboarding flow. */
  onboarded: boolean;
  /**
   * Names of provider-native tools (web_search, web_fetch, google_search,
   * code_execution, url_context) the user has turned off. Empty = all on.
   * Applies across providers — a name in this list is excluded from any
   * provider that exposes a tool by that name.
   */
  disabledProviderTools: string[];
  /** Fine-grained UI visibility settings. */
  ui: UIConfig;
  /** Optional custom theme tokens from config.json. */
  themeConfig?: Record<string, unknown>;
  /** Optional custom agent setting definitions from config.json. */
  agentSettings?: AgentSettingsConfig | null;
}

/**
 * Curated model IDs surfaced in the options-page model picker and default
 * static configuration, newest / most capable first.
 */
export const PROVIDER_MODELS: Record<Provider, string[]> = {
  anthropic: [
    'claude-sonnet-5-5',
    'claude-opus-5-5',
    'claude-fable-5-2',
    'claude-haiku-5-5',
    'claude-fable-5-1',
    'claude-fable-5',
    'claude-opus-5',
    'claude-sonnet-5',
    'claude-opus-4-8',
    'claude-opus-4-7',
    'claude-sonnet-4-6',
    'claude-haiku-4-5',
  ],
  google: [
    'gemini-4-hydrogen',
    'gemini-4-neon',
    'gemini-4-carbon',
    'gemini-4-argon',
    'gemini-3.8-flash',
    'gemini-3.7-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-pro-preview',
    'gemini-3.1-flash-lite',
  ],
  openai: [
    'gpt-6.2-sol',
    'gpt-6.2-astra',
    'gpt-6.1-sol',
    'gpt-6.1-terra',
    'gpt-6-astra',
    'gpt-6-sol',
    'gpt-6-luna',
    'gpt-5.6-sol',
    'gpt-5.6-terra',
    'gpt-5.6-luna',
    'gpt-5.6',
    'gpt-5.5',
    'gpt-5.5-pro',
    'gpt-5.4',
    'gpt-5.4-pro',
    'gpt-5.4-mini',
    'gpt-5.4-nano',
    'gpt-5.3-codex',
    'o3',
    'o4-mini',
  ],
};

export const DEFAULT_STATIC_CONFIG: Required<Omit<ExtensionConfig, 'agentSettings' | 'permissions' | 'prompt' | 'pack_hash' | 'showAgentUI' | 'showAuditUI' | 'themeConfig'>> & {
  agentSettings: AgentSettingsConfig | null;
  themeConfig?: Record<string, unknown>;
  permissions?: {
    allowed?: string[];
    blocked?: string[];
  };
  prompt?: string;
  pack_hash?: string;
  showAgentUI?: boolean;
  showAuditUI?: boolean;
} = {
  version: typeof chrome !== 'undefined' && chrome.runtime?.getManifest ? chrome.runtime.getManifest().version : '0.7.0',
  prompt: 'prompt.md',
  pack_hash: '',
  providers: {
    allowed: ['anthropic', 'google', 'openai'],
    default: 'google',
    lockProvider: false,
  },
  models: {
    default: 'gemini-4-hydrogen',
    lockModel: false,
    allowCustomModelInput: true,
    allowed: PROVIDER_MODELS,
  },
  schedule: {
    defaultAlarmMinutes: 30,
    lockSchedule: false,
  },
  providerTools: {
    disabledByDefault: [],
    lockProviderTools: false,
  },
  permissions: {
    allowed: undefined,
    blocked: [],
  },
  ui: DEFAULT_UI_CONFIG,
  agentSettings: null,
  features: {
    showAgentUI: true,
    showAuditUI: true,
    showProviderSelector: true,
    showModelSelector: true,
    showProviderTools: true,
    showPermissionsManager: true,
    showSchedule: true,
    showAuditLog: true,
    allowExportAudit: true,
    allowClearAudit: true,
    allowSidePanel: true,
    allowArtifacts: true,
    allowManualRun: true,
  },
};

let cachedStaticConfig: ExtensionConfig | null = null;
let inflightStaticConfig: Promise<ExtensionConfig> | null = null;

export function resetStaticConfigCache(): void {
  cachedStaticConfig = null;
  inflightStaticConfig = null;
}

export async function getExtensionConfig(): Promise<ExtensionConfig> {
  if (cachedStaticConfig) return cachedStaticConfig;
  if (inflightStaticConfig) return inflightStaticConfig;

  inflightStaticConfig = (async () => {
    let loadedOk = false;
    try {
      const url = chrome.runtime.getURL('config.json');
      const isNodeNonHttp =
        typeof process !== 'undefined' &&
        Boolean(process.versions?.node) &&
        !/^https?:/i.test(url);
      if (!isNodeNonHttp) {
        const res = await fetch(url);
        if (res.ok) {
          const data = (await res.json()) as ExtensionConfig;
          const featureKeys = [
            'showAgentUI',
            'showAuditUI',
            'showProviderSelector',
            'showModelSelector',
            'showProviderTools',
            'showPermissionsManager',
            'showSchedule',
            'showAuditLog',
            'allowExportAudit',
            'allowClearAudit',
            'allowSidePanel',
            'allowArtifacts',
            'allowManualRun',
          ] as const;

          const rawUi = data.ui || {};
          const rawFeatures = data.features || {};
          const resolvedFeatures: Record<string, boolean> = {};

          for (const k of featureKeys) {
            if (rawUi[k] === false || rawFeatures[k] === false) {
              resolvedFeatures[k] = false;
            } else if (rawUi[k] !== undefined) {
              resolvedFeatures[k] = Boolean(rawUi[k]);
            } else if (rawFeatures[k] !== undefined) {
              resolvedFeatures[k] = Boolean(rawFeatures[k]);
            } else {
              resolvedFeatures[k] = DEFAULT_UI_CONFIG[k];
            }
          }

          const hasExplicitAuditUI =
            data.showAuditUI !== undefined ||
            rawUi.showAuditUI !== undefined ||
            rawFeatures.showAuditUI !== undefined;
          if (data.showAuditUI === false || rawUi.showAuditUI === false || rawFeatures.showAuditUI === false) {
            resolvedFeatures.showAuditUI = false;
          } else if (data.showAuditUI !== undefined) {
            resolvedFeatures.showAuditUI = Boolean(data.showAuditUI);
          }

          const hasExplicitAgentUI =
            data.showAgentUI !== undefined ||
            rawUi.showAgentUI !== undefined ||
            rawFeatures.showAgentUI !== undefined;
          if (data.showAgentUI === false || rawUi.showAgentUI === false || rawFeatures.showAgentUI === false) {
            resolvedFeatures.showAgentUI = false;
          } else if (data.showAgentUI !== undefined) {
            resolvedFeatures.showAgentUI = Boolean(data.showAgentUI);
          } else if (!hasExplicitAgentUI && hasExplicitAuditUI) {
            resolvedFeatures.showAgentUI = resolvedFeatures.showAuditUI;
          }

          cachedStaticConfig = {
            ...DEFAULT_STATIC_CONFIG,
            ...data,
            prompt: data.prompt ?? DEFAULT_STATIC_CONFIG.prompt,
            pack_hash: data.pack_hash ?? '',
            providers: { ...DEFAULT_STATIC_CONFIG.providers, ...(data.providers || {}) },
            models: {
              ...DEFAULT_STATIC_CONFIG.models,
              ...(data.models || {}),
              allowed: {
                ...DEFAULT_STATIC_CONFIG.models.allowed,
                ...((data.models && data.models.allowed) || {}),
              },
            },
            schedule: { ...DEFAULT_STATIC_CONFIG.schedule, ...(data.schedule || {}) },
            providerTools: {
              ...DEFAULT_STATIC_CONFIG.providerTools,
              ...(data.providerTools || {}),
            },
            ui: {
              ...DEFAULT_UI_CONFIG,
              ...rawUi,
              ...resolvedFeatures,
            },
            agentSettings: data.agentSettings ?? null,
            features: {
              ...DEFAULT_STATIC_CONFIG.features,
              ...rawFeatures,
              ...resolvedFeatures,
            },
          };
          loadedOk = true;
          return cachedStaticConfig;
        }
      }
    } catch (err) {
      console.warn('[config] Failed to load config.json, checking legacy manifest fallback:', err);
    }

    // Legacy fallback: check manifest.prompt_in_a_box if config.json is missing or failed
    try {
      const manifest = typeof chrome !== 'undefined' && chrome.runtime?.getManifest
        ? (chrome.runtime.getManifest() as chrome.runtime.Manifest & {
            prompt_in_a_box?: {
              prompt?: string;
              pack_hash?: string;
              alarm_minutes?: number;
              default_provider?: Provider;
              default_model?: string;
            };
          })
        : null;
      const legacy = manifest?.prompt_in_a_box;
      if (legacy) {
        const legacyCfg: ExtensionConfig = {
          ...DEFAULT_STATIC_CONFIG,
          prompt: legacy.prompt || 'prompt.md',
          pack_hash: legacy.pack_hash || '',
          providers: {
            ...DEFAULT_STATIC_CONFIG.providers,
            default: legacy.default_provider || DEFAULT_STATIC_CONFIG.providers.default,
          },
          models: {
            ...DEFAULT_STATIC_CONFIG.models,
            default: legacy.default_model || DEFAULT_STATIC_CONFIG.models.default,
          },
          schedule: {
            ...DEFAULT_STATIC_CONFIG.schedule,
            defaultAlarmMinutes: typeof legacy.alarm_minutes === 'number'
              ? legacy.alarm_minutes
              : DEFAULT_STATIC_CONFIG.schedule.defaultAlarmMinutes,
          },
        };
        if (loadedOk) cachedStaticConfig = legacyCfg;
        return legacyCfg;
      }
    } catch (err) {
      console.warn('[config] Failed to read manifest legacy fallback:', err);
    }

    return DEFAULT_STATIC_CONFIG;
  })().finally(() => {
    inflightStaticConfig = null;
  });

  return inflightStaticConfig;
}

export const getStaticConfig = getExtensionConfig;

export function isPolicyLocked(policy: StaticConfig): boolean {
  if (policy.providers?.lockProvider) return true;
  if (policy.providers?.allowed && policy.providers.allowed.length < 3) return true;
  if (policy.models?.lockModel) return true;
  if (policy.models?.allowCustomModelInput === false) return true;
  if (policy.schedule?.lockSchedule) return true;
  if (policy.providerTools?.lockProviderTools) return true;
  return false;
}

/**
 * Recommended defaults per provider.
 */
export const PROVIDER_DEFAULTS: Record<Provider, { model: string; hint: string }> = {
  anthropic: {
    model: 'claude-sonnet-5-5',
    hint: 'Get a key at https://console.anthropic.com/ (format: sk-ant-…)',
  },
  google: {
    model: 'gemini-4-hydrogen',
    hint: 'Get a key at https://aistudio.google.com/ (use GOOGLE_GENERATIVE_AI_API_KEY-style key)',
  },
  openai: {
    model: 'gpt-6.2-sol',
    hint: 'Get a key at https://platform.openai.com/api-keys (format: sk-…)',
  },
};

export const PROVIDER_LABELS: Record<Provider, string> = {
  anthropic: 'Anthropic (Claude)',
  google: 'Google (Gemini)',
  openai: 'OpenAI (GPT)',
};

/**
 * Endpoints each provider talks to. Used by:
 *   - the options page, to show the user where their key will be sent
 *   - optional CSP tightening (future: per-provider narrowed connect-src)
 *
 * The manifest ships with all three in `connect-src` so the user can
 * switch providers without editing the manifest.
 */
export const PROVIDER_ENDPOINTS: Record<Provider, string> = {
  anthropic: 'https://api.anthropic.com',
  google: 'https://generativelanguage.googleapis.com',
  openai: 'https://api.openai.com',
};

interface ManifestExtras {
  default_provider?: Provider;
  default_model?: string;
  alarm_minutes?: number;
}

const FALLBACKS: Omit<Config, 'keys' | 'ui' | 'agentSettings'> = {
  provider: 'google',
  model: 'gemini-4-hydrogen',
  alarmMinutes: 30,
  onboarded: false,
  disabledProviderTools: [],
};

export interface StudioLiveOverride {
  enabled: boolean;
  projectId: string;
  name: string;
  version: string;
  prompt: string;
  config?: Partial<StaticConfig>;
  manifest?: Record<string, unknown>;
  updatedAt: number;
}

export async function getConfig(): Promise<Config> {
  const manifest = chrome.runtime.getManifest() as chrome.runtime.Manifest & {
    prompt_in_a_box?: ManifestExtras;
  };
  const m = manifest.prompt_in_a_box ?? {};
  const baseStaticCfg = await getStaticConfig();

  const storageKeys = [
    'provider',
    'model',
    'alarmMinutes',
    'keys',
    'onboarded',
    'disabledProviderTools',
    ...(baseStaticCfg.ui?.showStudio === true ? ['studioLiveOverride'] : []),
  ];
  const stored = await chrome.storage.local.get(storageKeys);

  let staticCfg: StaticConfig = baseStaticCfg;
  if (baseStaticCfg.ui?.showStudio === true) {
    const liveOverride = stored.studioLiveOverride as StudioLiveOverride | undefined;
    if (liveOverride?.enabled && liveOverride.config) {
      const ov = liveOverride.config;
      staticCfg = {
        ...baseStaticCfg,
        ...ov,
        providers: { ...(baseStaticCfg.providers || {}), ...(ov.providers || {}) },
        models: {
          ...(baseStaticCfg.models || {}),
          ...(ov.models || {}),
          allowed: {
            ...(baseStaticCfg.models?.allowed || {}),
            ...(ov.models?.allowed || {}),
          },
        },
        schedule: { ...(baseStaticCfg.schedule || {}), ...(ov.schedule || {}) },
        providerTools: { ...(baseStaticCfg.providerTools || {}), ...(ov.providerTools || {}) },
        ui: { ...(baseStaticCfg.ui || {}), ...(ov.ui || {}) },
        features: { ...(baseStaticCfg.features || {}), ...(ov.features || {}) },
      };
    }
  }

  // Determine allowed providers from static configuration.
  const allowedProviders = (staticCfg.providers?.allowed && staticCfg.providers.allowed.length > 0)
    ? staticCfg.providers.allowed
    : (['anthropic', 'google', 'openai'] as Provider[]);

  let provider: Provider;
  if (staticCfg.providers?.lockProvider) {
    provider = (staticCfg.providers.default && allowedProviders.includes(staticCfg.providers.default))
      ? staticCfg.providers.default
      : allowedProviders[0];
  } else {
    const candidate = (stored.provider as Provider) ?? staticCfg.providers?.default ?? m.default_provider ?? FALLBACKS.provider;
    provider = allowedProviders.includes(candidate) ? candidate : allowedProviders[0];
  }

  // Determine allowed models for the active provider without sending another provider's default model ID.
  const providerModels = staticCfg.models?.allowed?.[provider] ?? PROVIDER_MODELS[provider] ?? [PROVIDER_DEFAULTS[provider].model];
  const staticDefaultModel = staticCfg.models?.default || m.default_model;
  const staticDefaultMatchesProvider =
    Boolean(staticDefaultModel) &&
    (provider === (staticCfg.providers?.default ?? m.default_provider ?? FALLBACKS.provider) ||
      providerModels.includes(staticDefaultModel!));
  const defaultModel = staticDefaultMatchesProvider
    ? staticDefaultModel!
    : (providerModels[0] || PROVIDER_DEFAULTS[provider].model);

  let model: string;
  if (staticCfg.models?.lockModel) {
    model = staticDefaultMatchesProvider ? staticDefaultModel! : defaultModel;
  } else if (staticCfg.models?.allowCustomModelInput === false) {
    const candidate = (stored.model as string) ?? defaultModel;
    model = providerModels.includes(candidate) ? candidate : providerModels[0];
  } else {
    model = (stored.model as string) ?? defaultModel;
  }

  const rawAlarm = stored.alarmMinutes;
  const parsedAlarm = typeof rawAlarm === 'number'
    ? rawAlarm
    : typeof rawAlarm === 'string' && rawAlarm.trim() !== ''
      ? Number(rawAlarm)
      : NaN;
  const alarmMinutes = staticCfg.schedule?.lockSchedule
    ? (staticCfg.schedule.defaultAlarmMinutes ?? 30)
    : (!Number.isNaN(parsedAlarm) && parsedAlarm >= 0
        ? parsedAlarm
        : ((staticCfg.schedule?.defaultAlarmMinutes ?? m.alarm_minutes ?? FALLBACKS.alarmMinutes) as number));

  const disabledProviderTools = staticCfg.providerTools?.lockProviderTools
    ? (staticCfg.providerTools.disabledByDefault ?? [])
    : ((stored.disabledProviderTools as string[]) ?? staticCfg.providerTools?.disabledByDefault ?? FALLBACKS.disabledProviderTools);

  const resolveFlag = (k: keyof UIConfig, featKey?: keyof NonNullable<StaticConfig['features']>): boolean => {
    const fk = featKey ?? (k as keyof NonNullable<StaticConfig['features']>);
    if (staticCfg.ui?.[k] === false || staticCfg.features?.[fk] === false) {
      return false;
    }
    if (staticCfg.ui?.[k] !== undefined) {
      return Boolean(staticCfg.ui[k]);
    }
    if (staticCfg.features?.[fk] !== undefined) {
      return Boolean(staticCfg.features[fk]);
    }
    return DEFAULT_UI_CONFIG[k];
  };

  const resolvedShowAuditUI =
    staticCfg.showAuditUI === false ||
    staticCfg.ui?.showAuditUI === false ||
    staticCfg.features?.showAuditUI === false
      ? false
      : staticCfg.showAuditUI !== undefined
        ? Boolean(staticCfg.showAuditUI)
        : resolveFlag('showAuditUI');

  const hasExplicitAgentUI =
    staticCfg.showAgentUI !== undefined ||
    staticCfg.ui?.showAgentUI !== undefined ||
    staticCfg.features?.showAgentUI !== undefined;
  const hasExplicitAuditUI =
    staticCfg.showAuditUI !== undefined ||
    staticCfg.ui?.showAuditUI !== undefined ||
    staticCfg.features?.showAuditUI !== undefined;

  const resolvedShowAgentUI =
    staticCfg.showAgentUI === false ||
    staticCfg.ui?.showAgentUI === false ||
    staticCfg.features?.showAgentUI === false
      ? false
      : staticCfg.showAgentUI !== undefined
        ? Boolean(staticCfg.showAgentUI)
        : hasExplicitAgentUI
          ? resolveFlag('showAgentUI')
          : hasExplicitAuditUI
            ? resolvedShowAuditUI
            : DEFAULT_UI_CONFIG.showAgentUI;

  const ui: UIConfig = {
    ...DEFAULT_UI_CONFIG,
    ...(staticCfg.ui || {}),
    showAgentUI: resolvedShowAgentUI,
    showAuditUI: resolvedShowAuditUI,
    showProviderSelector: resolveFlag('showProviderSelector'),
    showModelSelector: resolveFlag('showModelSelector'),
    showProviderTools: resolveFlag('showProviderTools'),
    showPermissionsManager: resolveFlag('showPermissionsManager'),
    showSchedule: resolveFlag('showSchedule'),
    showAuditLog: resolveFlag('showAuditLog'),
    allowExportAudit: resolveFlag('allowExportAudit'),
    allowClearAudit: resolveFlag('allowClearAudit'),
    allowSidePanel: resolveFlag('allowSidePanel'),
    allowArtifacts: resolveFlag('allowArtifacts'),
    allowManualRun: resolveFlag('allowManualRun'),
  };

  return {
    provider,
    model,
    alarmMinutes,
    keys: mergeKeys(stored.keys as Partial<Record<Provider, string>> | undefined),
    onboarded: Boolean(stored.onboarded),
    disabledProviderTools,
    ui,
    themeConfig: staticCfg.themeConfig,
    agentSettings: staticCfg.agentSettings ?? null,
  };
}

/**
 * Resolves the packaged prompt file path from static config (`config.prompt`),
 * falling back to `'prompt.md'` and rejecting path traversal or absolute URLs.
 */
export function resolvePromptPath(cfg?: ExtensionConfig | null): string {
  const raw = typeof cfg?.prompt === 'string' ? cfg.prompt.trim() : '';
  if (!raw) return 'prompt.md';
  const cleaned = raw.replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('..') || /^[a-z]+:/i.test(cleaned)) {
    return 'prompt.md';
  }
  return cleaned;
}

export const LEGACY_AGENT_SETTINGS_KEY = 'agentSettingsValues';

/**
 * Resolves the chrome.storage.local key for agent settings using `agentSettings.storageKey`
 * when declared, falling back to the legacy `'agentSettingsValues'` key.
 */
export function getAgentSettingsStorageKey(agentSettings?: AgentSettingsConfig | null): string {
  const raw = typeof agentSettings?.storageKey === 'string' ? agentSettings.storageKey.trim() : '';
  if (!raw || raw.startsWith('__pib_')) {
    return LEGACY_AGENT_SETTINGS_KEY;
  }
  return raw;
}

export async function readAgentSettingsValues(
  agentSettings?: AgentSettingsConfig | null,
): Promise<Record<string, unknown>> {
  const primaryKey = getAgentSettingsStorageKey(agentSettings);
  const keys = primaryKey === LEGACY_AGENT_SETTINGS_KEY
    ? [primaryKey]
    : [primaryKey, LEGACY_AGENT_SETTINGS_KEY];
  const stored = await chrome.storage.local.get(keys);
  const primaryVal = stored[primaryKey];
  if (primaryVal && typeof primaryVal === 'object' && !Array.isArray(primaryVal)) {
    return { ...(primaryVal as Record<string, unknown>) };
  }
  const legacyVal = stored[LEGACY_AGENT_SETTINGS_KEY];
  if (legacyVal && typeof legacyVal === 'object' && !Array.isArray(legacyVal)) {
    return { ...(legacyVal as Record<string, unknown>) };
  }
  return {};
}

export async function writeAgentSettingsValues(
  agentSettings: AgentSettingsConfig | null | undefined,
  values: Record<string, unknown>,
): Promise<void> {
  const primaryKey = getAgentSettingsStorageKey(agentSettings);
  await chrome.storage.local.set({ [primaryKey]: values });
}

export async function setConfig(patch: Partial<Config>): Promise<void> {
  const allowed: (keyof Config)[] = [
    'provider',
    'model',
    'alarmMinutes',
    'keys',
    'onboarded',
    'disabledProviderTools',
  ];
  const clean: Partial<Config> = {};
  for (const k of allowed) {
    if (k in patch) (clean as Record<string, unknown>)[k] = patch[k];
  }
  await chrome.storage.local.set(clean as Record<string, unknown>);
}

/** The active API key for the currently-selected provider. */
export function activeKey(cfg: Config): string {
  return cfg.keys[cfg.provider] ?? '';
}

function mergeKeys(
  stored: Partial<Record<Provider, string>> | undefined,
): Record<Provider, string> {
  return {
    anthropic: stored?.anthropic ?? '',
    google: stored?.google ?? '',
    openai: stored?.openai ?? '',
  };
}
