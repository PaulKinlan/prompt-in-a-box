/**
 * AI Model Helpers for Creation Scripts
 *
 * Normalizes model names, handles Google Generative AI initialization via
 * @earendil-works/pi-ai, and provides robust fallback across the Gemini 4 lineup
 * (gemini-4-carbon, gemini-4-neon, gemini-4-hydrogen, gemini-4-argon).
 */
import { createModels } from '@earendil-works/pi-ai';
import { googleProvider } from '@earendil-works/pi-ai/providers/google';

export const GEMINI_MODELS = {
  HYDROGEN: 'gemini-4-hydrogen',
  NEON: 'gemini-4-neon',
  CARBON: 'gemini-4-carbon',
  ARGON: 'gemini-4-argon',
  FLASH: 'gemini-4-hydrogen',
  PRO: 'gemini-4-carbon',
};

let sharedGoogleModels = null;

function getGoogleModels() {
  if (!sharedGoogleModels) {
    const models = createModels();
    models.setProvider(googleProvider());
    sharedGoogleModels = models;
  }
  return sharedGoogleModels;
}

function resolveGoogleModelObject(models, canonicalId) {
  const known = models.getModel('google', canonicalId);
  if (known) return known;
  return {
    id: canonicalId,
    name: canonicalId,
    api: 'google-generative-ai',
    provider: 'google',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    reasoning: true,
    input: ['text', 'image'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 1048576,
    maxTokens: 65536,
  };
}

function extractAssistantText(res) {
  if (res.stopReason === 'error' || res.stopReason === 'aborted') {
    throw new Error(res.errorMessage || 'Gemini AI request failed');
  }
  return (res.content || [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

/**
 * Normalizes user-supplied model strings or shortcuts to canonical Gemini model IDs.
 */
export function resolveGeminiModelId(raw) {
  if (!raw || typeof raw !== 'string') {
    return GEMINI_MODELS.FLASH;
  }
  const clean = raw.trim().toLowerCase();

  if (['gemini-4-carbon', 'carbon', 'gemini-4-pro', 'pro'].includes(clean)) {
    return GEMINI_MODELS.CARBON;
  }
  if (['gemini-4-neon', 'neon', 'gemini-4', '4'].includes(clean)) {
    return GEMINI_MODELS.NEON;
  }
  if (['gemini-4-hydrogen', 'hydrogen', 'flash', 'default'].includes(clean)) {
    return GEMINI_MODELS.HYDROGEN;
  }
  if (['gemini-4-argon', 'argon'].includes(clean)) {
    return GEMINI_MODELS.ARGON;
  }
  if (['gemini-3.8', 'gemini-3.8-flash', '3.8'].includes(clean)) {
    return 'gemini-3.8-flash';
  }
  if (['gemini-3.7', 'gemini-3.7-flash', '3.7'].includes(clean)) {
    return 'gemini-3.7-flash';
  }
  if (['gemini-3.6', 'gemini-3.6-flash', '3.6'].includes(clean)) {
    return 'gemini-3.6-flash';
  }
  if (['gemini-3.5', 'gemini-3.5-flash', '3.5'].includes(clean)) {
    return 'gemini-3.5-flash';
  }
  return raw.trim();
}

/**
 * Creates a Google Generative AI model handle backed by @earendil-works/pi-ai.
 */
export function createGeminiModel(apiKey, modelId = GEMINI_MODELS.FLASH) {
  const models = getGoogleModels();
  const canonicalId = resolveGeminiModelId(modelId);
  const model = resolveGoogleModelObject(models, canonicalId);

  const completeText = async ({
    systemPrompt,
    messages,
    prompt,
    onPayload,
    reasoning = 'low',
  } = {}) => {
    const resolvedMessages =
      Array.isArray(messages) && messages.length > 0
        ? messages
        : [
            {
              role: 'user',
              content: typeof prompt === 'string' ? prompt : '',
              timestamp: Date.now(),
            },
          ];

    const res = await models.completeSimple(
      model,
      {
        ...(systemPrompt ? { systemPrompt } : {}),
        messages: resolvedMessages,
      },
      {
        apiKey,
        reasoning,
        ...(onPayload ? { onPayload } : {}),
      }
    );

    return extractAssistantText(res);
  };

  return {
    models,
    model,
    modelId: canonicalId,
    apiKey,
    completeText,
  };
}

/**
 * Completes a text (or JSON) prompt using Google Gemini via @earendil-works/pi-ai.
 */
export async function completeGeminiText({
  apiKey,
  modelId = GEMINI_MODELS.FLASH,
  systemPrompt,
  messages,
  prompt,
  onPayload,
  reasoning = 'low',
}) {
  const gemini = createGeminiModel(apiKey, modelId);
  return gemini.completeText({ systemPrompt, messages, prompt, onPayload, reasoning });
}

/**
 * Executes an AI operation with automatic model fallback.
 * If the primary model (e.g. gemini-4-argon) fails due to model availability,
 * rate limits, or 404, it transparently retries with the fallback model (e.g. gemini-3.8-flash).
 */
export async function runWithModelFallback({
  apiKey,
  primaryModelId = GEMINI_MODELS.FLASH,
  fallbackModelId = GEMINI_MODELS.FLASH,
  runner,
  log = console.log,
}) {
  const primaryId = resolveGeminiModelId(primaryModelId);
  const fallbackId = resolveGeminiModelId(fallbackModelId);

  try {
    const primary = createGeminiModel(apiKey, primaryId);
    return await runner(primary, primaryId);
  } catch (err) {
    const errText = String(err?.message || err);
    const isModelAvailabilityError =
      /not found|not supported|unsupported model|404|resource exhausted|quota|permission/i.test(errText);

    if (isModelAvailabilityError && primaryId !== fallbackId) {
      log(`  ⚠️ Primary model ${primaryId} unavailable (${errText.slice(0, 100)}...); falling back to ${fallbackId}...`);
      const fallback = createGeminiModel(apiKey, fallbackId);
      return await runner(fallback, fallbackId);
    }
    throw err;
  }
}
