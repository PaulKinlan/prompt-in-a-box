/**
 * Provider-native tools & Custom Google Stream Wrapper.
 *
 * Injects provider-hosted tools (web_search, web_fetch, code_execution,
 * google_search, url_context) directly into each provider's outgoing request
 * payload via Pi SDK's `onPayload` hook — zero Vercel AI SDK dependencies.
 *
 * For Google (Gemini), wraps `googleProvider()`'s `stream` / `streamSimple`
 * to also observe `onProviderStreamEvent` chunks so native `executableCode`,
 * `codeExecutionResult`, and `groundingMetadata` (web search queries &
 * citations) are captured, emitted to telemetry, and appended cleanly when
 * not already present in the assistant's text output.
 *
 * Availability:
 *   - Anthropic: web_search, web_fetch, code_execution
 *   - Google:    google_search, url_context, code_execution
 *   - OpenAI:    web_search
 *
 * Always-on by default. Users disable specific tools by name via
 * `cfg.disabledProviderTools` (see src/config.ts).
 */

import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Model,
  type Provider as PiProvider,
  type SimpleStreamOptions,
  type StreamOptions,
  type TextContent,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import type { Provider } from './config';

/**
 * Names of all provider-native tools we ever expose, regardless of
 * which provider is currently active. Useful for populating the
 * disable list in the options UI.
 */
export const ALL_PROVIDER_TOOL_NAMES = [
  'web_search',
  'web_fetch',
  'code_execution',
  'google_search',
  'url_context',
] as const;

export type ProviderToolName = (typeof ALL_PROVIDER_TOOL_NAMES)[number];

export const PROVIDER_TOOL_NAMES_BY_PROVIDER: Record<Provider, readonly ProviderToolName[]> = {
  anthropic: ['web_search', 'web_fetch', 'code_execution'],
  google: ['google_search', 'url_context', 'code_execution'],
  openai: ['web_search'],
};

/**
 * Resolve the set of enabled provider-native tool names for a provider
 * after applying the user's `disabled` list.
 */
export function getEnabledProviderToolNames(
  provider: Provider,
  disabled?: readonly string[],
): Set<ProviderToolName> {
  const disabledSet = new Set(disabled ?? []);
  const available = PROVIDER_TOOL_NAMES_BY_PROVIDER[provider] ?? [];
  const enabled = new Set<ProviderToolName>();
  for (const name of available) {
    if (!disabledSet.has(name)) {
      enabled.add(name);
    }
  }
  return enabled;
}

/**
 * Apply the user's disable list to a keyed map of tools. Returns a new
 * object; does not mutate input.
 */
export function filterProviderTools<T extends Record<string, unknown>>(
  tools: T,
  disabled: readonly string[] | undefined,
): Partial<T> {
  if (!disabled || disabled.length === 0) return tools;
  const disabledSet = new Set(disabled);
  const out: Partial<T> = {};
  for (const [name, tool] of Object.entries(tools)) {
    if (!disabledSet.has(name)) {
      (out as Record<string, unknown>)[name] = tool;
    }
  }
  return out;
}

// ─── Native Provider Tool Payload Injection ────────────────────────────

/**
 * Anthropic's 2026-02-09 dynamic filtering web_search / web_fetch tool
 * versions require Claude 4.6+ (Opus/Sonnet 4.6+, Claude 5+, Fable 5+).
 * Older models (e.g. Claude 3.x, 4.0-4.5, Haiku 4.5) use the 2025 versions.
 */
function supportsAnthropicDynamicWebTools(modelId: string): boolean {
  const id = modelId.toLowerCase();
  if (/claude-(?:opus|sonnet|fable|haiku)-(?:[5-9]|\d{2,})\b/.test(id)) {
    return true;
  }
  if (/claude-(?:opus|sonnet)-4-(?:[6-9]|\d{2,})\b/.test(id)) {
    return true;
  }
  return false;
}

/**
 * Returns the provider-specific native tool descriptors to inject into
 * the request payload for the given Pi API, model ID, and enabled tools.
 */
