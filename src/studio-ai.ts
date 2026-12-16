/**
 * In-Browser AI Architect for Prompt in a Box Studio
 *
 * Provides multimodal inspiration analysis, extension scaffolding, and
 * iterative prompt refinement directly within the Chrome Extension.
 */

import {
  createModels,
  type Api,
  type AssistantMessage,
  type ImageContent,
  type Message,
  type Model,
  type MutableModels,
  type TextContent,
  type ThinkingLevel,
  type UserMessage,
} from '@earendil-works/pi-ai';
import { googleProvider } from '@earendil-works/pi-ai/providers/google';
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import {
  arr,
  bool,
  compile,
  num,
  obj,
  oneOf,
  opt,
  str,
  union,
  type Schema,
  type Static,
} from '@earendil-works/pi-schema';
import { CAPABILITIES } from './capabilities';
import { PROVIDER_DEFAULTS, type Provider } from './config';
import type { ExtensionProjectData, IconBrief } from './compiler';

export interface InspirationAttachment {
  name: string;
  type: string;
  size: number;
  dataUrl?: string;
  text?: string;
  buffer?: Uint8Array;
}

// ─── pi-ai Model Registry & Structured Output Helpers ──────────────────

let studioModelsInstance: MutableModels | null = null;

function getStudioModels(): MutableModels {
  if (!studioModelsInstance) {
    const models = createModels();
    models.setProvider(googleProvider());
    models.setProvider(anthropicProvider());
    models.setProvider(openaiProvider());
    studioModelsInstance = models;
  }
  return studioModelsInstance;
}

function resolveStudioModel(models: MutableModels, provider: Provider, modelId: string): Model<Api> {
  const id = (modelId || PROVIDER_DEFAULTS[provider].model).trim();
  const known = models.getModel(provider, id);
  if (known) return known;

  const baseCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  switch (provider) {
    case 'google':
      return {
        id,
        name: id,
        api: 'google-generative-ai',
        provider: 'google',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        reasoning: true,
        input: ['text', 'image'],
        cost: baseCost,
        contextWindow: 1048576,
        maxTokens: 65536,
      };
    case 'anthropic':
      return {
        id,
        name: id,
        api: 'anthropic-messages',
        provider: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        reasoning: true,
        input: ['text', 'image'],
        cost: baseCost,
        contextWindow: 200000,
        maxTokens: 64000,
      };
    case 'openai':
      return {
        id,
        name: id,
        api: 'openai-responses',
        provider: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        reasoning: true,
        input: ['text', 'image'],
        cost: baseCost,
        contextWindow: 272000,
        maxTokens: 128000,
      };
  }
}

