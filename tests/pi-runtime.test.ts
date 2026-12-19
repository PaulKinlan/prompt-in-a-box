import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createModels,
  fauxProvider,
  fauxAssistantMessage,
  fauxToolCall,
  fauxText,
} from '@earendil-works/pi-ai';
import { Agent, type AgentEvent } from '@earendil-works/pi-agent-core';
import { obj, str, num, bool, opt } from '@earendil-works/pi-schema';

import { defineTool, toPiAgentTools } from '../src/tools/define';
import {
  ALL_PROVIDER_TOOL_NAMES,
  getEnabledProviderToolNames,
  withNativeProviderTools,
  extractGoogleChunkNativeData,
} from '../src/provider-tools';
import {
  createExtensionModels,
  resolveExtensionModel,
  runPiAgentLoop,
} from '../src/pi-runtime';

describe('src/tools/define (defineTool & toPiAgentTools)', () => {
  it('validates arguments, coerces loose primitive types, and executes tools', async () => {
    const received: Array<{ count: number; enabled: boolean; label?: string }> = [];
    const sampleTool = defineTool({
      description: 'Sample tool for coercion testing.',
      parameters: obj({
        count: num({ description: 'Item count' }),
        enabled: bool({ description: 'Enable flag' }),
        label: opt(str({ description: 'Optional label' })),
      }),
      execute: async (args) => {
        received.push(args);
        return { ok: true, doubled: args.count * 2, enabled: args.enabled };
      },
    });

    const parsed = sampleTool.validate({ count: '42', enabled: 'true' });
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.strictEqual(parsed.data.count, 42);
      assert.strictEqual(parsed.data.enabled, true);
    }

    const [agentTool] = toPiAgentTools({ sample_tool: sampleTool });
    assert.equal(agentTool.name, 'sample_tool');
    assert.equal(agentTool.label, 'sample_tool');
    assert.equal(agentTool.description, 'Sample tool for coercion testing.');

    const res = await agentTool.execute('call_1', { count: '21', enabled: 'true', label: 'ok' });
    assert.equal(res.isError, undefined);
    assert.deepEqual(received, [{ count: 21, enabled: true, label: 'ok' }]);
    assert.deepEqual(res.details, { ok: true, doubled: 42, enabled: true });
    assert.equal(res.content[0]?.type, 'text');
    assert.equal(
      res.content[0]?.type === 'text' ? res.content[0].text : '',
      JSON.stringify({ ok: true, doubled: 42, enabled: true }),
    );
  });

  it('rejects missing required fields and invalid types with isError: true', async () => {
    let executed = false;
    const strictTool = defineTool({
      description: 'Requires a numeric id and non-empty name.',
      parameters: obj({
        id: num(),
        name: str({ minLength: 1 }),
      }),
      execute: async () => {
        executed = true;
        return { ok: true };
      },
    });

    const missing = strictTool.validate({ id: 5 });
    assert.equal(missing.ok, false);

    const wrongType = strictTool.validate({ id: 'not-a-number', name: 'abc' });
    assert.equal(wrongType.ok, false);

    const [agentTool] = toPiAgentTools({ strict_tool: strictTool });
    const res = await agentTool.execute('call_bad', { id: 'not-a-number' });
    assert.equal(executed, false);
    assert.equal(res.isError, true);
    assert.equal((res.details as { ok?: boolean }).ok, false);
  });

  it('marks AgentToolResult with isError: true when execute returns { ok: false }', async () => {
    const failingTool = defineTool({
      description: 'Returns a structured failure object.',
      parameters: obj({ path: str() }),
      execute: async ({ path }) => ({ ok: false, error: `Permission denied: ${path}` }),
    });

    const [agentTool] = toPiAgentTools({ failing_tool: failingTool });
    const res = await agentTool.execute('call_fail', { path: '/secret' });
    assert.equal(res.isError, true);
    assert.deepEqual(res.details, { ok: false, error: 'Permission denied: /secret' });
  });
});

