/**
 * Service-worker-side helper for talking to the offscreen document.
 *
 * Creates the offscreen document on first use; Chrome only allows one
 * per extension, and the SW crashes if we `createDocument` while one
 * already exists. `ensureOffscreen` is idempotent. The document stays
 * around until Chrome decides to close it (typically when the SW is
 * idle).
 */

const OFFSCREEN_PATH = 'dist/offscreen.html';

let creatingPromise: Promise<void> | null = null;

async function hasOffscreen(): Promise<boolean> {
  // Modern Chrome exposes chrome.runtime.getContexts to check this,
  // though the type defs aren't always up-to-date. Fall back to the
  // older `reasons` approach if unavailable.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const getContexts = (chrome.runtime as any).getContexts;
  if (typeof getContexts === 'function') {
    const contexts = await getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)],
    });
    return contexts.length > 0;
  }
  return false;
}

export interface OffscreenMessage {
  target: 'offscreen';
  kind:
    | 'clipboard-write-text'
    | 'clipboard-read-text'
    | 'parse-html'
    | 'execute-sandbox-code'
    | 'cancel-sandbox-code'
    | 'play-audio-tone'
    | 'builtin-ai-invoke';
  [key: string]: unknown;
}

function reasonForKind(kind: OffscreenMessage['kind']): chrome.offscreen.Reason {
  switch (kind) {
    case 'execute-sandbox-code':
    case 'cancel-sandbox-code':
      return chrome.offscreen.Reason.IFRAME_SCRIPTING;
    case 'parse-html':
      return chrome.offscreen.Reason.DOM_PARSER;
    case 'play-audio-tone':
      return chrome.offscreen.Reason.AUDIO_PLAYBACK;
    case 'builtin-ai-invoke':
      return chrome.offscreen.Reason.DOM_SCRAPING;
    case 'clipboard-read-text':
    case 'clipboard-write-text':
    default:
      return chrome.offscreen.Reason.CLIPBOARD;
  }
}

export async function ensureOffscreen(
  reason: chrome.offscreen.Reason = chrome.offscreen.Reason.CLIPBOARD,
): Promise<void> {
  if (await hasOffscreen()) return;
  if (creatingPromise) {
    await creatingPromise;
    return;
  }

  creatingPromise = (async () => {
    try {
      if (await hasOffscreen()) return;
      const allReasons = Array.from(
        new Set<chrome.offscreen.Reason>([
          reason,
          chrome.offscreen.Reason.IFRAME_SCRIPTING,
          chrome.offscreen.Reason.CLIPBOARD,
          chrome.offscreen.Reason.DOM_PARSER,
        ]),
      );
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_PATH,
        reasons: allReasons,
        justification:
          'DOM-dependent operations the service worker cannot perform itself (clipboard, HTML parsing, sandboxed iframe execution).',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/single offscreen|already exists/i.test(msg) || (await hasOffscreen())) {
        return;
      }
      throw err;
    } finally {
      creatingPromise = null;
    }
  })();

  await creatingPromise;
}

export async function sendToOffscreen<T = unknown>(message: OffscreenMessage): Promise<T> {
  if (message.kind === 'cancel-sandbox-code') {
    if (!(await hasOffscreen())) {
      return { ok: true, cancelled: false } as T;
    }
  } else {
    await ensureOffscreen(reasonForKind(message.kind));
  }
  const timeoutMs =
    message.kind === 'execute-sandbox-code'
      ? (typeof message.timeoutMs === 'number' && message.timeoutMs > 0
          ? message.timeoutMs
          : 60_000) + 15_000
      : 15_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reply = (await Promise.race([
    chrome.runtime.sendMessage(message).finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Offscreen message "${message.kind}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    }),
  ])) as T | { error?: string };
  if (reply && typeof reply === 'object' && 'error' in reply && typeof reply.error === 'string') {
    throw new Error(reply.error);
  }
  return reply as T;
}