function extractAssistantText(res: AssistantMessage): string {
  if (res.stopReason === 'error' || res.stopReason === 'aborted') {
    throw new Error(res.errorMessage || 'AI request failed');
  }
  return res.content
    .filter((block): block is TextContent => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

function parseJsonResponseText(raw: string): unknown {
  let cleaned = raw.trim();
  const fenced = cleaned.match(/^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```$/i);
  if (fenced) {
    cleaned = fenced[1].trim();
  }
  try {
    return JSON.parse(cleaned);
  } catch (firstErr) {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    }
    throw firstErr;
  }
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

async function completeStructuredObject<S extends Schema>({
  provider,
  modelId,
  apiKey,
  systemPrompt,
  messages,
  schema,
  reasoning,
}: {
  provider: Provider;
  modelId: string;
  apiKey: string;
  systemPrompt?: string;
  messages: Message[];
  schema: S;
  reasoning?: ThinkingLevel;
}): Promise<Static<S>> {
  const models = getStudioModels();
  const model = resolveStudioModel(models, provider, modelId);

  const jsonSchemaInstruction = [
    'Return ONLY a single valid JSON object (no markdown code fences, no prose before or after) matching this JSON Schema:',
    JSON.stringify(schema),
  ].join('\n');

  const combinedSystemPrompt = systemPrompt
    ? `${systemPrompt}\n\n${jsonSchemaInstruction}`
    : jsonSchemaInstruction;

  const res = await models.completeSimple(
    model,
    { systemPrompt: combinedSystemPrompt, messages },
    {
      apiKey,
      reasoning: reasoning ?? 'low',
      onPayload: (payload, m) => {
        if (m.api === 'google-generative-ai' && payload && typeof payload === 'object') {
          const googlePayload = payload as Record<string, unknown>;
          const existingConfig =
            googlePayload.config && typeof googlePayload.config === 'object'
              ? (googlePayload.config as Record<string, unknown>)
              : {};
          googlePayload.config = {
            ...existingConfig,
            responseMimeType: 'application/json',
          };
          return googlePayload;
        }
        return undefined;
      },
    }
  );

  const text = extractAssistantText(res);
  const parsed = parseJsonResponseText(text);
  const validator = compile(schema, { coerce: true });
  const validated = validator.parse(parsed);
  if (!validated.ok) {
    const details = validated.errors
      .slice(0, 5)
      .map((e) => `${e.path || '/'}: ${e.message}`)
      .join('; ');
    throw new Error(`AI response failed schema validation: ${details}`);
  }
  return validated.value as Static<S>;
}

// ─── Schemas ───────────────────────────────────────────────────────────

export const generatedBlueprintSchema = obj(
  {
    name: str({ description: 'Catchy concise name for the extension (e.g. "Sorting Hat").' }),
    slug: str({ description: 'URL-safe folder slug (e.g. "sorting-hat").' }),
    description: str({ description: '1-2 sentence description explaining the purpose.' }),
    intentSummary: str({ description: 'Core problem solved and user interaction loop.' }),
    alarmMinutes: opt(
      num({ default: 30, description: 'Periodic alarm interval (5, 15, 30, 60, or 0).' })
    ),
    permissions: arr(str(), {
      description: 'Required permissions enabled on install (e.g. storage, alarms, tabs, notifications).',
    }),
    optional_permissions: opt(
      arr(str(), {
        description: 'Extra optional permissions the user can grant later in Settings.',
      })
    ),
    host_permissions: opt(
      arr(str(), {
        default: ['<all_urls>'],
        description: 'URL match patterns this extension needs access to, e.g. ["<all_urls>"] or ["https://github.com/*"].',
      })
    ),
    agentSettings: opt(
      arr(
        obj(
          {
            id: str(),
            label: str(),
            hint: str(),
            type: oneOf(['boolean', 'select']),
            default: union([str(), bool()]),
            options: opt(arr(obj({ label: str(), value: str() }, { open: true }))),
          },
          { open: true }
        )
      )
    ),
    iconBrief: obj(
      {
        symbol: str({
          description: 'Suggested glyph metaphor: spark, tabs, shield, folder, search, bookmark, wand, terminal.',
        }),
        colors: arr(str(), {
          description: '2 hex color codes for gradient background, e.g. ["#8b5cf6", "#d946ef"].',
        }),
        styleDescription: str({ description: 'Brief aesthetic description.' }),
      },
      { open: true }
    ),
    promptMarkdown: str({
      description:
        'The complete production prompt.md including ```ui fenced block, code_mode batching rules, multi-window safety, and undo toasts.',
    }),
  },
  { open: true }
);

/**
 * Builds a capability reference markdown string from in-extension registry.
 */
export function buildStudioCapabilitySummary(): string {
  let doc = '### Available Browser Capabilities & Permissions:\n';
  for (const c of CAPABILITIES) {
    doc += `- \`${c.id}\` (permissions: [${c.permissions.join(', ')}]): ${c.hint} ${c.gates}\n`;
  }
  return doc;
}

/**
 * Analyzes multimodal inspiration + prompt instructions and generates a complete extension project.
 */
