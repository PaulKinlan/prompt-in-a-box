/**
 * Browser-native fetch shim for `@anthropic-ai/sdk` used by `@earendil-works/pi-ai`.
 *
 * Replaces ~189 KB (minified) of `@anthropic-ai/sdk` + `standardwebhooks` with
 * a ~100-line native `fetch` client implementing `beta.messages.create().asResponse()`
 * (since `pi-ai/dist/api/anthropic-messages.js` already ships its own SSE parser!).
 */

import {
  APIError,
  bindFetch,
  composeAbortSignal,
  createApiHttpError,
  mergeHeaderRecords,
  wrapNetworkError,
} from './sse';

export { APIError } from './sse';

export interface AnthropicClientOptions {
  apiKey?: string | null;
  authToken?: string | null;
  baseURL?: string;
  defaultHeaders?: Record<string, string | null | undefined>;
  dangerouslyAllowBrowser?: boolean;
  fetch?: typeof globalThis.fetch;
  config?: unknown;
}

export interface AnthropicRequestOptions {
  signal?: AbortSignal;
  timeout?: number;
  headers?: Record<string, string | null | undefined>;
  maxRetries?: number;
}

interface AnthropicPromise<T> extends PromiseLike<T> {
  asResponse: () => Promise<Response>;
  withResponse: () => Promise<{ data: T; response: Response }>;
  catch: Promise<T>['catch'];
  finally: Promise<T>['finally'];
}

function makeAnthropicPromise(
  runResponse: () => Promise<Response>,
): AnthropicPromise<unknown> {
  let cached: Promise<Response> | null = null;
  const exec = () => {
    if (!cached) cached = runResponse();
    return cached;
  };
  let jsonPromise: Promise<unknown> | null = null;
  const getJson = () => {
    if (!jsonPromise) jsonPromise = exec().then((res) => res.json());
    return jsonPromise;
  };
  return {
    then: (onfulfilled, onrejected) => getJson().then(onfulfilled, onrejected),
    catch: (onrejected) => getJson().catch(onrejected),
    finally: (onfinally) => getJson().finally(onfinally),
    asResponse: () => exec(),
    withResponse: async () => {
      const response = await exec();
      const data = await response.json();
      return { data, response };
    },
  };
}

function mergeBetaHeader(existing: string | undefined, betas: unknown): string | undefined {
  const parts = new Set<string>();
  if (typeof existing === 'string') {
    for (const p of existing.split(',')) {
      const trimmed = p.trim();
      if (trimmed) parts.add(trimmed);
    }
  }
  if (Array.isArray(betas)) {
    for (const b of betas) {
      if (typeof b === 'string' && b.trim()) {
        parts.add(b.trim());
      }
    }
  }
  return parts.size > 0 ? Array.from(parts).join(',') : undefined;
}

export class Anthropic {
  static APIError = APIError;

  protected readonly options: AnthropicClientOptions;

  public readonly messages: {
    create: (body: Record<string, unknown>, requestOptions?: AnthropicRequestOptions) => AnthropicPromise<unknown>;
  };

  public readonly beta: {
    messages: {
      create: (body: Record<string, unknown>, requestOptions?: AnthropicRequestOptions) => AnthropicPromise<unknown>;
    };
  };

  constructor(options: AnthropicClientOptions = {}) {
    this.options = { ...options };

    const createFn = (
      body: Record<string, unknown>,
      requestOptions?: AnthropicRequestOptions,
    ) => this.postMessages(body, requestOptions);

    this.messages = { create: createFn };
    this.beta = { messages: { create: createFn } };
  }

  protected _shouldResolveDefaultCredentials(): boolean {
    return false;
  }

  public withOptions(override: Partial<AnthropicClientOptions>): Anthropic {
    return new Anthropic({
      ...this.options,
      ...override,
      defaultHeaders: {
        ...(this.options.defaultHeaders ?? {}),
        ...(override.defaultHeaders ?? {}),
      },
    });
  }

  private postMessages(
    rawBody: Record<string, unknown>,
    requestOptions: AnthropicRequestOptions = {},
  ): AnthropicPromise<unknown> {
    return makeAnthropicPromise(async () => {
      const baseURL = (this.options.baseURL || 'https://api.anthropic.com').replace(/\/+$/, '');
      const url = baseURL.endsWith('/v1') ? `${baseURL}/messages` : `${baseURL}/v1/messages`;

      // Anthropic's beta.messages.create extracts `betas` out of JSON body into `anthropic-beta` header
      const { betas, ...jsonBody } = rawBody;

      const headers = mergeHeaderRecords(
        {
          'content-type': 'application/json',
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        this.options.apiKey ? { 'x-api-key': this.options.apiKey } : undefined,
        this.options.authToken ? { authorization: `Bearer ${this.options.authToken}` } : undefined,
        this.options.defaultHeaders,
        requestOptions.headers,
      );

      const existingBetaKey = Object.keys(headers).find(
        (k) => k.toLowerCase() === 'anthropic-beta',
      );
      const mergedBeta = mergeBetaHeader(
        existingBetaKey ? headers[existingBetaKey] : undefined,
        betas,
      );
      if (mergedBeta) {
        if (existingBetaKey && existingBetaKey !== 'anthropic-beta') {
          delete headers[existingBetaKey];
        }
        headers['anthropic-beta'] = mergedBeta;
      }

      const fetchFn = bindFetch(this.options.fetch);
      const { signal, clearHeaderTimeout, cleanup } = composeAbortSignal(
        requestOptions.signal,
        requestOptions.timeout,
      );

      let response: Response;
      try {
        response = await fetchFn(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(jsonBody),
          signal,
        });
      } catch (err) {
        cleanup();
        throw wrapNetworkError(err);
      }

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        cleanup();
        throw createApiHttpError(response.status, errText, response.headers);
      }

      // Clear the initial header timeout while keeping parent AbortSignal forwarding
      // active until the caller finishes consuming or cancels the stream.
      clearHeaderTimeout();
      if (response.body && requestOptions.signal) {
        const origBody = response.body;
        const wrappedBody = new ReadableStream<Uint8Array>({
          async start(controller) {
            const reader = origBody.getReader();
            try {
              while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                controller.enqueue(value);
              }
              controller.close();
            } catch (err) {
              controller.error(err);
            } finally {
              cleanup();
              reader.releaseLock();
            }
          },
          cancel(reason) {
            cleanup();
            return origBody.cancel(reason);
          },
        });
        return new Response(wrappedBody, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      }
      if (!response.body) {
        cleanup();
      }
      return response;
    });
  }
}

export default Anthropic;