export function nativeToolsForProvider(
  api: string,
  modelId: string,
  enabledTools: ReadonlySet<string>,
): Record<string, unknown>[] {
  if (enabledTools.size === 0) return [];

  if (api === 'anthropic-messages') {
    const dynamic = supportsAnthropicDynamicWebTools(modelId);
    const tools: Record<string, unknown>[] = [];
    if (enabledTools.has('web_search')) {
      tools.push({
        type: dynamic ? 'web_search_20260209' : 'web_search_20250305',
        name: 'web_search',
        max_uses: 5,
      });
    }
    if (enabledTools.has('web_fetch')) {
      tools.push({
        type: dynamic ? 'web_fetch_20260209' : 'web_fetch_20250910',
        name: 'web_fetch',
        max_uses: 5,
      });
    }
    if (enabledTools.has('code_execution')) {
      tools.push({
        type: 'code_execution_20260120',
        name: 'code_execution',
      });
    }
    return tools;
  }

  if (api === 'openai-responses') {
    const tools: Record<string, unknown>[] = [];
    if (enabledTools.has('web_search')) {
      tools.push({ type: 'web_search' });
    }
    return tools;
  }

  if (api === 'google-generative-ai') {
    const tools: Record<string, unknown>[] = [];
    if (enabledTools.has('google_search')) {
      tools.push({ googleSearch: {} });
    }
    if (enabledTools.has('url_context')) {
      tools.push({ urlContext: {} });
    }
    if (enabledTools.has('code_execution')) {
      tools.push({ codeExecution: {} });
    }
    return tools;
  }

  return [];
}

function isDuplicateToolEntry(
  existing: unknown[],
  candidate: Record<string, unknown>,
  api: string,
): boolean {
  if (api === 'google-generative-ai') {
    const keys = Object.keys(candidate);
    return existing.some(
      (entry) =>
        Boolean(entry) &&
        typeof entry === 'object' &&
        keys.every((k) => k in (entry as Record<string, unknown>)),
    );
  }
  const candName = typeof candidate.name === 'string' ? candidate.name : undefined;
  const candType = typeof candidate.type === 'string' ? candidate.type : undefined;
  return existing.some((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    const rec = entry as Record<string, unknown>;
    if (candName && rec.name === candName) return true;
    if (!candName && candType && rec.type === candType) return true;
    return false;
  });
}

/**
 * Pure function that returns a copy of a provider request payload with
 * enabled native provider tools injected. Does not mutate `payload`.
 */
export function withNativeProviderTools(
  payload: unknown,
  api: string,
  modelId: string,
  enabledTools: ReadonlySet<string>,
): unknown {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return payload;
  }

  const nativeTools = nativeToolsForProvider(api, modelId, enabledTools);
  if (nativeTools.length === 0) {
    return payload;
  }

  const record = payload as Record<string, unknown>;

  if (api === 'anthropic-messages' || api === 'openai-responses') {
    const existing = Array.isArray(record.tools) ? record.tools : [];
    const toAdd = nativeTools.filter((t) => !isDuplicateToolEntry(existing, t, api));
    if (toAdd.length === 0) return payload;
    if (api === 'anthropic-messages') {
      const firstDeferredIdx = existing.findIndex(
        (entry) =>
          Boolean(entry) &&
          typeof entry === 'object' &&
          !Array.isArray(entry) &&
          (entry as Record<string, unknown>).defer_loading === true,
      );
      if (firstDeferredIdx >= 0) {
        return {
          ...record,
          tools: [
            ...existing.slice(0, firstDeferredIdx),
            ...toAdd,
            ...existing.slice(firstDeferredIdx),
          ],
        };
      }
    }
    return {
      ...record,
      tools: [...existing, ...toAdd],
    };
  }

  if (api === 'google-generative-ai') {
    const config =
      record.config && typeof record.config === 'object' && !Array.isArray(record.config)
        ? (record.config as Record<string, unknown>)
        : {};
    const existing = Array.isArray(config.tools) ? config.tools : [];
    const toAdd = nativeTools.filter((t) => !isDuplicateToolEntry(existing, t, api));
    if (toAdd.length === 0) return payload;
    const hasFunctionDeclarations = existing.some(
      (entry) =>
        Boolean(entry) &&
        typeof entry === 'object' &&
        'functionDeclarations' in (entry as Record<string, unknown>),
    );
    const existingToolConfig =
      config.toolConfig && typeof config.toolConfig === 'object' && !Array.isArray(config.toolConfig)
        ? (config.toolConfig as Record<string, unknown>)
        : {};
    return {
      ...record,
      config: {
        ...config,
        tools: [...existing, ...toAdd],
        ...(hasFunctionDeclarations
          ? {
              toolConfig: {
                ...existingToolConfig,
                includeServerSideToolInvocations: true,
              },
            }
          : {}),
      },
    };
  }

  return payload;
}

