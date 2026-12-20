import { compile, type Schema, type Static } from '@earendil-works/pi-schema';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

export interface ToolExecuteOptions {
  toolCallId?: string;
  signal?: AbortSignal;
}

export type ToolValidationResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export interface ToolDefinition<TParams extends Schema = Schema<any>> {
  description: string;
  parameters: TParams;
  execute: (args: Static<TParams>, options?: ToolExecuteOptions) => Promise<unknown>;
  validate: (args: unknown) => ToolValidationResult<Static<TParams>>;
}

export type ToolRegistry = Record<string, ToolDefinition<any>>;

/**
 * Defines a Chrome extension tool backed by zero-eval `@earendil-works/pi-schema`.
 */
function createCoercingValidator<TParams extends Schema>(parameters: TParams) {
  return compile(parameters, { coerce: true });
}

export function defineTool<TParams extends Schema>(spec: {
  description: string;
  parameters: TParams;
  execute: (args: Static<TParams>, options?: ToolExecuteOptions) => Promise<unknown>;
}): ToolDefinition<TParams> {
  let validator: ReturnType<typeof createCoercingValidator<TParams>> | null = null;
  return {
    description: spec.description,
    parameters: spec.parameters,
    execute: spec.execute,
    validate(args: unknown): ToolValidationResult<Static<TParams>> {
      if (!validator) {
        validator = createCoercingValidator(spec.parameters);
      }
      const parsed = validator.parse(args ?? {});
      if (parsed.ok) {
        return { ok: true, data: parsed.value };
      }
      const msg = parsed.errors
        .slice(0, 5)
        .map((e) => (e.path ? `${e.path}: ${e.message}` : e.message))
        .join('; ');
      return { ok: false, error: msg || 'Invalid tool arguments' };
    },
  };
}

function serializeToolOutput(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return 'ok';
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Converts a `ToolRegistry` map into native `@earendil-works/pi-agent-core` `AgentTool[]`.
 */
export function toPiAgentTools(registry: ToolRegistry): AgentTool<any>[] {
  return Object.entries(registry).map(([name, def]) => ({
    name,
    label: name,
    description: def.description,
    parameters: def.parameters,
    execute: async (
      toolCallId: string,
      params: unknown,
      signal?: AbortSignal,
    ): Promise<AgentToolResult<unknown>> => {
      const checked = def.validate(params);
      if (!checked.ok) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: checked.error }) }],
          details: { ok: false, error: checked.error },
          isError: true,
        };
      }
      const result = await def.execute(checked.data, { toolCallId, signal });
      const isError =
        Boolean(
          result &&
            typeof result === 'object' &&
            'ok' in result &&
            (result as { ok?: unknown }).ok === false,
        );
      return {
        content: [{ type: 'text', text: serializeToolOutput(result) }],
        details: result,
        ...(isError ? { isError: true } : {}),
      };
    },
  }));
}