export async function generateExtensionFromInspiration({
  provider,
  modelId,
  apiKey,
  userPrompt,
  attachments = [],
  onProgress,
}: {
  provider: Provider;
  modelId: string;
  apiKey: string;
  userPrompt: string;
  attachments?: InspirationAttachment[];
  onProgress?: (status: string) => void;
}): Promise<Partial<ExtensionProjectData>> {
  onProgress?.(`Contacting ${provider} (${modelId})...`);

  const capabilitySummary = buildStudioCapabilitySummary();

  let textPrompt = `You are the lead architect and prompt engineer of the "prompt-in-a-box" platform.
Design a complete, production-grade Chrome Extension based on the inspiration and user instructions.

### Platform Architecture & Non-Negotiable Rules:
1. **Declarative UI (fenced \`\`\`ui block in prompt.md)**:
   - Provide a visually stunning popup/sidepanel UI with:
     - \`theme\`: "compact" (dense utilitarian, high readability), "warm-paper" (warm alabaster & espresso ink), "dark" (high-contrast dark studio), or "default" (clean daylight slate).
     - \`themeConfig\`: optional \`{ accentColor: "#...", backgroundGradient: "...", blurPx: 16 }\`.
     - \`layoutMode\`: "stack", "bento-grid" (2-column cards), "two-column", "tabbed", "chat-first", or "compact-feed".
     - Rich dynamic components:
       - Inputs: \`select\`, \`switch\`, \`radio\`, \`checkbox\`, \`textarea\`, \`password\`, \`date-time\`, \`file\`, \`slider\` (use \`storageKey\` to persist dynamic values).
       - Agent & Tasks: \`chat\` (user talks directly to extension agent), \`task-list\` (checkable action queue), \`summary\`, \`button\`, \`action-history\` (\`showUndoAll: true\`, \`undoAllLabel: "Undo Action"\`, \`limit: 15\`).
       - Containers & Display: \`card\`, \`carousel\`, \`metrics\`, \`table\`, \`dialog\`, \`menu\`, \`alert\`, \`icon\`.
2. **Speed & Efficiency via \`code_mode\`**:
   - For batch inspection or tab manipulation, instruct the agent to run an async script via \`code_mode\` with parallel \`Promise.all\`.
   - Always check \`tab.canScript\` from \`tab_list\` before calling \`tab_read\`. Skip discarded/restricted pages and classify by domain/title.
3. **Multi-Window Etiquette & Undo**:
   - Always scope tab actions to \`windowId\`. Never group across windows. Never touch pinned or active tabs.
   - Fire \`action_toast({ message, undoLabel: "Undo" })\` after mutations.
4. **Permissions**:
   - Place all capabilities the prompt actually relies on (\`storage\`, \`alarms\`, plus \`tabs\`, \`tabGroups\`, \`scripting\`, \`notifications\`, \`bookmarks\`, etc. as needed) directly in \`permissions\` so they are enabled on install without manual setup. Use \`optional_permissions\` only for non-essential extras.
5. **Configurable Settings (\`agentSettings\`)**:
   - Define 2-3 user toggles or dropdowns.

${capabilitySummary}

User Request: "${userPrompt || '(Infer intent completely from attached inspiration)'}"
`;

  const imageParts: ImageContent[] = [];

  for (const att of attachments) {
    if (att.text) {
      textPrompt += `\n--- Inspiration Document: ${att.name} ---\n${att.text}\n`;
      continue;
    }
    if (att.type.startsWith('image/')) {
      try {
        let base64Data: string | undefined;
        if (att.buffer && att.buffer.length > 0) {
          base64Data = uint8ArrayToBase64(att.buffer);
        } else if (att.dataUrl) {
          base64Data = att.dataUrl.includes(',') ? att.dataUrl.split(',')[1] : att.dataUrl;
        }
        if (base64Data) {
          imageParts.push({
            type: 'image',
            data: base64Data,
            mimeType: att.type,
          });
        }
      } catch (err) {
        console.warn('Failed to parse attachment image:', err);
      }
    } else if (att.buffer || att.dataUrl) {
      textPrompt += `\n--- Attached Binary/Document File: ${att.name} (${att.type || 'application/octet-stream'}, ${att.size} bytes) ---\n`;
    }
  }

  const userContent: (TextContent | ImageContent)[] = [
    { type: 'text', text: textPrompt },
    ...imageParts,
  ];

  onProgress?.('Synthesizing extension blueprint and prompt.md...');

  const userMessage: UserMessage = {
    role: 'user',
    content: userContent,
    timestamp: Date.now(),
  };

  const blueprint = await completeStructuredObject({
    provider,
    modelId,
    apiKey,
    messages: [userMessage],
    schema: generatedBlueprintSchema,
    reasoning: 'low',
  });

  return {
    name: blueprint.name,
    slug: blueprint.slug || blueprint.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    version: '1.0.0',
    description: blueprint.description,
    alarmMinutes: blueprint.alarmMinutes ?? 30,
    permissions: blueprint.permissions,
    optional_permissions: blueprint.optional_permissions ?? [],
    host_permissions: blueprint.host_permissions || ['<all_urls>'],
    agentSettings: blueprint.agentSettings || [],
    iconBrief: blueprint.iconBrief,
    prompt: blueprint.promptMarkdown,
    defaultProvider: provider,
    defaultModel: modelId,
  };
}

/**
 * Refines an existing prompt or adds features using AI instructions.
 */
export async function refinePromptWithAI({
  provider,
  modelId,
  apiKey,
  currentPrompt,
  instructions,
  onProgress,
}: {
  provider: Provider;
  modelId: string;
  apiKey: string;
  currentPrompt: string;
  instructions: string;
  onProgress?: (status: string) => void;
}): Promise<string> {
  onProgress?.('Refining prompt with AI...');

  const models = getStudioModels();
  const model = resolveStudioModel(models, provider, modelId);

  const promptMessage = `You are an expert prompt engineer for "prompt-in-a-box".
Review the current extension prompt.md and update it according to the user's instructions.
Preserve the declarative \`\`\`ui block, code_mode batching logic, multi-window safety, and life-cycle handlers while applying the requested changes.

### Current prompt.md:
\`\`\`markdown
${currentPrompt}
\`\`\`

### User Instructions for Changes:
"${instructions}"

Output ONLY the updated markdown text for prompt.md. Do not wrap in outer backtick blocks.`;

  const res = await models.completeSimple(
    model,
    {
      messages: [
        {
          role: 'user',
          content: promptMessage,
          timestamp: Date.now(),
        },
      ],
    },
    {
      apiKey,
      reasoning: 'low',
    }
  );

  return extractAssistantText(res).trim();
}