/**
 * Pure function that attaches Anthropic ephemeral prompt caching breakpoints
 * (`cache_control: { type: 'ephemeral' }`) to the system prompt and the last
 * tool definition on an `anthropic-messages` request payload without mutating
 * the input or exceeding Anthropic's 4-breakpoint limit.
 */
export function withAnthropicPromptCaching(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return payload;
  }

  const record = payload as Record<string, unknown>;
  let nextSystem: unknown = record.system;
  let systemChanged = false;

  if (typeof record.system === 'string' && record.system.length > 0) {
    nextSystem = [
      {
        type: 'text',
        text: record.system,
        cache_control: { type: 'ephemeral' },
      },
    ];
    systemChanged = true;
  } else if (Array.isArray(record.system) && record.system.length > 0) {
    const hasSystemCache = record.system.some(
      (block) =>
        Boolean(block) &&
        typeof block === 'object' &&
        !Array.isArray(block) &&
        'cache_control' in (block as Record<string, unknown>),
    );
    if (!hasSystemCache) {
      let lastIdx = -1;
      for (let i = record.system.length - 1; i >= 0; i--) {
        const block = record.system[i];
        if (block && typeof block === 'object' && !Array.isArray(block)) {
          lastIdx = i;
          break;
        }
      }
      if (lastIdx >= 0) {
        nextSystem = record.system.map((block, idx) =>
          idx === lastIdx
            ? { ...(block as Record<string, unknown>), cache_control: { type: 'ephemeral' } }
            : block,
        );
        systemChanged = true;
      }
    }
  }

  let nextTools: unknown = record.tools;
  let toolsChanged = false;

  if (Array.isArray(record.tools) && record.tools.length > 0) {
    let lastToolIdx = -1;
    for (let i = record.tools.length - 1; i >= 0; i--) {
      const entry = record.tools[i];
      if (
        entry &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        (entry as Record<string, unknown>).defer_loading !== true
      ) {
        lastToolIdx = i;
        break;
      }
    }

    if (lastToolIdx >= 0) {
      const lastTool = record.tools[lastToolIdx] as Record<string, unknown>;
      if (!('cache_control' in lastTool)) {
        let preservedCacheControl: unknown = { type: 'ephemeral' };
        for (const entry of record.tools) {
          if (
            entry &&
            typeof entry === 'object' &&
            !Array.isArray(entry) &&
            (entry as Record<string, unknown>).defer_loading !== true &&
            'cache_control' in (entry as Record<string, unknown>)
          ) {
            preservedCacheControl = (entry as Record<string, unknown>).cache_control;
            break;
          }
        }

        nextTools = record.tools.map((entry, idx) => {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            return entry;
          }
          const rec = entry as Record<string, unknown>;
          if (rec.defer_loading === true) {
            return entry;
          }
          if (idx === lastToolIdx) {
            return { ...rec, cache_control: preservedCacheControl };
          }
          if ('cache_control' in rec) {
            const { cache_control: _removed, ...rest } = rec;
            return rest;
          }
          return entry;
        });
        toolsChanged = true;
      }
    }
  }

  if (!systemChanged && !toolsChanged) {
    return payload;
  }

  return {
    ...record,
    ...(systemChanged ? { system: nextSystem } : {}),
    ...(toolsChanged ? { tools: nextTools } : {}),
  };
}

// ─── Custom Google Native Stream Extraction & Wrapper ──────────────────

export interface GoogleExecutableCodePart {
  language: string;
  code: string;
}

export interface GoogleCodeExecutionResultPart {
  outcome: string;
  output: string;
}

export interface GoogleGroundingSource {
  title?: string;
  uri: string;
}

export interface GoogleChunkNativeData {
  executableCodes: GoogleExecutableCodePart[];
  codeExecutionResults: GoogleCodeExecutionResultPart[];
  webSearchQueries: string[];
  groundingSources: GoogleGroundingSource[];
}

export interface GoogleNativeTurnData extends GoogleChunkNativeData {
  model: string;
}

export type OnGoogleNativeData = (data: GoogleNativeTurnData) => void;

/**
 * Pure helper that extracts Gemini native code-execution parts and
 * Google Search grounding metadata from a streamed `GenerateContentResponse` chunk.
 */