describe('src/provider-tools (withNativeProviderTools & extractGoogleChunkNativeData)', () => {
  it('exposes expected canonical provider tool names', () => {
    assert.deepEqual([...ALL_PROVIDER_TOOL_NAMES], [
      'web_search',
      'web_fetch',
      'code_execution',
      'google_search',
      'url_context',
    ]);
  });

  it('injects Anthropic native tools (2026 versions for Claude 4.6+) and respects disabled list', () => {
    const basePayload = {
      model: 'claude-sonnet-4-6',
      tools: [{ name: 'tab_list', description: 'List tabs', input_schema: { type: 'object' } }],
    };

    const allEnabled = getEnabledProviderToolNames('anthropic');
    const injected = withNativeProviderTools(
      basePayload,
      'anthropic-messages',
      'claude-sonnet-4-6',
      allEnabled,
    ) as { tools: Array<{ type?: string; name?: string }> };

    // Original payload must not be mutated
    assert.equal(basePayload.tools.length, 1);

    const types = injected.tools.map((t) => t.type).filter(Boolean);
    assert.deepEqual(types, [
      'web_search_20260209',
      'web_fetch_20260209',
      'code_execution_20260120',
    ]);

    const withDisabled = getEnabledProviderToolNames('anthropic', ['web_fetch', 'code_execution']);
    const filtered = withNativeProviderTools(
      basePayload,
      'anthropic-messages',
      'claude-sonnet-4-6',
      withDisabled,
    ) as { tools: Array<{ type?: string; name?: string }> };
    assert.deepEqual(
      filtered.tools.map((t) => t.type).filter(Boolean),
      ['web_search_20260209'],
    );
  });

  it('injects OpenAI web_search native tool and respects disabled list', () => {
    const basePayload = { model: 'gpt-5.4', tools: [] };
    const enabled = getEnabledProviderToolNames('openai');
    const injected = withNativeProviderTools(
      basePayload,
      'openai-responses',
      'gpt-5.4',
      enabled,
    ) as { tools: Array<{ type: string }> };

    assert.deepEqual(injected.tools, [{ type: 'web_search' }]);

    const disabled = getEnabledProviderToolNames('openai', ['web_search']);
    const unchanged = withNativeProviderTools(
      basePayload,
      'openai-responses',
      'gpt-5.4',
      disabled,
    );
    assert.strictEqual(unchanged, basePayload);
  });

  it('injects Google googleSearch, urlContext, and codeExecution into config.tools and respects disabled list', () => {
    const basePayload = {
      model: 'gemini-3.5-flash',
      config: {
        tools: [{ functionDeclarations: [{ name: 'tab_list' }] }],
      },
    };

    const allEnabled = getEnabledProviderToolNames('google');
    const injected = withNativeProviderTools(
      basePayload,
      'google-generative-ai',
      'gemini-3.5-flash',
      allEnabled,
    ) as {
      config: {
        tools: Array<Record<string, unknown>>;
        toolConfig?: { includeServerSideToolInvocations?: boolean };
      };
    };

    // Does not mutate basePayload
    assert.equal(basePayload.config.tools.length, 1);
    assert.equal(injected.config.tools.length, 4);
    assert.ok(injected.config.tools.some((t) => 'googleSearch' in t));
    assert.ok(injected.config.tools.some((t) => 'urlContext' in t));
    assert.ok(injected.config.tools.some((t) => 'codeExecution' in t));
    assert.equal(injected.config.toolConfig?.includeServerSideToolInvocations, true);

    const partial = getEnabledProviderToolNames('google', ['url_context', 'code_execution']);
    const filtered = withNativeProviderTools(
      basePayload,
      'google-generative-ai',
      'gemini-3.5-flash',
      partial,
    ) as { config: { tools: Array<Record<string, unknown>> } };
    assert.equal(filtered.config.tools.length, 2);
    assert.ok(filtered.config.tools.some((t) => 'googleSearch' in t));
    assert.equal(filtered.config.tools.some((t) => 'urlContext' in t), false);
    assert.equal(filtered.config.tools.some((t) => 'codeExecution' in t), false);
  });

  it('extracts executableCode, codeExecutionResult, and groundingMetadata from Google chunks', () => {
    const chunk = {
      candidates: [
        {
          content: {
            parts: [
              {
                executableCode: {
                  language: 'PYTHON',
                  code: 'print(6 * 7)',
                },
              },
              {
                codeExecutionResult: {
                  outcome: 'OUTCOME_OK',
                  output: '42\n',
                },
              },
            ],
          },
          groundingMetadata: {
            webSearchQueries: ['chrome mv3 service worker', 'chrome mv3 service worker', 'pi sdk'],
            groundingChunks: [
              { web: { title: 'Chrome Extensions Docs', uri: 'https://developer.chrome.com/docs/extensions' } },
              { web: { title: 'Duplicate Entry', uri: 'https://developer.chrome.com/docs/extensions' } },
              { web: { uri: 'https://example.com/no-title' } },
            ],
          },
        },
      ],
    };

    const extracted = extractGoogleChunkNativeData(chunk);
    assert.deepEqual(extracted.executableCodes, [{ language: 'PYTHON', code: 'print(6 * 7)' }]);
    assert.deepEqual(extracted.codeExecutionResults, [{ outcome: 'OUTCOME_OK', output: '42\n' }]);
    assert.deepEqual(extracted.webSearchQueries, ['chrome mv3 service worker', 'pi sdk']);
    assert.deepEqual(extracted.groundingSources, [
      { title: 'Chrome Extensions Docs', uri: 'https://developer.chrome.com/docs/extensions' },
      { uri: 'https://example.com/no-title' },
    ]);

    const empty = extractGoogleChunkNativeData(null);
    assert.deepEqual(empty, {
      executableCodes: [],
      codeExecutionResults: [],
      webSearchQueries: [],
      groundingSources: [],
    });
  });
});