// ─── Conversational AI Refinement & Debugging Chat ──────────────────────

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
  changeSummary?: string;
  timestamp?: number;
}

export const chatRefinementSchema = obj(
  {
    reply: str({
      description: 'Clear, friendly conversational response diagnosing the issue or explaining changes made.',
    }),
    updatedPromptMarkdown: opt(
      str({
        description:
          'Full updated prompt.md content if changes to the prompt or ```ui block are needed. Omit if unchanged.',
      })
    ),
    updatedPermissions: opt(
      arr(str(), {
        description: 'Updated required permissions list (enabled on install) if capability changes are needed. Omit if unchanged.',
      })
    ),
    updatedOptionalPermissions: opt(
      arr(str(), {
        description: 'Updated optional_permissions list if optional capability changes are needed. Omit if unchanged.',
      })
    ),
    updatedHostPermissions: opt(
      arr(str(), {
        description: 'Updated host_permissions list (e.g. ["<all_urls>"]) if URL match patterns changed. Omit if unchanged.',
      })
    ),
    changeSummary: opt(
      str({
        description:
          'Concise 1-line summary of changes applied to the project (e.g. "Fixed code_mode timeout, added tab.canScript check, and granted <all_urls>").',
      })
    ),
  },
  { open: true }
);

export type ChatRefinementResult = Static<typeof chatRefinementSchema>;

/**
 * Multi-turn conversational AI refinement for extension projects.
 * Takes the current project, chat history, user request (or error message), and optional test logs.
 */
export async function chatRefineProjectWithAI({
  provider,
  modelId,
  apiKey,
  project,
  chatHistory = [],
  userMessage,
  recentLogsText,
  onProgress,
}: {
  provider: Provider;
  modelId: string;
  apiKey: string;
  project: ExtensionProjectData;
  chatHistory?: ChatTurn[];
  userMessage: string;
  recentLogsText?: string;
  onProgress?: (status: string) => void;
}): Promise<ChatRefinementResult> {
  onProgress?.(`Consulting AI Architect (${modelId})...`);

  const models = getStudioModels();
  const model = resolveStudioModel(models, provider, modelId);
  const capabilitySummary = buildStudioCapabilitySummary();

  let systemPrompt = `You are the lead architect and prompt engineer for "prompt-in-a-box".
You are collaborating interactively with a developer to build, debug, and refine their Chrome Extension.
You have full authority to update prompt.md (including declarative \`\`\`ui block, code_mode batching, and lifecycle handling), updatedPermissions (required capabilities enabled on install), and host_permissions (including "<all_urls>").

### Non-Negotiable Architecture Rules:
1. When diagnosing errors (e.g. "cannot be scripted due to policy", "sandbox execution timed out", "readPage failed", or tool errors):
   - Check if \`tab.canScript\` from \`tab_list\` is checked before calling \`tab_read\`.
   - Skip restricted origins (chrome://, chrome-extension://, mail.google.com if restricted, etc.) and classify by domain/title.
   - For batching, use async scripts in \`code_mode\` with \`Promise.all\` and per-tab \`try/catch\`.
   - Ensure \`<all_urls>\` is in \`host_permissions\` if arbitrary web pages need to be inspected.
2. When updating prompt.md:
   - Always preserve or improve the \`\`\`ui ... \`\`\` block. You can specify theme ("compact", "warm-paper", "dark", "default"), themeConfig ({ accentColor, backgroundGradient, blurPx, cardOpacity, borderRadiusPx }), layoutMode ("stack", "bento-grid", "two-column", "tabbed", "chat-first", "compact-feed"), and rich components: select, switch, radio, checkbox, textarea, password, date-time, file, slider, chat, task-list, summary, card, carousel, metrics, table, dialog, menu, alert, icon, button, action-history (using storageKey for dynamic chrome.storage data persistence).
   - Preserve multi-window isolation (\`windowId\` scoping) and undo toasts.
3. Tool Fidelity: Only reference real tools from the Capability Reference.

${capabilitySummary}

### Current Extension Project:
- Name: "${project.name}"
- Description: "${project.description}"
- Required Permissions: [${project.permissions.join(', ')}]
- Optional Permissions: [${(project.optional_permissions || []).join(', ')}]
- Host Permissions (URLs): [${(project.host_permissions || ['<all_urls>']).join(', ')}]

### Current prompt.md:
\`\`\`markdown
${project.prompt}
\`\`\`
`;

  if (recentLogsText && recentLogsText.trim()) {
    systemPrompt += `\n### Recent Test Runner Logs / Errors from the Live Browser:\n\`\`\`\n${recentLogsText.trim().slice(-4000)}\n\`\`\`\n`;
  }

  const now = Date.now();
  const messages: Message[] = [];

  for (const turn of chatHistory) {
    const ts = turn.timestamp ?? now;
    if (turn.role === 'user') {
      messages.push({
        role: 'user',
        content: turn.content,
        timestamp: ts,
      });
    } else {
      messages.push({
        role: 'assistant',
        content: [{ type: 'text', text: turn.content }],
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
        stopReason: 'stop',
        timestamp: ts,
      });
    }
  }

  messages.push({ role: 'user', content: userMessage, timestamp: Date.now() });

  onProgress?.('Generating solution & project updates...');

  return completeStructuredObject({
    provider,
    modelId,
    apiKey,
    systemPrompt,
    messages,
    schema: chatRefinementSchema,
    reasoning: 'low',
  });
}

