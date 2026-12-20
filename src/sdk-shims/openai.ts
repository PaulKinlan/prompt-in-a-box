/**
 * Browser-native fetch shim for `openai` used by `@earendil-works/pi-ai`.
 *
 * Replaces ~385 KB (minified) of `openai` with a ~110-line native `fetch` +
 * SSE client implementing `responses.create(...).withResponse()` and
 * `chat.completions.create(...).withResponse()`.
 */

import {
  APIError,
  bindFetch,
  composeAbortSignal,
  createApiHttpError,
  mergeHeaderRecords,
  parseSseStream,
  wrapNetworkError,
} from './sse';

export { APIError } from './sse';

export interface OpenAIClientOptions {
  apiKey?: string | null;
  baseURL?: string;
  defaultHeaders?: Record<string, string | null | undefined>;
  dangerouslyAllowBrowser?: boolean;
  fetch?: typeof globalThis.fetch;
}

export interface OpenAIRequestOptions {
  signal?: AbortSignal;
  timeout?: number;
  headers?: Record<string, string | null | undefined>;
  maxRetries?: number;
}

interface OpenAIPromise<T> extends PromiseLike<T> {
  withResponse: () => Promise<{ data: T; response: Response }>;
  asResponse: () => Promise<Response>;
  catch: Promise<T>['catch'];
  finally: Promise<T>['finally'];
}

function makeOpenAIPromise<T>(
  run: () => Promise<{ data: T; response: Response }>,
): OpenAIPromise<T> {
  let cached: Promise<{ data: T; response: Response }> | null = null;
  const exec = () => {
    if (!cached) cached = run();
    return cached;
  };
  let dataPromise: Promise<T> | null = null;
  const getData = () => {
    if (!dataPromise) dataPromise = exec().then((r) => r.data);
    return dataPromise;
  };
  return {
    then: (onfulfilled, onrejected) => getData().then(onfulfilled, onrejected),
    catch: (onrejected) => getData().catch(onrejected),
    finally: (onfinally) => getData().finally(onfinally),
    withResponse: () => exec(),
    asResponse: () => exec().then((r) => r.response),
  };
}

export class OpenAI {
  static APIError = APIError;

  private readonly apiKey: string | null;
  private readonly baseURL: string;
  private readonly defaultHeaders: Record<string, string | null | undefined>;
  private readonly fetchImpl: typeof globalThis.fetch;

  public readonly responses: {
    create: (params: Record<string, unknown>, options?: OpenAIRequestOptions) => OpenAIPromise<unknown>;
  };

  public readonly chat: {
    completions: {
      create: (params: Record<string, unknown>, options?: OpenAIRequestOptions) => OpenAIPromise<unknown>;
    };
  };

  constructor(options: OpenAIClientOptions = {}) {
    this.apiKey = options.apiKey ?? null;
    this.baseURL = (options.baseURL || 'https://api.openai.com/v1').replace(/\/+$/, '');
    this.defaultHeaders = options.defaultHeaders ? { ...options.defaultHeaders } : {};
    this.fetchImpl = bindFetch(options.fetch);

    this.responses = {
      create: (params, requestOptions) => this.postJson('/responses', params, requestOptions),
    };

    this.chat = {
      completions: {
        create: (params, requestOptions) =>
          this.postJson('/chat/completions', params, requestOptions),
      },
    };
  }

  private postJson(
    path: string,
    params: Record<string, unknown>,
    requestOptions: OpenAIRequestOptions = {},
  ): OpenAIPromise<unknown> {
    return makeOpenAIPromise(async () => {
      const url = `${this.baseURL}${path}`;
      const isStream = params.stream === true;
      const headers = mergeHeaderRecords(
        {
          'content-type': 'application/json',
          accept: isStream ? 'text/event-stream' : 'application/json',
        },
        this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : undefined,
        this.defaultHeaders,
        requestOptions.headers,
      );

      const { signal, clearHeaderTimeout, cleanup } = composeAbortSignal(
        requestOptions.signal,
        requestOptions.timeout,
      );

      const fetchFn = this.fetchImpl;
      let response: Response;
      try {
        response = await fetchFn(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(params),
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

      if (!isStream) {
        try {
          const data = await response.json();
          return { data, response };
        } finally {
          cleanup();
        }
      }

      if (!response.body) {
        cleanup();
        throw new Error('OpenAI: empty streaming response body');
      }

      // Headers arrived; clear header timeout while keeping parent abort forwarding active
      clearHeaderTimeout();
      const streamBody = response.body;
      const asyncIter = (async function* () {
        try {
          for await (const ev of parseSseStream(streamBody, signal)) {
            const trimmed = ev.data.trim();
            if (!trimmed || trimmed === '[DONE]') continue;
            yield JSON.parse(trimmed);
          }
        } finally {
          cleanup();
        }
      })();

      return { data: asyncIter, response };
    });
  }
}

export class AzureOpenAI extends OpenAI {}

export default OpenAI;