export function extractGoogleChunkNativeData(chunk: unknown): GoogleChunkNativeData {
  const executableCodes: GoogleExecutableCodePart[] = [];
  const codeExecutionResults: GoogleCodeExecutionResultPart[] = [];
  const webSearchQueries: string[] = [];
  const groundingSources: GoogleGroundingSource[] = [];

  if (!chunk || typeof chunk !== 'object') {
    return { executableCodes, codeExecutionResults, webSearchQueries, groundingSources };
  }

  const candidates = (chunk as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates)) {
    return { executableCodes, codeExecutionResults, webSearchQueries, groundingSources };
  }

  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const cand = candidate as Record<string, unknown>;

    const content = cand.content as { parts?: unknown } | undefined;
    if (content && Array.isArray(content.parts)) {
      for (const rawPart of content.parts) {
        if (!rawPart || typeof rawPart !== 'object') continue;
        const part = rawPart as Record<string, unknown>;

        if (part.executableCode && typeof part.executableCode === 'object') {
          const ec = part.executableCode as Record<string, unknown>;
          const code = typeof ec.code === 'string' ? ec.code : '';
          const language = typeof ec.language === 'string' && ec.language ? ec.language : 'PYTHON';
          if (code) {
            executableCodes.push({ language, code });
          }
        }

        if (part.codeExecutionResult && typeof part.codeExecutionResult === 'object') {
          const cer = part.codeExecutionResult as Record<string, unknown>;
          const outcome =
            typeof cer.outcome === 'string' && cer.outcome ? cer.outcome : 'OUTCOME_OK';
          const output = typeof cer.output === 'string' ? cer.output : '';
          codeExecutionResults.push({ outcome, output });
        }
      }
    }

    if (cand.groundingMetadata && typeof cand.groundingMetadata === 'object') {
      const gm = cand.groundingMetadata as Record<string, unknown>;

      if (Array.isArray(gm.webSearchQueries)) {
        for (const q of gm.webSearchQueries) {
          if (typeof q === 'string') {
            const trimmed = q.trim();
            if (trimmed && !webSearchQueries.includes(trimmed)) {
              webSearchQueries.push(trimmed);
            }
          }
        }
      }

      if (Array.isArray(gm.groundingChunks)) {
        for (const rawChunk of gm.groundingChunks) {
          if (!rawChunk || typeof rawChunk !== 'object') continue;
          const web = (rawChunk as { web?: unknown }).web;
          if (!web || typeof web !== 'object') continue;
          const webRec = web as Record<string, unknown>;
          const uri = typeof webRec.uri === 'string' ? webRec.uri.trim() : '';
          if (!uri) continue;
          if (groundingSources.some((s) => s.uri === uri)) continue;
          const title = typeof webRec.title === 'string' && webRec.title.trim()
            ? webRec.title.trim()
            : undefined;
          groundingSources.push({ ...(title ? { title } : {}), uri });
        }
      }
    }
  }

  return { executableCodes, codeExecutionResults, webSearchQueries, groundingSources };
}

function clipText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

function formatGoogleNativeSupplement(
  data: GoogleNativeTurnData,
  existingText: string,
): string {
  const sections: string[] = [];

  // Code execution outputs (only include outputs not already echoed verbatim)
  const missingOutputs = data.codeExecutionResults.filter((r) => {
    const trimmed = r.output.trim();
    if (!trimmed) return false;
    return !existingText.includes(trimmed);
  });

  if (missingOutputs.length > 0) {
    const formatted = missingOutputs
      .map((r) => {
        const label =
          r.outcome && r.outcome !== 'OUTCOME_OK' ? `Code execution (${r.outcome}):` : 'Code execution output:';
        return `${label}\n\`\`\`\n${clipText(r.output.trim(), 2000)}\n\`\`\``;
      })
      .join('\n\n');
    sections.push(formatted);
  } else if (data.executableCodes.length > 0 && existingText.trim().length === 0) {
    const formatted = data.executableCodes
      .map((c) => `\`\`\`${c.language.toLowerCase()}\n${clipText(c.code.trim(), 1500)}\n\`\`\``)
      .join('\n\n');
    sections.push(formatted);
  }

  // Grounding citations (only include sources whose URI isn't already present)
  const missingSources = data.groundingSources.filter((s) => !existingText.includes(s.uri));
  if (missingSources.length > 0) {
    const lines = missingSources.slice(0, 10).map((s) =>
      s.title ? `- [${s.title}](${s.uri})` : `- ${s.uri}`,
    );
    sections.push(`Sources:\n${lines.join('\n')}`);
  }

  if (sections.length === 0) return '';
  const body = sections.join('\n\n');
  return existingText.trim().length > 0 ? `\n\n${body}` : body;
}