// ─── AI Theme & Visual Styling ─────────────────────────────────────────

export const styleUiSchema = obj(
  {
    theme: opt(oneOf(['compact', 'warm-paper', 'dark', 'default'], { default: 'compact' })),
    accentColor: str({ description: 'Primary hex accent color, e.g. #3b82f6' }),
    backgroundGradient: opt(
      str({
        description:
          'CSS background gradient string or color, e.g. linear-gradient(135deg, #1e1b4b 0%, #0f172a 100%)',
      })
    ),
    blurPx: opt(num({ description: 'Backdrop blur in pixels (8 to 24), e.g. 16' })),
    cardOpacity: opt(num({ description: 'Card opacity 0.0 to 1.0, e.g. 0.85' })),
    borderRadiusPx: opt(num({ description: 'Border radius in pixels, e.g. 10' })),
    customCss: opt(str({ description: 'Subtle custom CSS rules' })),
    themeSummary: str({ description: 'Brief 1-sentence aesthetic rationale.' }),
  },
  { open: true }
);

export type GeneratedThemeStyle = Omit<Static<typeof styleUiSchema>, 'theme'> & {
  theme: 'compact' | 'warm-paper' | 'dark' | 'default';
};

export async function generateThemeStyleWithAI({
  provider,
  modelId,
  apiKey,
  projectName,
  projectDescription,
  inspirationNotes,
  onProgress,
}: {
  provider: Provider;
  modelId: string;
  apiKey: string;
  projectName: string;
  projectDescription?: string;
  inspirationNotes?: string;
  onProgress?: (status: string) => void;
}): Promise<GeneratedThemeStyle> {
  onProgress?.(`Consulting AI designer (${provider} / ${modelId})...`);

  const prompt = `You are a world-class UI/UX design director specializing in modern browser extension interfaces.
Create a stunning visual theme for the Chrome Extension "${projectName}".
Extension description: "${projectDescription || '(No description)'}"
User aesthetic notes / theme inspiration: "${inspirationNotes || 'Modern sleek aesthetic'}"

Choose the best matching theme preset:
- 'compact': Dense utilitarian data layout, low padding, crisp borders, high readability
- 'warm-paper': Warm alabaster paper, rich espresso ink, terracotta accent, refined editorial
- 'dark': Deep studio dark, crisp high-contrast cards, sharp borders, zero eye strain
- 'default': Clean daylight slate, crisp cards, modern SaaS feel

Provide:
1. theme: One of the presets above.
2. accentColor: Hex color (e.g. #6366f1, #10b981, #f43f5e, #38bdf8).
3. backgroundGradient: Optional subtle CSS gradient.
4. blurPx: Optional glassmorphic blur (8 to 24).
5. cardOpacity: Optional card opacity (0.75 to 0.95).
6. borderRadiusPx: Optional border radius (4 to 14).
7. customCss: Optional subtle CSS overrides.
8. themeSummary: 1-sentence design rationale.
`;

  const result = await completeStructuredObject({
    provider,
    modelId,
    apiKey,
    messages: [{ role: 'user', content: prompt, timestamp: Date.now() }],
    schema: styleUiSchema,
    reasoning: 'low',
  });

  return {
    ...result,
    theme: result.theme ?? 'compact',
  };
}

// ─── AI UI Skeleton Generator ───────────────────────────────────────────

export const uiSkeletonSchema = obj(
  {
    title: str({ description: 'Display title for dashboard header' }),
    theme: opt(oneOf(['compact', 'dark', 'warm-paper', 'default'], { default: 'compact' })),
    layoutMode: opt(
      oneOf(['stack', 'bento-grid', 'two-column', 'tabbed', 'chat-first', 'compact-feed'], {
        default: 'bento-grid',
      })
    ),
    accentColor: str({ description: 'Hex accent color matching aesthetic, e.g. #6366f1' }),
    summary: str({ description: 'One sentence explanation of this UI structure' }),
    components: arr(obj({ type: str() }, { open: true }), {
      description: 'List of UIComponent objects forming the layout',
    }),
  },
  { open: true }
);

