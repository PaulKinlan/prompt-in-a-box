/**
 * AI Model Helpers for Creation Scripts
 *
 * Normalizes model names, calls the Gemini REST API directly via Node 22 native
 * `fetch()` (avoiding `@google/genai` -> `gaxios` -> `node-fetch@3.3.2` and
 * `@earendil-works/pi-ai` Node runtime dependencies), and provides robust
 * fallback across the Gemini 4 lineup (gemini-4-carbon, gemini-4-neon,
 * gemini-4-hydrogen, gemini-4-argon).
 */

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

export const GEMINI_MODELS = {
  HYDROGEN: 'gemini-4-hydrogen',
  NEON: 'gemini-4-neon',
  CARBON: 'gemini-4-carbon',
  ARGON: 'gemini-4-argon',
  FLASH: 'gemini-4-hydrogen',
  PRO: 'gemini-4-carbon',
};

function buildGoogleModelMetadata(canonicalId) {
  return {
    id: canonicalId,
    name: canonicalId,
    api: 'google-generative-ai',
    provider: 'google',
    baseUrl: GEMINI_API_BASE,
    reasoning: true,
    input: ['text', 'image'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 1048576,
    maxTokens: 65536,
  };
}

function toGeminiParts(content) {
  if (typeof content === 'string') {
    return [{ text: content }];
  }
  if (!Array.isArray(content)) {
    return [{ text: String(content ?? '') }];
  }
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') {
      if (typeof block === 'string') parts.push({ text: block });
      continue;
    }
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push({ text: block.text });
    } else if (block.type === 'image' && typeof block.data === 'string') {
      parts.push({
        inlineData: {
          mimeType: block.mimeType || 'image/png',
          data: block.data,
        },
      });
    } else if (typeof block.text === 'string') {
      parts.push({ text: block.text });
    } else if (block.inlineData && typeof block.inlineData === 'object') {
      parts.push({ inlineData: block.inlineData });
    }
  }
  return parts;
}

function toGeminiContents(messages, prompt) {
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

  return resolvedMessages.map((msg) => ({
    role: msg.role === 'assistant' || msg.role === 'model' ? 'model' : 'user',
    parts: toGeminiParts(msg.content),
  }));
}

function extractCandidateText(data) {
  if (data?.promptFeedback?.blockReason) {
    throw new Error(`Gemini request blocked: ${data.promptFeedback.blockReason}`);
  }
  const candidate = Array.isArray(data?.candidates) ? data.candidates[0] : undefined;
  if (!candidate) {
    throw new Error('Gemini AI request returned no candidates');
  }
  if (candidate.finishReason === 'SAFETY' || candidate.finishReason === 'PROHIBITED_CONTENT') {
    throw new Error(`Gemini response stopped with finishReason=${candidate.finishReason}`);
  }
  const parts = Array.isArray(candidate.content?.parts) ? candidate.content.parts : [];
  return parts
    .filter((part) => typeof part?.text === 'string' && !part?.thought)
    .map((part) => part.text)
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
 * Creates a Google Generative AI model handle backed directly by Gemini REST `fetch()`.
 */
export function createGeminiModel(apiKey, modelId = GEMINI_MODELS.FLASH) {
  const canonicalId = resolveGeminiModelId(modelId);
  const model = buildGoogleModelMetadata(canonicalId);

  const completeText = async ({
    systemPrompt,
    messages,
    prompt,
    onPayload,
    responseMimeType,
    responseSchema,
    generationConfig: extraGenConfig,
    reasoning: _reasoning = 'low',
  } = {}) => {
    const generationConfig = {
      ...(extraGenConfig && typeof extraGenConfig === 'object' ? extraGenConfig : {}),
      ...(responseMimeType ? { responseMimeType } : {}),
      ...(responseSchema ? { responseSchema } : {}),
    };

    let body = {
      contents: toGeminiContents(messages, prompt),
      ...(systemPrompt ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
      ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
    };

    if (typeof onPayload === 'function') {
      // Expose a `config` alias for callers migrating from `@google/genai` SDK payloads
      // (such as `scripts/lib/inspiration.js` setting `payload.config.responseMimeType`).
      const draft = { ...body, config: { ...(body.generationConfig || {}) } };
      const modified = await onPayload(draft);
      const next = modified && typeof modified === 'object' ? modified : draft;
      const mergedGenConfig = {
        ...(next.generationConfig && typeof next.generationConfig === 'object' ? next.generationConfig : {}),
        ...(next.config && typeof next.config === 'object' ? next.config : {}),
      };
      const cleanBody = { ...next };
      delete cleanBody.config;
      if (Object.keys(mergedGenConfig).length > 0) {
        cleanBody.generationConfig = mergedGenConfig;
      }
      body = cleanBody;
    }

    const endpoint = `${GEMINI_API_BASE}/models/${encodeURIComponent(canonicalId)}:generateContent`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      let detail = '';
      try {
        const errJson = await response.json();
        detail = errJson?.error?.message || JSON.stringify(errJson);
      } catch {
        detail = await response.text().catch(() => '');
      }
      throw new Error(`Gemini API ${response.status} ${response.statusText}: ${detail}`.trim());
    }

    const data = await response.json();
    return extractCandidateText(data);
  };

  return {
    model,
    modelId: canonicalId,
    apiKey,
    completeText,
  };
}

/**
 * Completes a text (or JSON) prompt using Google Gemini REST `fetch()`.
 */
export async function completeGeminiText({
  apiKey,
  modelId = GEMINI_MODELS.FLASH,
  systemPrompt,
  messages,
  prompt,
  onPayload,
  responseMimeType,
  responseSchema,
  generationConfig,
  reasoning = 'low',
}) {
  const gemini = createGeminiModel(apiKey, modelId);
  return gemini.completeText({
    systemPrompt,
    messages,
    prompt,
    onPayload,
    responseMimeType,
    responseSchema,
    generationConfig,
    reasoning,
  });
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
