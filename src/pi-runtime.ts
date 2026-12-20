/**
 * Pi SDK Core Runtime for Prompt in a Box.
 *
 * Wires up tree-shaken Google, Anthropic, and OpenAI providers from
 * `@earendil-works/pi-ai/providers/*`, resolves built-in & custom models,
 * provides fallback pricing for ad-hoc model IDs, and runs the multi-turn
 * agent loop via `@earendil-works/pi-agent-core`'s `Agent`.
 */

import {
  createModels,
  type Api,
  type AssistantMessage,
  type Model,
  type Models,
  type MutableModels,
  type SimpleStreamOptions,
  type TextContent,
} from '@earendil-works/pi-ai';
import { googleProvider } from '@earendil-works/pi-ai/providers/google';
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { Agent, type AgentEvent, type AgentTool } from '@earendil-works/pi-agent-core';
import type { Provider } from './config';
import {
  wrapProviderWithNativeTools,
  type OnGoogleNativeData,
} from './provider-tools';

declare const __PIB_ENABLE_GOOGLE__: boolean | undefined;
declare const __PIB_ENABLE_ANTHROPIC__: boolean | undefined;
declare const __PIB_ENABLE_OPENAI__: boolean | undefined;

/**
 * Fallback USD pricing per 1M tokens for ad-hoc / custom model IDs whose
 * `usage.cost.total` is 0 (not found in Pi's built-in catalog).
 */
const FALLBACK_PRICING: Record<string, { input: number; output: number }> = {
  'claude-fable-5-2': { input: 8.0, output: 40.0 },
  'claude-fable-5-1': { input: 10.0, output: 50.0 },
  'claude-fable-5': { input: 8.0, output: 40.0 },
  'claude-opus-5-5': { input: 4.0, output: 20.0 },
  'claude-opus-5': { input: 5.0, output: 25.0 },
  'claude-sonnet-5-5': { input: 2.0, output: 10.0 },
  'claude-sonnet-5': { input: 2.0, output: 10.0 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-opus-4-8': { input: 5.0, output: 25.0 },
  'claude-opus-4-7': { input: 5.0, output: 25.0 },
  'claude-sonnet-4-6': { input: 3.0, output: 15.0 },
  'claude-haiku-4-5': { input: 1.0, output: 5.0 },
  'gemini-4-carbon': { input: 4.0, output: 20.0 },
  'gemini-4-neon': { input: 3.0, output: 15.0 },
  'gemini-4-hydrogen': { input: 1.5, output: 7.5 },
  'gemini-4-argon': { input: 4.0, output: 20.0 },
  'gemini-3.8-flash': { input: 0.75, output: 3.75 },
  'gemini-3.7-flash': { input: 0.75, output: 3.75 },
  'gemini-3.6-flash': { input: 0.5, output: 3.0 },
  'gemini-3.5-flash': { input: 1.5, output: 9.0 },
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5 },
  'gemini-3.1-pro-preview': { input: 2.0, output: 10.0 },
  'gemini-3.1-flash-lite': { input: 0.25, output: 1.5 },
  'gpt-6.3': { input: 2.0, output: 10.0 },
  'gpt-6.2-astra': { input: 8.0, output: 40.0 },
  'gpt-6.2-sol': { input: 2.0, output: 10.0 },
  'gpt-6.1-sol': { input: 2.0, output: 10.0 },
  'gpt-6.1-terra': { input: 1.0, output: 5.0 },
  'gpt-6-astra': { input: 10.0, output: 50.0 },
  'gpt-6-sol': { input: 2.0, output: 10.0 },
  'gpt-6-luna': { input: 0.1, output: 0.5 },
  'gpt-5.6-sol': { input: 4.0, output: 20.0 },
  'gpt-5.6-terra': { input: 1.0, output: 5.0 },
  'gpt-5.6-luna': { input: 0.1, output: 0.5 },
  'gpt-5.6': { input: 2.5, output: 15.0 },
  'gpt-5.5': { input: 5.0, output: 30.0 },
  'gpt-5.5-pro': { input: 30.0, output: 180.0 },
  'gpt-5.4': { input: 2.5, output: 15.0 },
  'gpt-5.4-pro': { input: 30.0, output: 180.0 },
  'gpt-5.4-mini': { input: 0.75, output: 4.5 },
  'gpt-5.4-nano': { input: 0.2, output: 1.25 },
  'gpt-5.3-codex': { input: 1.75, output: 14.0 },
  o3: { input: 2.0, output: 8.0 },
  'o4-mini': { input: 1.1, output: 4.4 },
};