export type GeneratedUiSkeleton = Omit<Static<typeof uiSkeletonSchema>, 'theme' | 'layoutMode'> & {
  theme: 'compact' | 'dark' | 'warm-paper' | 'default';
  layoutMode: 'stack' | 'bento-grid' | 'two-column' | 'tabbed' | 'chat-first' | 'compact-feed';
};

export async function generateUiSkeletonWithAI({
  provider,
  modelId,
  apiKey,
  projectName,
  projectDescription,
  promptText,
  permissions = [],
  agentSettings = [],
  currentTheme = 'compact',
  onProgress,
}: {
  provider: Provider;
  modelId: string;
  apiKey: string;
  projectName: string;
  projectDescription?: string;
  promptText: string;
  permissions?: string[];
  agentSettings?: any[];
  currentTheme?: string;
  onProgress?: (status: string) => void;
}): Promise<GeneratedUiSkeleton> {
  onProgress?.(`Synthesizing UI skeleton with AI (${provider} / ${modelId})...`);

  const prompt = `You are a Principal UI/UX Architect for Chrome browser extensions.
Analyze this extension's prompt.md, description, and agentSettings to design a production-grade declarative UI block (\`\`\`ui) for its popup dashboard.

### Extension Details:
- **Name**: "${projectName}"
- **Description**: "${projectDescription || '(No description)'}"
- **Current Theme**: "${currentTheme}"
- **Granted Permissions**: [${permissions.join(', ')}]
- **Agent Settings (from config.json)**:
${JSON.stringify(agentSettings, null, 2)}

### Full prompt.md Content:
\`\`\`markdown
${promptText.slice(0, 8000)}
\`\`\`

### Declarative UI Component Catalog (use these EXACT canonical property names):
- "header": { type: "header", text: string, subtitle?: string }
- "text": { type: "text", text: string }
- "metrics": { type: "metrics", metrics: Array<{ label: string, value: string, subvalue?: string }> } (3-4 crisp high-signal numbers)
- "alert": { type: "alert", text: string, intent: "info" | "success" | "warning" | "danger" }
- "button": { type: "button", text: string, intent: "primary" | "info" | "success" | "danger", action: "trigger-run", payload?: object } (use exact command names handled in prompt.md)
- "switch": { type: "switch", id: string, text: string, subtitle?: string, storageKey?: string, checked?: boolean }
- "select": { type: "select", id: string, text: string, storageKey?: string, defaultValue?: string, options: Array<{ label: string, value: string }> }
- "run-progress": { type: "run-progress", id: "run_progress", steps: string[] } (3 distinct sequential workflow steps)
- "task-list": { type: "task-list", id: string, text: string, tasks: Array<{ id: string, text: string, done: boolean }> }
- "card": { type: "card", id: string, title: string, subtitle?: string, text: string }
- "carousel": { type: "carousel", id: string, slides: Array<{ title: string, subtitle?: string, text?: string }> }
- "menu": { type: "menu", id: string, text?: string, menuItems: Array<{ label: string, action?: string, payload?: object }> }
- "dialog": { type: "dialog", id: string, text: string, dialogTitle: string, dialogContent: string }
- "action-history": { type: "action-history", id: "recent_actions", text: string, limit: 15, showUndoAll: boolean, undoAllLabel: string } (include if extension creates/modifies tabs, bookmarks, or browser items)
- "chat": { type: "chat", id: "agent_chat", title: string, placeholder: string }

### Requirements:
1. Extract the actual action commands handled in prompt.md (e.g. payload: { command: "..." }) and map them to primary and secondary action buttons.
2. Mirror the user-configurable preferences from \`agentSettings\` into interactive \`switch\` or \`select\` components using canonical \`text\`/\`subtitle\` props and a distinct per-field \`storageKey\` (e.g. \`<slug>_settings_<field.id>\`) so controls do not overwrite each other.
3. Design realistic initial \`metrics\` that represent this extension's core utility.
4. Include \`run-progress\` with 3 realistic workflow steps for this extension.
5. If the extension modifies tabs, bookmarks, or files, include \`action-history\` with \`showUndoAll: true\`.
6. Select an appropriate theme ('compact', 'dark', 'warm-paper', or 'default').
`;

  const result = await completeStructuredObject({
    provider,
    modelId,
    apiKey,
    messages: [{ role: 'user', content: prompt, timestamp: Date.now() }],
    schema: uiSkeletonSchema,
    reasoning: 'low',
  });

  return {
    ...result,
    theme: result.theme ?? 'compact',
    layoutMode: result.layoutMode ?? 'bento-grid',
  };
}

// ─── AI Icon Generation ────────────────────────────────────────────────

export const DEFAULT_ICON_MODEL = 'gemini-nano-banana-2.1';

