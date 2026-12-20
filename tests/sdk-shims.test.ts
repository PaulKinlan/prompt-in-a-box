import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build as esbuild } from 'esbuild';

import {
  GoogleGenAI,
  FinishReason,
  FunctionCallingConfigMode,
  ThinkingLevel,
} from '../src/sdk-shims/google-genai';
import OpenAI from '../src/sdk-shims/openai';
import Anthropic from '../src/sdk-shims/anthropic';
import { composeAbortSignal, parseSseStream } from '../src/sdk-shims/sse';
import {
  SDK_SHIM_ALIASES,
  createPiAiMv3Plugin,
  assertNoSwDynamicChunkImports,
  resolveProviderDefines,
} from '../build.js';

function sseResponse(chunks: string[], status = 200, headers: Record<string, string> = {}): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(encoder.encode(c));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'content-type': 'text/event-stream', ...headers },
  });
}

describe('Browser-native SDK shims (src/sdk-shims/*)', () => {
  it('GoogleGenAI streams SSE chunks and formats Gemini REST body & headers accurately', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return sseResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"Hello "}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"world"}]},"finishReason":"STOP"}]}\n\n',
      ]);
    };

    assert.equal(FinishReason.STOP, 'STOP');
    assert.equal(FunctionCallingConfigMode.AUTO, 'AUTO');
    assert.equal(ThinkingLevel.HIGH, 'HIGH');

    const client = new GoogleGenAI({
      apiKey: 'AIza-test-key',
      httpOptions: {
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        apiVersion: '',
        fetch: mockFetch,
      },
    });

    const stream = await client.models.generateContentStream({
      model: 'gemini-4-hydrogen',
      contents: [{ role: 'user', parts: [{ text: 'Hi' }] }],
      config: {
        systemInstruction: 'Be concise.',
        temperature: 0.2,
        maxOutputTokens: 256,
        tools: [{ functionDeclarations: [{ name: 'tab_list' }] }, { googleSearch: {} }],
        toolConfig: {
          functionCallingConfig: { mode: FunctionCallingConfigMode.AUTO },
          includeServerSideToolInvocations: true,
        },
      },
    });

    const received: unknown[] = [];
    for await (const chunk of stream) {
      received.push(chunk);
    }

    assert.equal(
      capturedUrl,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse',
    );
    const headers = capturedInit?.headers as Record<string, string>;
    assert.equal(headers['x-goog-api-key'], 'AIza-test-key');

    const parsedBody = JSON.parse(String(capturedInit?.body));
    assert.deepEqual(parsedBody.systemInstruction, { parts: [{ text: 'Be concise.' }] });
    assert.equal(parsedBody.generationConfig.temperature, 0.2);
    assert.equal(parsedBody.generationConfig.maxOutputTokens, 256);
    assert.equal(parsedBody.toolConfig.includeServerSideToolInvocations, true);
    assert.equal(received.length, 2);
  });

  it('OpenAI responses.create().withResponse() streams SSE events and skips [DONE]', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers || {}) as Record<string, string>;
      return sseResponse([
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"OK"}\n\n',
        'data: [DONE]\n\n',
      ]);
    };

    const client = new OpenAI({
      apiKey: 'sk-test-openai',
      baseURL: 'https://api.openai.com/v1',
      dangerouslyAllowBrowser: true,
      fetch: mockFetch,
    });

    const { data, response } = await client.responses
      .create({ model: 'gpt-6.2-sol', input: 'ping', stream: true })
      .withResponse();

    assert.equal(capturedUrl, 'https://api.openai.com/v1/responses');
    assert.equal(capturedHeaders.authorization, 'Bearer sk-test-openai');
    assert.equal(response.status, 200);

    const events: unknown[] = [];
    for await (const ev of data as AsyncIterable<unknown>) {
      events.push(ev);
    }
    assert.deepEqual(events, [{ type: 'response.output_text.delta', delta: 'OK' }]);
  });

  it('Anthropic beta.messages.create().asResponse() moves betas to anthropic-beta header and surfaces HTTP errors', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers || {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body || '{}'));
      return sseResponse(['event: message_start\ndata: {"type":"message_start"}\n\n']);
    };

    const client = new Anthropic({
      apiKey: 'sk-ant-test',
      baseURL: 'https://api.anthropic.com',
      dangerouslyAllowBrowser: true,
      fetch: mockFetch,
      defaultHeaders: { 'anthropic-beta': 'prompt-caching-2024-07-31' },
    });

    const res = await client.beta.messages
      .create({
        model: 'claude-sonnet-5-5',
        max_tokens: 128,
        stream: true,
        betas: ['interleaved-thinking-2025-05-14'],
        messages: [{ role: 'user', content: 'hi' }],
      })
      .asResponse();

    assert.equal(capturedUrl, 'https://api.anthropic.com/v1/messages');
    assert.equal(capturedHeaders['x-api-key'], 'sk-ant-test');
    assert.equal(capturedHeaders['anthropic-dangerous-direct-browser-access'], 'true');
    assert.equal(
      capturedHeaders['anthropic-beta'],
      'prompt-caching-2024-07-31,interleaved-thinking-2025-05-14',
    );
    assert.equal('betas' in capturedBody, false);
    assert.equal(res.status, 200);

    // Non-2xx surfaces structured status/headers/error for pi-ai retry logic
    const errorClient = new Anthropic({
      apiKey: 'sk-ant-test',
      fetch: async () =>
        new Response(JSON.stringify({ error: { type: 'rate_limit_error', message: 'Too many requests' } }), {
          status: 429,
          headers: { 'retry-after': '2' },
        }),
    });

    await assert.rejects(
      () => errorClient.beta.messages.create({ model: 'claude-sonnet-5-5', messages: [] }).asResponse(),
      (err: unknown) => {
        const apiErr = err as {
          status?: number;
          message?: string;
          headers?: Headers;
          type?: string;
          error?: { error?: { type?: string } };
        };
        assert.ok(err instanceof Anthropic.APIError, 'must be instanceof Anthropic.APIError');
        assert.equal(apiErr.status, 429);
        assert.equal(apiErr.headers?.get('retry-after'), '2');
        assert.equal(apiErr.type, 'rate_limit_error');
        assert.equal(apiErr.error?.error?.type, 'rate_limit_error');
        assert.match(apiErr.message || '', /Too many requests/);
        return true;
      },
    );
  });

  it('invokes fetch without binding client `this` (Chrome WebIDL Illegal invocation guard) and surfaces APIError across all shims', async () => {
    const strictFetch = function (this: unknown, _url: RequestInfo | URL, _init?: RequestInit) {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'WorkerGlobalScope': Illegal invocation");
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({ error: { type: 'server_error', message: 'Upstream down' } }),
          {
            status: 500,
            headers: { 'content-type': 'application/json', 'request-id': 'req-123' },
          },
        ),
      );
    } as typeof fetch;

    const google = new GoogleGenAI({ apiKey: 'k', httpOptions: { fetch: strictFetch } });
    await assert.rejects(
      () => google.models.generateContentStream({ model: 'gemini-4-hydrogen', contents: [] }),
      (err: unknown) => {
        assert.ok(err instanceof GoogleGenAI.APIError);
        assert.equal(err.status, 500);
        assert.equal(err.requestID, 'req-123');
        return true;
      },
    );

    const openai = new OpenAI({ apiKey: 'k', fetch: strictFetch });
    await assert.rejects(
      () => openai.responses.create({ model: 'gpt-6.2-sol', input: 'hi' }).withResponse(),
      (err: unknown) => {
        assert.ok(err instanceof OpenAI.APIError);
        assert.equal(err.status, 500);
        assert.equal(err.requestID, 'req-123');
        return true;
      },
    );

    const anthropic = new Anthropic({ apiKey: 'k', fetch: strictFetch });
    await assert.rejects(
      () => anthropic.beta.messages.create({ model: 'claude-sonnet-5-5', messages: [] }).asResponse(),
      (err: unknown) => {
        assert.ok(err instanceof Anthropic.APIError);
        assert.equal(err.status, 500);
        assert.equal(err.requestID, 'req-123');
        return true;
      },
    );
  });

  it('handles CRLF chunk-split SSE streams and composeAbortSignal timeout cleanup', async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('event: de'));
        controller.enqueue(encoder.encode('lta\r\ndata: {"a":1}\r\n'));
        controller.enqueue(encoder.encode('\r\ndata: {"b":2}\r\n\r\n'));
        controller.close();
      },
    });
    const events: Array<{ event?: string; data: string }> = [];
    for await (const ev of parseSseStream(stream)) {
      events.push(ev);
    }
    assert.deepEqual(events, [
      { event: 'delta', data: '{"a":1}' },
      { data: '{"b":2}' },
    ]);

    const { signal, cleanup } = composeAbortSignal(undefined, 25);
    assert.equal(signal?.aborted, false);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(signal?.aborted, true);
    cleanup();
  });

  it('bundles real @earendil-works/pi-ai providers with SDK shims & zero SW dynamic chunk imports', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pib-shim-int-'));
    const origFetch = globalThis.fetch;
    try {
      const entrySource = `
        import { createModels } from '@earendil-works/pi-ai';
        import { googleProvider } from '@earendil-works/pi-ai/providers/google';
        import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
        import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
        export function makeModels() {
          const m = createModels();
          m.setProvider(googleProvider());
          m.setProvider(anthropicProvider());
          m.setProvider(openaiProvider());
          return m;
        }
      `;

      const outAll = join(dir, 'out-all');
      await esbuild({
        stdin: { contents: entrySource, resolveDir: process.cwd(), loader: 'ts', sourcefile: 'background.ts' },
        outdir: outAll,
        bundle: true,
        splitting: true,
        format: 'esm',
        platform: 'browser',
        target: ['chrome120'],
        chunkNames: 'chunks/[name]-[hash]',
        alias: SDK_SHIM_ALIASES,
        plugins: [createPiAiMv3Plugin({})],
        logLevel: 'silent',
      });

      if (readdirSync(outAll).includes('stdin.js')) {
        renameSync(join(outAll, 'stdin.js'), join(outAll, 'background.js'));
      }
      assertNoSwDynamicChunkImports(outAll);

      const mod = (await import(pathToFileURL(join(outAll, 'background.js')).href)) as {
        makeModels: () => {
          getModel: (p: string, id: string) => Record<string, unknown> | undefined;
          streamSimple: (
            model: Record<string, unknown>,
            ctx: Record<string, unknown>,
            opts: Record<string, unknown>,
          ) => AsyncIterable<Record<string, unknown>> & { result: () => Promise<Record<string, unknown>> };
        };
      };
      const models = mod.makeModels();

      // 1. Google SSE stream + 429 retry
      let googleCalls = 0;
      globalThis.fetch = (async () => {
        googleCalls++;
        if (googleCalls === 1) {
          return new Response(
            JSON.stringify({ error: { code: 429, message: 'Rate limited' } }),
            { status: 429, headers: { 'retry-after-ms': '5' } },
          );
        }
        return sseResponse([
          'data: {"candidates":[{"content":{"parts":[{"text":"hi from google"}]},"finishReason":"STOP"}]}\n\n',
        ]);
      }) as typeof fetch;

      const googleModel = models.getModel('google', 'gemini-4-hydrogen');
      assert.ok(googleModel);
      const googleStream = models.streamSimple(
        googleModel,
        { systemPrompt: 'test', messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }] },
        { apiKey: 'AIza-test', maxRetries: 2 },
      );
      const googleRes = await googleStream.result();
      assert.equal(googleCalls, 2);
      assert.equal(googleRes.stopReason, 'stop');

      // 2. Anthropic 400 invalid_request_error must NOT throw TypeError on instanceof Anthropic.APIError
      globalThis.fetch = (async () => {
        return new Response(
          JSON.stringify({
            type: 'error',
            error: {
              type: 'invalid_request_error',
              message: 'Bad request payload',
            },
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch;

      const anthropicModel = models.getModel('anthropic', 'claude-sonnet-5-5');
      assert.ok(anthropicModel);
      const antStream = models.streamSimple(
        anthropicModel,
        {
          systemPrompt: 'test',
          messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }],
          tools: [{ name: 't1', description: 'd', parameters: { type: 'object', properties: {} } }],
        },
        { apiKey: 'sk-ant-test', maxRetries: 0 },
      );
      const antRes = await antStream.result();
      assert.equal(antRes.stopReason, 'error');
      assert.doesNotMatch(String(antRes.errorMessage || ''), /Right-hand side of 'instanceof'/);
      assert.match(String(antRes.errorMessage || ''), /Bad request payload/);

      // 3. Anthropic mid-stream abort propagates through composed timeout signal
      const abortCtrl = new AbortController();
      let streamAborted = false;
      const slowAnthropic = new Anthropic({
        apiKey: 'sk-ant-test',
        fetch: async (_url, init) => {
          const sig = init?.signal;
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              const enc = new TextEncoder();
              controller.enqueue(enc.encode('event: message_start\ndata: {"type":"message_start"}\n\n'));
              sig?.addEventListener('abort', () => {
                streamAborted = true;
                controller.error(new DOMException('Aborted', 'AbortError'));
              });
            },
          });
          return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
        },
      });
      const slowRes = await slowAnthropic.beta.messages
        .create({ model: 'claude-sonnet-5-5', stream: true, messages: [] }, { signal: abortCtrl.signal, timeout: 10_000 })
        .asResponse();
      const slowReader = slowRes.body!.getReader();
      await slowReader.read();
      abortCtrl.abort();
      await assert.rejects(() => slowReader.read());
      assert.equal(streamAborted, true);

      // 4. OpenAI Responses SSE + 503 retry
      let openaiCalls = 0;
      globalThis.fetch = (async () => {
        openaiCalls++;
        if (openaiCalls === 1) {
          return new Response(
            JSON.stringify({ error: { message: 'Temporary overload' } }),
            { status: 503, headers: { 'retry-after-ms': '5' } },
          );
        }
        return sseResponse([
          'event: response.created\ndata: {"type":"response.created","response":{"id":"r1","status":"in_progress","output":[]}}\n\n',
          'event: response.completed\ndata: {"type":"response.completed","response":{"id":"r1","status":"completed","output":[],"usage":{"input_tokens":1,"output_tokens":1,"total_tokens":2}}}\n\n',
        ]);
      }) as typeof fetch;

      const openaiModel = models.getModel('openai', 'gpt-6.2-sol');
      assert.ok(openaiModel);
      const openaiStream = models.streamSimple(
        openaiModel,
        { systemPrompt: 'test', messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }] },
        { apiKey: 'sk-test', maxRetries: 2 },
      );
      const openaiRes = await openaiStream.result();
      assert.equal(openaiCalls, 2);
      assert.equal(openaiRes.stopReason, 'stop');

      // 5. Provider pruning emits zero Anthropic/OpenAI chunks when only Google is enabled
      const googleOnlyDefines = resolveProviderDefines({
        providers: { default: 'google', allowed: ['google'] },
      });
      const outGoogleOnly = join(dir, 'out-google-only');
      await esbuild({
        stdin: { contents: entrySource, resolveDir: process.cwd(), loader: 'ts', sourcefile: 'background.ts' },
        outdir: outGoogleOnly,
        bundle: true,
        splitting: true,
        format: 'esm',
        platform: 'browser',
        target: ['chrome120'],
        chunkNames: 'chunks/[name]-[hash]',
        alias: SDK_SHIM_ALIASES,
        define: googleOnlyDefines,
        plugins: [createPiAiMv3Plugin(googleOnlyDefines)],
        logLevel: 'silent',
      });
      assertNoSwDynamicChunkImports(outGoogleOnly);
      const outFiles = readdirSync(outGoogleOnly).flatMap((f) => {
        if (f === 'chunks') return readdirSync(join(outGoogleOnly, 'chunks')).map((c) => `chunks/${c}`);
        return [f];
      });
      const combined = outFiles
        .filter((f) => f.endsWith('.js'))
        .map((f) => readFileSync(join(outGoogleOnly, f), 'utf8'))
        .join('\n');
      assert.equal(outFiles.some((f) => /anthropic|openai/i.test(f)), false);
      assert.equal(combined.includes('api.anthropic.com'), false);
      assert.equal(combined.includes('api.openai.com'), false);
    } finally {
      globalThis.fetch = origFetch;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