function lookupFallbackRate(modelId: string): { input: number; output: number } | undefined {
  const normalized = modelId.trim().toLowerCase();
  if (!normalized) return undefined;
  if (FALLBACK_PRICING[normalized]) return FALLBACK_PRICING[normalized];
  // Longest-prefix match for dated/suffixed variants (e.g. claude-sonnet-5-5-20260901)
  let bestKey = '';
  for (const key of Object.keys(FALLBACK_PRICING)) {
    if (normalized.startsWith(key) && key.length > bestKey.length) {
      bestKey = key;
    }
  }
  return bestKey ? FALLBACK_PRICING[bestKey] : undefined;
}

/**
 * Estimates USD cost for ad-hoc models where Pi's built-in catalog returned 0.
 */
export function estimateFallbackCost(
  modelId: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const rate = lookupFallbackRate(modelId);
  if (!rate) return 0;
  const safeIn = Math.max(0, Number.isFinite(inputTokens) ? inputTokens : 0);
  const safeOut = Math.max(0, Number.isFinite(outputTokens) ? outputTokens : 0);
  return (safeIn / 1_000_000) * rate.input + (safeOut / 1_000_000) * rate.output;
}

export interface ExtensionModelsOptions {
  getEnabledProviderTools?: (provider: Provider) => ReadonlySet<string>;
  onGoogleNativeData?: OnGoogleNativeData;
}

/**
 * Creates a Pi `Models` registry containing only the three extension providers
 * (Google, Anthropic, OpenAI), each wrapped with native provider-tool payload
 * injection and Google's custom stream wrapper.
 */
export function createExtensionModels(options?: ExtensionModelsOptions): MutableModels {
  const models = createModels();
  const getEnabledTools = options?.getEnabledProviderTools ?? (() => new Set<string>());
  const onGoogleNativeData = options?.onGoogleNativeData;

  // Keep the typeof guard inline so esbuild statically dead-code eliminates
  // unused provider SDKs in both dev and --prod builds when __PIB_ENABLE_*__ is false.
  if (typeof __PIB_ENABLE_GOOGLE__ === 'undefined' || __PIB_ENABLE_GOOGLE__) {
    models.setProvider(
      wrapProviderWithNativeTools(googleProvider(), getEnabledTools, onGoogleNativeData),
    );
  }
  if (typeof __PIB_ENABLE_ANTHROPIC__ === 'undefined' || __PIB_ENABLE_ANTHROPIC__) {
    models.setProvider(
      wrapProviderWithNativeTools(anthropicProvider(), getEnabledTools, onGoogleNativeData),
    );
  }
  if (typeof __PIB_ENABLE_OPENAI__ === 'undefined' || __PIB_ENABLE_OPENAI__) {
    models.setProvider(
      wrapProviderWithNativeTools(openaiProvider(), getEnabledTools, onGoogleNativeData),
    );
  }

  return models;
}

