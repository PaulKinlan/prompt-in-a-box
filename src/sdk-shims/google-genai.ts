/**
 * Browser-native fetch shim for `@google/genai` used by `@earendil-works/pi-ai`.
 *
 * Replaces ~433 KB (minified) of `@google/genai` with a ~130-line direct
 * Gemini REST `:streamGenerateContent?alt=sse` client while preserving the
 * exact `GoogleGenAI` constructor, `models.generateContentStream(params)`,
 * and enum exports expected by `pi-ai/dist/api/google-generative-ai.js` and
 * `google-shared.js`.
 */

import {
  createApiHttpError,
  mergeHeaderRecords,
  parseSseStream,
} from './sse';

export const FinishReason = {
  FINISH_REASON_UNSPECIFIED: 'FINISH_REASON_UNSPECIFIED',
  STOP: 'STOP',
  MAX_TOKENS: 'MAX_TOKENS',
  SAFETY: 'SAFETY',
  RECITATION: 'RECITATION',
  LANGUAGE: 'LANGUAGE',
  OTHER: 'OTHER',
  BLOCKLIST: 'BLOCKLIST',
  PROHIBITED_CONTENT: 'PROHIBITED_CONTENT',
  SPII: 'SPII',
  MALFORMED_FUNCTION_CALL: 'MALFORMED_FUNCTION_CALL',
  IMAGE_SAFETY: 'IMAGE_SAFETY',
  UNEXPECTED_TOOL_CALL: 'UNEXPECTED_TOOL_CALL',
  TOO_MANY_TOOL_CALLS: 'TOO_MANY_TOOL_CALLS',
  NO_IMAGE: 'NO_IMAGE',
  IMAGE_PROHIBITED_CONTENT: 'IMAGE_PROHIBITED_CONTENT',
  IMAGE_RECITATION: 'IMAGE_RECITATION',
  IMAGE_OTHER: 'IMAGE_OTHER',
  MISSING_THOUGHT_SIGNATURE: 'MISSING_THOUGHT_SIGNATURE',
  MALFORMED_RESPONSE: 'MALFORMED_RESPONSE',
  CONTINUATION: 'CONTINUATION',
  ESCALATION: 'ESCALATION',
  PUP_LIMITED_DISABLED: 'PUP_LIMITED_DISABLED',
  MODEL_ARMOR: 'MODEL_ARMOR',
} as const;

export const FunctionCallingConfigMode = {
  MODE_UNSPECIFIED: 'MODE_UNSPECIFIED',
  AUTO: 'AUTO',
  ANY: 'ANY',
  NONE: 'NONE',
  VALIDATED: 'VALIDATED',
} as const;

export const ThinkingLevel = {
  THINKING_LEVEL_UNSPECIFIED: 'THINKING_LEVEL_UNSPECIFIED',
  MINIMAL: 'MINIMAL',
  LOW: 'LOW',
  MEDIUM: 'MEDIUM',
  HIGH: 'HIGH',
  XHIGH: 'XHIGH',
} as const;

export const ResourceScope = {
  COLLECTION: 'COLLECTION',
} as const;

export interface GoogleHttpOptions {
  baseUrl?: string;
  apiVersion?: string;
  headers?: Record<string, string>;
  fetch?: typeof globalThis.fetch;
}

export interface GoogleGenAIOptions {
  apiKey?: string;
  httpOptions?: GoogleHttpOptions;
}

const GENERATION_CONFIG_KEYS = [
  'temperature',
  'topP',
  'topK',
  'candidateCount',
  'maxOutputTokens',
  'stopSequences',
  'responseLogprobs',
  'logprobs',
  'presencePenalty',
  'frequencyPenalty',
  'seed',
  'responseMimeType',
  'responseSchema',
  'responseJsonSchema',
  'thinkingConfig',
  'responseModalities',
  'mediaResolution',
  'speechConfig',
  'routingConfig',
] as const;