export function resolveImageModelId(raw?: string): string {
  if (!raw || typeof raw !== 'string') return DEFAULT_ICON_MODEL;
  const clean = raw.trim().toLowerCase();
  if (
    clean === 'gemini-nano-banana 2.1' ||
    clean === 'gemini-nano-banana-2.1' ||
    clean === 'nano-banana' ||
    clean === 'nano-banana-2.1' ||
    clean === 'banana'
  ) {
    return 'gemini-nano-banana-2.1';
  }
  if (clean === 'gemini-3.1-flash-image' || clean === 'gemini-3.1-flash-image-preview' || clean === '3.1-image') {
    return 'gemini-3.1-flash-image-preview';
  }
  if (clean === 'gemini-3-pro-image' || clean === 'gemini-3-pro-image-preview' || clean === '3-pro-image') {
    return 'gemini-3-pro-image-preview';
  }
  if (clean === 'gemini-2.5-flash-image' || clean === '2.5-image') {
    return 'gemini-2.5-flash-image';
  }
  if (clean === 'gpt-image-2.5-flare' || clean === 'gpt-image-2.5' || clean === 'flare') {
    return 'gpt-image-2.5-flare';
  }
  if (clean === 'gpt-image-1' || clean === 'gpt-image') {
    return 'gpt-image-1';
  }
  return raw.trim();
}

export const ART_STYLE_DESCRIPTIONS: Record<string, string> = {
  'flat-vector': 'Modern flat vector app icon, smooth diagonal gradient background, crisp geometric shapes, App Store / Material You quality',
  '3d-clay': '3D soft tactile clay render, studio lighting, smooth matte surfaces, playful depth, macOS Big Sur icon aesthetic',
  'glassmorphic': 'Frosted translucent glassmorphic layers, vibrant neon rim lighting, sleek dark-mode depth, modern UI icon',
  'isometric': '3D isometric miniature icon, clean architectural precision, vibrant lighting, centered composition',
  'minimal-line': 'Minimalist monoline geometric vector emblem, bold high-contrast strokes on a rich gradient background',
  'pixel-art': 'Crisp high-craft 32-bit pixel art icon, vibrant retro-modern palette, clean silhouette',
  'metallic': 'Sleek brushed dark titanium and chrome emblem, subtle specular highlights, pro developer tool aesthetic',
};

/**
 * Constructs an art-directed prompt for the image LLM from user-configured UI options.
 */
export function buildStudioIconPrompt({
  name,
  description,
  iconBrief,
}: {
  name: string;
  description?: string;
  iconBrief?: IconBrief;
}): string {
  const parts: string[] = [];
  const subject = [name, description].filter(Boolean).join(' — ');
  parts.push(`App icon for a Chrome browser extension: ${subject}.`);

  if (iconBrief?.styleDescription && iconBrief.styleDescription.trim()) {
    parts.push(`Visual subject & intent: ${iconBrief.styleDescription.trim()}.`);
  }

  const artStyleKey = iconBrief?.artStyle || 'flat-vector';
  const artStylePrompt = ART_STYLE_DESCRIPTIONS[artStyleKey] || ART_STYLE_DESCRIPTIONS['flat-vector'];
  parts.push(`Art style: ${artStylePrompt}.`);

  if (iconBrief?.symbol && iconBrief.symbol !== 'none') {
    parts.push(`Central subject / symbol motif: ${iconBrief.symbol}.`);
  }

  if (iconBrief?.colors && iconBrief.colors.length >= 2) {
    parts.push(`Color palette: ${iconBrief.colors.join(' and ')}.`);
  }

  parts.push(
    'Centered single bold emblem, generous padding inside frame, rounded-square icon composition, high contrast, clean edges. Absolutely NO text, NO words, NO letters, NO numbers, NO watermark.'
  );

  return parts.join(' ');
}

/**
 * Normalizes and downscales generated image bitmaps to a clean 512x512 PNG data URL.
 */
export async function downscaleImageDataUrl(
  rawBase64: string,
  mediaType = 'image/png',
  maxDim = 512
): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      let width = img.naturalWidth || img.width;
      let height = img.naturalHeight || img.height;
      if (width > maxDim || height > maxDim) {
        if (width >= height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return resolve(`data:${mediaType};base64,${rawBase64}`);
      ctx.drawImage(img, 0, 0, width, height);
      resolve(canvas.toDataURL('image/png', 0.92));
    };
    img.onerror = () => resolve(`data:${mediaType};base64,${rawBase64}`);
    img.src = `data:${mediaType};base64,${rawBase64}`;
  });
}