function composeOnPayload(
  baseOnPayload: StreamOptions['onPayload'] | undefined,
  enabledTools: ReadonlySet<string>,
  options?: { cacheRetention?: StreamOptions['cacheRetention'] },
): StreamOptions['onPayload'] {
  return async (payload, model) => {
    let injected = withNativeProviderTools(payload, model.api, model.id, enabledTools);
    if (model.api === 'anthropic-messages' && options?.cacheRetention !== 'none') {
      injected = withAnthropicPromptCaching(injected);
    }
    if (baseOnPayload) {
      const next = await baseOnPayload(injected, model);
      return next !== undefined ? next : injected;
    }
    return injected;
  };
}

/**
 * Wraps `googleProvider()` so that:
 * 1. Enabled Google native tools (`google_search`, `url_context`, `code_execution`)
 *    are injected into `payload.config.tools` via `onPayload`.
 * 2. Every streamed `GenerateContentResponse` chunk is inspected via
 *    `onProviderStreamEvent` to capture `executableCode`, `codeExecutionResult`,
 *    and `groundingMetadata`.
 * 3. Before pushing `done`, if any code execution outputs or grounding citations
 *    were captured, emits `onGoogleNativeData` telemetry and appends a concise
 *    text block/delta (if not already present) so outputs & audit logs never
 *    silently drop Gemini native tool results.
 */