function buildRestRequestBody(params: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {
    contents: params.contents ?? [],
  };

  const config =
    params.config && typeof params.config === 'object'
      ? (params.config as Record<string, unknown>)
      : {};

  if (config.systemInstruction !== undefined) {
    if (typeof config.systemInstruction === 'string') {
      body.systemInstruction = { parts: [{ text: config.systemInstruction }] };
    } else {
      body.systemInstruction = config.systemInstruction;
    }
  }

  if (config.tools !== undefined) {
    body.tools = config.tools;
  }
  if (config.toolConfig !== undefined) {
    body.toolConfig = config.toolConfig;
  }
  if (config.safetySettings !== undefined) {
    body.safetySettings = config.safetySettings;
  }
  if (config.cachedContent !== undefined) {
    body.cachedContent = config.cachedContent;
  }

  const generationConfig: Record<string, unknown> =
    config.generationConfig && typeof config.generationConfig === 'object'
      ? { ...(config.generationConfig as Record<string, unknown>) }
      : {};

  for (const key of GENERATION_CONFIG_KEYS) {
    if (config[key] !== undefined && generationConfig[key] === undefined) {
      generationConfig[key] = config[key];
    }
  }

  if (Object.keys(generationConfig).length > 0) {
    body.generationConfig = generationConfig;
  }

  return body;
}

function buildEndpointUrl(
  baseUrl: string,
  apiVersion: string,
  modelId: string,
  action: 'streamGenerateContent' | 'generateContent',
): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const cleanVer = apiVersion.replace(/^\/+|\/+$/g, '');
  const cleanModel = modelId.replace(/^models\//, '');
  const prefix = cleanVer ? `${cleanBase}/${cleanVer}` : cleanBase;
  const query = action === 'streamGenerateContent' ? '?alt=sse' : '';
  return `${prefix}/models/${encodeURIComponent(cleanModel)}:${action}${query}`;
}

export class GoogleGenAI {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly apiVersion: string;
  private readonly defaultHeaders: Record<string, string>;
  private readonly fetchImpl: typeof globalThis.fetch;

  public readonly models: {
    generateContentStream: (params: Record<string, unknown>) => Promise<AsyncGenerator<unknown, void, void>>;
    generateContent: (params: Record<string, unknown>) => Promise<unknown>;
  };

  constructor(options: GoogleGenAIOptions = {}) {
    this.apiKey = options.apiKey ?? '';
    const http = options.httpOptions ?? {};
    this.baseUrl = http.baseUrl || 'https://generativelanguage.googleapis.com';
    this.apiVersion =
      http.apiVersion !== undefined
        ? http.apiVersion
        : http.baseUrl
          ? ''
          : 'v1beta';
    this.defaultHeaders = http.headers ? { ...http.headers } : {};
    this.fetchImpl = http.fetch ?? globalThis.fetch.bind(globalThis);

    this.models = {
      generateContentStream: (params) => this.generateContentStream(params),
      generateContent: (params) => this.generateContent(params),
    };
  }

  private async request(
    params: Record<string, unknown>,
    action: 'streamGenerateContent' | 'generateContent',
  ): Promise<{ response: Response; signal?: AbortSignal }> {
    const modelId = String(params.model ?? '');
    if (!modelId) {
      throw new Error('GoogleGenAI: model is required');
    }

    const config =
      params.config && typeof params.config === 'object'
        ? (params.config as Record<string, unknown>)
        : {};
    const perReqHttp =
      config.httpOptions && typeof config.httpOptions === 'object'
        ? (config.httpOptions as GoogleHttpOptions)
        : undefined;
    const signal = config.abortSignal as AbortSignal | undefined;

    const baseUrl = perReqHttp?.baseUrl ?? this.baseUrl;
    const apiVersion = perReqHttp?.apiVersion ?? this.apiVersion;
    const url = buildEndpointUrl(baseUrl, apiVersion, modelId, action);
    const body = buildRestRequestBody(params);

    const headers = mergeHeaderRecords(
      { 'content-type': 'application/json' },
      this.apiKey ? { 'x-goog-api-key': this.apiKey } : undefined,
      this.defaultHeaders,
      perReqHttp?.headers,
    );

    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw createApiHttpError(response.status, errText, response.headers);
    }

    return { response, signal };
  }

  private async generateContent(params: Record<string, unknown>): Promise<unknown> {
    const { response } = await this.request(params, 'generateContent');
    return await response.json();
  }

  private async generateContentStream(
    params: Record<string, unknown>,
  ): Promise<AsyncGenerator<unknown, void, void>> {
    const { response, signal } = await this.request(params, 'streamGenerateContent');
    if (!response.body) {
      throw new Error('GoogleGenAI: empty response body');
    }

    const streamBody = response.body;
    return (async function* () {
      for await (const ev of parseSseStream(streamBody, signal)) {
        const trimmed = ev.data.trim();
        if (!trimmed || trimmed === '[DONE]') continue;
        yield JSON.parse(trimmed);
      }
    })();
  }
}

export default GoogleGenAI;