async function fetchGeminiImageBase64(
  apiKey: string,
  modelId: string,
  prompt: string
): Promise<{ base64: string; mimeType: string }> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        responseModalities: ['IMAGE', 'TEXT'],
        imageConfig: { aspectRatio: '1:1' },
      },
    }),
  });

  if (!res.ok) {
    let errDetail = res.statusText;
    try {
      const errJson = (await res.json()) as { error?: { message?: string } };
      if (errJson?.error?.message) errDetail = errJson.error.message;
    } catch {
      // ignore non-JSON error bodies
    }
    throw new Error(`Gemini image API error (${res.status}): ${errDetail}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          inlineData?: { data?: string; mimeType?: string };
          inline_data?: { data?: string; mime_type?: string };
        }>;
      };
    }>;
  };

  for (const candidate of data.candidates ?? []) {
    for (const part of candidate.content?.parts ?? []) {
      const inline = part.inlineData ?? part.inline_data;
      if (inline?.data) {
        const mimeType =
          (part.inlineData?.mimeType ?? part.inline_data?.mime_type) || 'image/png';
        return { base64: inline.data, mimeType };
      }
    }
  }

  throw new Error(`Gemini model ${modelId} returned no image data`);
}

async function fetchOpenAIImageBase64(
  apiKey: string,
  modelId: string,
  prompt: string
): Promise<{ base64: string; mimeType: string }> {
  const res = await fetch('https://api.openai.com/v1/images/generations', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: modelId,
      prompt,
      n: 1,
      size: '1024x1024',
    }),
  });

  if (!res.ok) {
    let errDetail = res.statusText;
    try {
      const errJson = (await res.json()) as { error?: { message?: string } };
      if (errJson?.error?.message) errDetail = errJson.error.message;
    } catch {
      // ignore non-JSON error bodies
    }
    throw new Error(`OpenAI image API error (${res.status}): ${errDetail}`);
  }

  const data = (await res.json()) as {
    data?: Array<{ b64_json?: string; url?: string }>;
  };
  const first = data.data?.[0];
  if (first?.b64_json) {
    return { base64: first.b64_json, mimeType: 'image/png' };
  }
  if (first?.url) {
    const imgRes = await fetch(first.url);
    if (!imgRes.ok) {
      throw new Error(`Failed to fetch generated OpenAI image (${imgRes.status})`);
    }
    const contentType = imgRes.headers.get('content-type')?.split(';')[0] || 'image/png';
    const bytes = new Uint8Array(await imgRes.arrayBuffer());
    return { base64: uint8ArrayToBase64(bytes), mimeType: contentType };
  }

  throw new Error(`OpenAI model ${modelId} returned no image data`);
}

/**
 * Generates an extension icon using an image LLM (gemini-nano-banana-2.1 by default).
 */
export async function generateIconWithAI({
  name,
  description,
  iconBrief,
  keys,
  onProgress,
}: {
  name: string;
  description?: string;
  iconBrief?: IconBrief;
  keys: Record<Provider, string>;
  onProgress?: (status: string) => void;
}): Promise<{ dataUrl: string; modelUsed: string; promptUsed: string }> {
  const modelId = resolveImageModelId(iconBrief?.model || DEFAULT_ICON_MODEL);
  const prompt = buildStudioIconPrompt({ name, description, iconBrief });

  const isOpenAI = /^gpt-image|^dall-e|^chatgpt-image/i.test(modelId);

  if (isOpenAI) {
    const apiKey = keys.openai;
    if (!apiKey) {
      throw new Error(
        'No OpenAI API key found. Please enter your OpenAI key in Settings to generate with OpenAI image models.'
      );
    }
    onProgress?.(`Generating AI icon with OpenAI (${modelId})...`);
    const { base64, mimeType } = await fetchOpenAIImageBase64(apiKey, modelId, prompt);
    onProgress?.('Processing icon bitmap...');
    const dataUrl = await downscaleImageDataUrl(base64, mimeType, 512);
    return { dataUrl, modelUsed: modelId, promptUsed: prompt };
  } else {
    const apiKey = keys.google;
    if (!apiKey) {
      throw new Error(
        'No Google Gemini API key found. Please enter your Gemini API key in Settings to generate AI icons.'
      );
    }
    const modelsToTry = [
      modelId,
      'gemini-nano-banana-2.1',
      'gemini-3.1-flash-image-preview',
      'gemini-2.5-flash-image',
    ];
    const uniqueModels = [...new Set(modelsToTry)];

    let lastError: Error | null = null;
    for (const mId of uniqueModels) {
      try {
        onProgress?.(`Generating AI icon with Gemini (${mId})...`);
        const { base64, mimeType } = await fetchGeminiImageBase64(apiKey, mId, prompt);
        onProgress?.('Processing icon bitmap...');
        const dataUrl = await downscaleImageDataUrl(base64, mimeType, 512);
        return { dataUrl, modelUsed: mId, promptUsed: prompt };
      } catch (err) {
        lastError = err as Error;
        const msg = String((err as Error)?.message || err);
        const isAvailability = /not found|404|unsupported|not supported|quota|resource exhausted/i.test(msg);
        if (!isAvailability) {
          throw err;
        }
      }
    }
    throw lastError || new Error(`Failed to generate icon with Gemini (${modelId})`);
  }
}