export function wrapGoogleProviderWithNativeStream<TApi extends Api = Api>(
  provider: PiProvider<TApi>,
  getEnabledTools: () => ReadonlySet<string>,
  onGoogleNativeData?: OnGoogleNativeData,
): PiProvider<TApi> {
  const wrapStreamCall = <TOpts extends StreamOptions | SimpleStreamOptions | undefined>(
    invoke: (
      model: Model<any>,
      context: TranscriptContext,
      options?: TOpts,
    ) => AssistantMessageEventStream,
  ) => {
    return (
      model: Model<any>,
      context: TranscriptContext,
      options?: TOpts,
    ): AssistantMessageEventStream => {
      const enabledTools = getEnabledTools();
      const executableCodes: GoogleExecutableCodePart[] = [];
      const codeExecutionResults: GoogleCodeExecutionResultPart[] = [];
      const webSearchQueries: string[] = [];
      const groundingSources: GoogleGroundingSource[] = [];

      const wrappedOnPayload = composeOnPayload(options?.onPayload, enabledTools);
      const origOnProviderStreamEvent = options?.onProviderStreamEvent;
      const wrappedOnProviderStreamEvent: StreamOptions['onProviderStreamEvent'] = async (
        chunk,
        m,
      ) => {
        const extracted = extractGoogleChunkNativeData(chunk);
        if (extracted.executableCodes.length > 0) {
          executableCodes.push(...extracted.executableCodes);
        }
        if (extracted.codeExecutionResults.length > 0) {
          codeExecutionResults.push(...extracted.codeExecutionResults);
        }
        for (const q of extracted.webSearchQueries) {
          if (!webSearchQueries.includes(q)) webSearchQueries.push(q);
        }
        for (const src of extracted.groundingSources) {
          if (!groundingSources.some((existing) => existing.uri === src.uri)) {
            groundingSources.push(src);
          }
        }
        if (origOnProviderStreamEvent) {
          await origOnProviderStreamEvent(chunk, m);
        }
      };

      const innerOptions = {
        ...(options ?? {}),
        onPayload: wrappedOnPayload,
        onProviderStreamEvent: wrappedOnProviderStreamEvent,
      } as TOpts;

      // Preserve synchronous throws (e.g. missing apiKey) from underlying streamSimple
      const innerStream = invoke(model, context, innerOptions);
      const outStream = createAssistantMessageEventStream();

      void (async () => {
        try {
          let sawStart = false;
          for await (const event of innerStream) {
            if (event.type === 'start') {
              sawStart = true;
              outStream.push(event);
              continue;
            }

            if (event.type === 'done') {
              const hasNativeData =
                executableCodes.length > 0 ||
                codeExecutionResults.length > 0 ||
                webSearchQueries.length > 0 ||
                groundingSources.length > 0;

              let finalMessage: AssistantMessage = event.message;

              if (hasNativeData) {
                const turnData: GoogleNativeTurnData = {
                  model: model.id,
                  executableCodes: [...executableCodes],
                  codeExecutionResults: [...codeExecutionResults],
                  webSearchQueries: [...webSearchQueries],
                  groundingSources: [...groundingSources],
                };
                try {
                  onGoogleNativeData?.(turnData);
                } catch {
                  // Never let telemetry failures disrupt the response stream
                }

                const existingText = finalMessage.content
                  .filter((b): b is TextContent => b.type === 'text')
                  .map((b) => b.text)
                  .join('');

                const supplement = formatGoogleNativeSupplement(turnData, existingText);
                if (supplement) {
                  if (!sawStart) {
                    sawStart = true;
                    outStream.push({ type: 'start', partial: finalMessage });
                  }
                  const block: TextContent = { type: 'text', text: '' };
                  const contentIndex = finalMessage.content.length;
                  finalMessage = {
                    ...finalMessage,
                    content: [...finalMessage.content, block],
                  };
                  outStream.push({
                    type: 'text_start',
                    contentIndex,
                    partial: finalMessage,
                  });
                  block.text = supplement;
                  outStream.push({
                    type: 'text_delta',
                    contentIndex,
                    delta: supplement,
                    partial: finalMessage,
                  });
                  outStream.push({
                    type: 'text_end',
                    contentIndex,
                    content: supplement,
                    partial: finalMessage,
                  });
                }
              }

              outStream.push({
                type: 'done',
                reason: event.reason,
                message: finalMessage,
              });
              outStream.end();
              return;
            }

            if (event.type === 'error') {
              outStream.push(event);
              outStream.end();
              return;
            }

            outStream.push(event);
          }

          // Fallback if innerStream ended without done/error
          const fallbackMessage = await innerStream.result();
          outStream.end(fallbackMessage);
        } catch (err) {
          const errorMessage = err instanceof Error ? err.message : String(err);
          const aborted = Boolean(options?.signal?.aborted);
          const errorMsg: AssistantMessage = {
            role: 'assistant',
            content: [],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: aborted ? 'aborted' : 'error',
            errorMessage,
            timestamp: Date.now(),
          };
          outStream.push({
            type: 'error',
            reason: aborted ? 'aborted' : 'error',
            error: errorMsg,
          });
          outStream.end();
        }
      })();

      return outStream;
    };
  };

  return new Proxy(provider, {
    get(target, prop, receiver) {
      if (prop === 'stream') {
        return wrapStreamCall((model, context, options) =>
          target.stream(model, context, options as any),
        );
      }
      if (prop === 'streamSimple') {
        return wrapStreamCall((model, context, options) =>
          target.streamSimple(model, context, options as SimpleStreamOptions | undefined),
        );
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * Wraps any extension provider (Google, Anthropic, OpenAI) with native
 * provider-tool payload injection (and Google's custom stream wrapper).
 */
export function wrapProviderWithNativeTools<TApi extends Api = Api>(
  provider: PiProvider<TApi>,
  getEnabledTools: (provider: Provider) => ReadonlySet<string>,
  onGoogleNativeData?: OnGoogleNativeData,
): PiProvider<TApi> {
  if (provider.id === 'google') {
    return wrapGoogleProviderWithNativeStream(
      provider,
      () => getEnabledTools('google'),
      onGoogleNativeData,
    );
  }

  return new Proxy(provider, {
    get(target, prop, receiver) {
      if (prop === 'stream') {
        return (model: Model<any>, context: TranscriptContext, options?: StreamOptions) => {
          const enabled = getEnabledTools(target.id as Provider);
          const cacheRetention =
            target.id === 'anthropic' ? (options?.cacheRetention ?? 'short') : options?.cacheRetention;
          return target.stream(model, context, {
            ...options,
            ...(cacheRetention !== undefined ? { cacheRetention } : {}),
            onPayload: composeOnPayload(options?.onPayload, enabled, { cacheRetention }),
          } as any);
        };
      }
      if (prop === 'streamSimple') {
        return (model: Model<any>, context: TranscriptContext, options?: SimpleStreamOptions) => {
          const enabled = getEnabledTools(target.id as Provider);
          const cacheRetention =
            target.id === 'anthropic' ? (options?.cacheRetention ?? 'short') : options?.cacheRetention;
          return target.streamSimple(model, context, {
            ...options,
            ...(cacheRetention !== undefined ? { cacheRetention } : {}),
            onPayload: composeOnPayload(options?.onPayload, enabled, { cacheRetention }),
          });
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