const AD_HOC_PROVIDER_DEFAULTS: Record<Provider, { api: Api; baseUrl: string }> = {
  google: {
    api: 'google-generative-ai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  },
  anthropic: {
    api: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com',
  },
  openai: {
    api: 'openai-responses',
    baseUrl: 'https://api.openai.com/v1',
  },
};

/**
 * Resolves a model from Pi's built-in catalog first; if the user configured
 * a custom or brand-new model ID not yet in the catalog, synthesizes a valid
 * ad-hoc `Model<Api>` with fallback pricing.
 */
export function resolveExtensionModel(
  models: Models,
  provider: Provider,
  modelId: string,
): Model<Api> {
  const trimmedId = modelId.trim();
  const exact = models.getModel(provider, trimmedId);
  if (exact) {
    return exact;
  }

  const defaults = AD_HOC_PROVIDER_DEFAULTS[provider];
  const fallbackRate = lookupFallbackRate(trimmedId);
  const inputRate = fallbackRate?.input ?? 0;
  const outputRate = fallbackRate?.output ?? 0;
  return {
    id: trimmedId,
    name: trimmedId,
    api: defaults.api,
    provider,
    baseUrl: defaults.baseUrl,
    reasoning: true,
    input: ['text', 'image'],
    contextWindow: 1_000_000,
    maxTokens: 64_000,
    cost: {
      input: inputRate,
      output: outputRate,
      cacheRead: inputRate > 0 ? inputRate * 0.1 : 0,
      cacheWrite: inputRate > 0 && provider !== 'google' ? inputRate * 1.25 : 0,
    },
  };
}

// ─── Agent Loop Wrapper ────────────────────────────────────────────────

export interface PiAgentStepStartEvent {
  step: number;
  tokensSoFar: number;
}

export interface PiAgentPreToolUseEvent {
  step: number;
  toolCallId: string;
  toolName: string;
  args: unknown;
}

export interface PiAgentPostToolUseEvent {
  step: number;
  toolCallId: string;
  toolName: string;
  args: unknown;
  result: unknown;
  isError: boolean;
  durationMs: number;
}

export interface PiAgentUsageRecord {
  step: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  estimatedCost: number;
}

export interface PiAgentCompleteEvent {
  result: string;
  totalSteps: number;
  usage: {
    totalInputTokens: number;
    totalOutputTokens: number;
    totalCost: number;
  };
}

export interface PiAgentHooks {
  onStepStart?: (event: PiAgentStepStartEvent) => Promise<void> | void;
  onPreToolUse?: (
    event: PiAgentPreToolUseEvent,
  ) =>
    | Promise<{ decision: 'allow' | 'block'; reason?: string } | void>
    | { decision: 'allow' | 'block'; reason?: string }
    | void;
  onPostToolUse?: (event: PiAgentPostToolUseEvent) => Promise<void> | void;
  onUsage?: (record: PiAgentUsageRecord) => Promise<void> | void;
  onComplete?: (event: PiAgentCompleteEvent) => Promise<void> | void;
}

export interface RunPiAgentLoopOptions {
  models: Models;
  model: Model<Api>;
  apiKey: string;
  systemPrompt: string;
  userMessage: string;
  tools: AgentTool<any>[];
  maxIterations?: number;
  signal?: AbortSignal;
  onPayload?: SimpleStreamOptions['onPayload'];
  hooks?: PiAgentHooks;
  onAgentEvent?: (event: AgentEvent) => Promise<void> | void;
}

export interface RunPiAgentLoopResult {
  text: string;
  steps: number;
  hitMaxIterations?: boolean;
  usage: {
    totalInputTokens: number;
    totalOutputTokens: number;
    totalCost: number;
  };
  errorMessage?: string;
}

function extractAssistantText(message: AssistantMessage | undefined): string {
  if (!message) return '';
  return message.content
    .filter((block): block is TextContent => block.type === 'text')
    .map((block) => block.text)
    .join('')
    .trim();
}

/**
 * Runs a multi-turn tool-using agent loop backed by `@earendil-works/pi-agent-core`'s `Agent`.
 */
export async function runPiAgentLoop(
  options: RunPiAgentLoopOptions,
): Promise<RunPiAgentLoopResult> {
  const {
    models,
    model,
    apiKey,
    systemPrompt,
    userMessage,
    tools,
    maxIterations = 12,
    signal,
    onPayload,
    hooks,
    onAgentEvent,
  } = options;

  if (signal?.aborted) {
    throw new Error('Run stopped by user');
  }

  let currentStep = -1;
  let completedSteps = 0;
  let hitMaxIterations = false;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCost = 0;
  let lastAssistantMessage: AssistantMessage | undefined;
  const toolStartTimes = new Map<string, number>();

  const agent = new Agent({
    initialState: {
      systemPrompt,
      model,
      tools,
    },
    streamFn: (m, ctx, opts) =>
      models.streamSimple(m, ctx, {
        ...opts,
        apiKey,
        maxRetries: opts?.maxRetries ?? 2,
        maxRetryDelayMs: opts?.maxRetryDelayMs ?? 15_000,
        ...(m.provider === 'anthropic' && opts?.cacheRetention === undefined
          ? { cacheRetention: 'short' as const }
          : {}),
      }),
    onPayload,
    beforeToolCall: async (ctx) => {
      const step = Math.max(0, currentStep);
      toolStartTimes.set(ctx.toolCall.id, Date.now());
      const decision = await hooks?.onPreToolUse?.({
        step,
        toolCallId: ctx.toolCall.id,
        toolName: ctx.toolCall.name,
        args: ctx.args,
      });
      if (decision && decision.decision === 'block') {
        return { block: true, reason: decision.reason };
      }
      return undefined;
    },
    afterToolCall: async (ctx) => {
      const step = Math.max(0, currentStep);
      const startedAt = toolStartTimes.get(ctx.toolCall.id);
      toolStartTimes.delete(ctx.toolCall.id);
      const durationMs = startedAt !== undefined ? Math.max(0, Date.now() - startedAt) : 0;
      const rawResult =
        ctx.result.details !== undefined ? ctx.result.details : ctx.result.content;

      await hooks?.onPostToolUse?.({
        step,
        toolCallId: ctx.toolCall.id,
        toolName: ctx.toolCall.name,
        args: ctx.args,
        result: rawResult,
        isError: ctx.isError,
        durationMs,
      });
      return undefined;
    },
    finishTurn: async () => {
      completedSteps += 1;
      if (completedSteps >= maxIterations) {
        hitMaxIterations = true;
        return { action: 'end' };
      }
      return undefined;
    },
  });

  const unsubscribe = agent.subscribe(async (event) => {
    if (event.type === 'turn_start') {
      currentStep += 1;
      await hooks?.onStepStart?.({
        step: currentStep,
        tokensSoFar: totalInputTokens + totalOutputTokens,
      });
    } else if (event.type === 'message_end' && event.message.role === 'assistant') {
      const msg = event.message as AssistantMessage;
      lastAssistantMessage = msg;

      const inputTokens =
        (msg.usage?.input ?? 0) +
        (msg.usage?.cacheRead ?? 0) +
        (msg.usage?.cacheWrite ?? 0);
      const outputTokens = msg.usage?.output ?? 0;
      const turnCost =
        msg.usage?.cost?.total && msg.usage.cost.total > 0
          ? msg.usage.cost.total
          : estimateFallbackCost(model.id, inputTokens, outputTokens);

      if (inputTokens > 0 || outputTokens > 0 || turnCost > 0) {
        totalInputTokens += inputTokens;
        totalOutputTokens += outputTokens;
        totalCost += turnCost;

        await hooks?.onUsage?.({
          step: Math.max(0, currentStep),
          inputTokens,
          outputTokens,
          cacheReadTokens: msg.usage?.cacheRead ?? 0,
          cacheWriteTokens: msg.usage?.cacheWrite ?? 0,
          estimatedCost: turnCost,
        });
      }
    }

    if (onAgentEvent) {
      await onAgentEvent(event);
    }
  });

  const onAbort = () => {
    agent.abort();
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    await agent.prompt(userMessage);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    unsubscribe();
  }

  if (signal?.aborted || lastAssistantMessage?.stopReason === 'aborted') {
    throw new Error(lastAssistantMessage?.errorMessage || 'Run stopped by user');
  }

  if (lastAssistantMessage?.stopReason === 'error') {
    throw new Error(
      lastAssistantMessage.errorMessage || agent.state.errorMessage || 'Model request failed',
    );
  }

  if (!lastAssistantMessage && agent.state.errorMessage) {
    throw new Error(agent.state.errorMessage);
  }

  const text = extractAssistantText(lastAssistantMessage);
  const steps = Math.max(completedSteps, currentStep + 1, 1);
  const usage = {
    totalInputTokens,
    totalOutputTokens,
    totalCost,
  };

  await hooks?.onComplete?.({
    result: text,
    totalSteps: steps,
    usage,
  });

  return {
    text,
    steps,
    ...(hitMaxIterations ? { hitMaxIterations: true } : {}),
    usage,
  };
}