describe('src/pi-runtime (models, runPiAgentLoop & Agent with fauxProvider)', () => {
  it('registers extension providers and resolves both catalog and ad-hoc models', () => {
    const models = createExtensionModels();
    assert.ok(models.getProvider('google'));
    assert.ok(models.getProvider('anthropic'));
    assert.ok(models.getProvider('openai'));

    const adHoc = resolveExtensionModel(models, 'anthropic', 'claude-sonnet-5-5-custom');
    assert.equal(adHoc.provider, 'anthropic');
    assert.equal(adHoc.api, 'anthropic-messages');
    assert.equal(adHoc.id, 'claude-sonnet-5-5-custom');
    assert.ok(adHoc.cost.input > 0);
  });

  it('executes multi-turn tool calls in runPiAgentLoop and fires lifecycle hooks', async () => {
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);

    const executedCalls: Array<{ a: number; b: number }> = [];
    const addTool = defineTool({
      description: 'Add two numbers.',
      parameters: obj({
        a: num(),
        b: num(),
      }),
      execute: async ({ a, b }) => {
        executedCalls.push({ a, b });
        return { ok: true, sum: a + b };
      },
    });

    faux.setResponses([
      fauxAssistantMessage(fauxToolCall('add_numbers', { a: '19', b: '23' }, { id: 'tc_1' }), {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage(fauxText('The sum is 42.'), { stopReason: 'stop' }),
    ]);

    const stepStarts: number[] = [];
    const preTools: string[] = [];
    const postTools: Array<{ name: string; isError: boolean; result: unknown }> = [];
    let completedEvent: { result: string; totalSteps: number } | undefined;

    const result = await runPiAgentLoop({
      models,
      model: faux.getModel(),
      apiKey: 'test-key',
      systemPrompt: 'You are a calculator.',
      userMessage: 'Add 19 and 23.',
      tools: toPiAgentTools({ add_numbers: addTool }),
      maxIterations: 5,
      hooks: {
        onStepStart: (ev) => {
          stepStarts.push(ev.step);
        },
        onPreToolUse: (ev) => {
          preTools.push(ev.toolName);
          return { decision: 'allow' };
        },
        onPostToolUse: (ev) => {
          postTools.push({ name: ev.toolName, isError: ev.isError, result: ev.result });
        },
        onComplete: (ev) => {
          completedEvent = { result: ev.result, totalSteps: ev.totalSteps };
        },
      },
    });

    assert.equal(result.text, 'The sum is 42.');
    assert.equal(result.steps, 2);
    assert.equal(faux.state.callCount, 2);
    assert.deepEqual(executedCalls, [{ a: 19, b: 23 }]);
    assert.deepEqual(stepStarts, [0, 1]);
    assert.deepEqual(preTools, ['add_numbers']);
    assert.deepEqual(postTools, [{ name: 'add_numbers', isError: false, result: { ok: true, sum: 42 } }]);
    assert.deepEqual(completedEvent, { result: 'The sum is 42.', totalSteps: 2 });
  });

  it('enforces maxIterations cap cleanly without infinite looping', async () => {
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);

    const pingTool = defineTool({
      description: 'Return pong.',
      parameters: obj({}),
      execute: async () => ({ ok: true, reply: 'pong' }),
    });

    faux.setResponses([
      fauxAssistantMessage(fauxToolCall('ping', {}, { id: 'tc_1' }), { stopReason: 'toolUse' }),
      fauxAssistantMessage(fauxToolCall('ping', {}, { id: 'tc_2' }), { stopReason: 'toolUse' }),
      fauxAssistantMessage(fauxToolCall('ping', {}, { id: 'tc_3' }), { stopReason: 'toolUse' }),
      fauxAssistantMessage(fauxText('Should never reach this turn.'), { stopReason: 'stop' }),
    ]);

    const result = await runPiAgentLoop({
      models,
      model: faux.getModel(),
      apiKey: 'test-key',
      systemPrompt: 'Loop test.',
      userMessage: 'Keep pinging.',
      tools: toPiAgentTools({ ping: pingTool }),
      maxIterations: 2,
    });

    assert.equal(result.steps, 2);
    assert.equal(faux.state.callCount, 2);
  });

  it('aborts cleanly without hanging when given a pre-aborted AbortSignal', async () => {
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);
    faux.setResponses([fauxAssistantMessage(fauxText('Should not run.'))]);

    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      () =>
        runPiAgentLoop({
          models,
          model: faux.getModel(),
          apiKey: 'test-key',
          systemPrompt: 'Abort test.',
          userMessage: 'Hello',
          tools: [],
          signal: controller.signal,
        }),
      /Run stopped by user/,
    );
    assert.equal(faux.state.callCount, 0);
  });

  it('drives @earendil-works/pi-agent-core Agent directly with fauxProvider and emits lifecycle events', async () => {
    const faux = fauxProvider();
    const models = createModels();
    models.setProvider(faux.provider);

    const echoTool = defineTool({
      description: 'Echoes text.',
      parameters: obj({ message: str() }),
      execute: async ({ message }) => ({ echoed: message }),
    });

    faux.setResponses([
      fauxAssistantMessage(fauxToolCall('echo', { message: 'hello' }, { id: 'echo_1' }), {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage(fauxText('Echo complete: hello'), { stopReason: 'stop' }),
    ]);

    const agent = new Agent({
      initialState: {
        systemPrompt: 'Echo assistant.',
        model: faux.getModel(),
        tools: toPiAgentTools({ echo: echoTool }),
      },
      streamFn: (model, context, options) => models.streamSimple(model, context, options),
    });

    const eventTypes: AgentEvent['type'][] = [];
    agent.subscribe((ev) => {
      eventTypes.push(ev.type);
    });

    await agent.prompt('Please echo hello');

    assert.ok(eventTypes.includes('agent_start'));
    assert.ok(eventTypes.includes('tool_execution_start'));
    assert.ok(eventTypes.includes('tool_execution_end'));
    assert.ok(eventTypes.includes('agent_end'));
    assert.equal(faux.state.callCount, 2);
  });
});
