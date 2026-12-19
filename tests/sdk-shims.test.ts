import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  GoogleGenAI,
  FinishReason,
  FunctionCallingConfigMode,
  ThinkingLevel,
} from '../src/sdk-shims/google-genai';
import OpenAI from '../src/sdk-shims/openai';
import Anthropic from '../src/sdk-shims/anthropic';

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
        const apiErr = err as { status?: number; message?: string; headers?: Headers };
        assert.equal(apiErr.status, 429);
        assert.equal(apiErr.headers?.get('retry-after'), '2');
        assert.match(apiErr.message || '', /Too many requests/);
        return true;
      },
    );
  });
});
