/**
 * Offscreen document worker.
 *
 * Provides DOM-dependent operations the service worker can't do itself:
 *   - clipboard writes via navigator.clipboard
 *   - DOMParser (HTML → structured data)
 *   - Sandboxed iframe host for code_mode async JavaScript execution
 *
 * Speaks chrome.runtime messages. The background SW addresses us by
 * setting `target: 'offscreen'` on the message envelope. Messages with
 * a different target are ignored so the SW's own run-now / get-audit
 * RPCs don't hit us.
 */

import { isAuthorizedExtensionSender } from './security/message-guard';

const activeSandboxes = new Map<string, () => void>();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return false;

  if (
    !isAuthorizedExtensionSender(
      sender,
      chrome.runtime.id,
      chrome.runtime.getURL(''),
    )
  ) {
    sendResponse({ error: 'Unauthorized message sender' });
    return false;
  }

  (async () => {
    try {
      switch (msg.kind) {
        case 'clipboard-write-text': {
          const text = String(msg.text ?? '');
          let copied = false;
          const ta = document.createElement('textarea');
          try {
            ta.value = text;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.top = '-9999px';
            ta.style.left = '-9999px';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            copied = document.execCommand('copy');
          } catch {
            copied = false;
          } finally {
            ta.remove();
          }
          if (!copied && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
          } else if (!copied) {
            throw new Error('Failed to write text to clipboard from offscreen document');
          }
          sendResponse({ ok: true });
          return;
        }
        case 'clipboard-read-text': {
          let text: string | null = null;
          if (navigator.clipboard?.readText) {
            try {
              text = await navigator.clipboard.readText();
            } catch {
              text = null;
            }
          }
          if (text === null) {
            const ta = document.createElement('textarea');
            try {
              ta.style.position = 'fixed';
              ta.style.top = '-9999px';
              ta.style.left = '-9999px';
              ta.style.opacity = '0';
              document.body.appendChild(ta);
              ta.focus();
              const pasted = document.execCommand('paste');
              if (pasted) {
                text = ta.value;
              }
            } catch {
              text = null;
            } finally {
              ta.remove();
            }
          }
          if (text === null) {
            throw new Error('Failed to read text from clipboard in offscreen document');
          }
          sendResponse({ ok: true, text });
          return;
        }
        case 'play-audio-tone': {
          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (!AudioCtx) {
            throw new Error('Web Audio API is unavailable in this browser');
          }
          const frequency = Math.min(Math.max(Number(msg.frequency) || 660, 100), 4000);
          const durationMs = Math.min(Math.max(Number(msg.durationMs) || 220, 30), 5000);
          const volume = Math.min(Math.max(Number(msg.volume) || 0.15, 0.01), 0.5);
          const waveType: OscillatorType = msg.type === 'triangle' ? 'triangle' : 'sine';

          const ctx = new AudioCtx();
          try {
            if (ctx.state === 'suspended') {
              await ctx.resume();
            }
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            const now = ctx.currentTime;
            const durationSec = durationMs / 1000;
            const attackSec = Math.min(0.02, durationSec * 0.2);
            const releaseStart = Math.max(now + attackSec, now + durationSec - Math.min(0.04, durationSec * 0.3));

            osc.type = waveType;
            osc.frequency.setValueAtTime(frequency, now);

            gain.gain.setValueAtTime(0.0001, now);
            gain.gain.exponentialRampToValueAtTime(volume, now + attackSec);
            gain.gain.setValueAtTime(volume, releaseStart);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

            osc.connect(gain);
            gain.connect(ctx.destination);

            await new Promise<void>((resolve, reject) => {
              const timer = setTimeout(() => {
                ctx.close().catch(() => {});
                reject(new Error('Audio playback timed out'));
              }, durationMs + 2000);
              osc.onended = () => {
                clearTimeout(timer);
                ctx.close().catch(() => {});
                resolve();
              };
              osc.start(now);
              osc.stop(now + durationSec + 0.01);
            });
          } catch (err) {
            ctx.close().catch(() => {});
            throw err;
          }

          sendResponse({ ok: true, frequency, durationMs, volume, type: waveType });
          return;
        }
        case 'builtin-ai-invoke': {
          const outcome = await invokeBuiltinAiInOffscreen(
            String(msg.feature ?? ''),
            typeof msg.action === 'string' ? msg.action : undefined,
            Array.isArray(msg.args) ? msg.args : [],
          );
          sendResponse(outcome);
          return;
        }
        case 'parse-html': {
          const html = String(msg.html ?? '');
          const doc = new DOMParser().parseFromString(html, 'text/html');
          doc.querySelectorAll('script, style, noscript, template').forEach((el) => el.remove());
          sendResponse({
            ok: true,
            title: doc.title,
            text: (doc.body?.textContent ?? '').replace(/\s+/g, ' ').trim(),
          });
          return;
        }
        case 'execute-sandbox-code': {
          const { execId, nonce, code, input, toolNames } = msg;
          const timeoutMs = Math.min(Math.max(Number(msg.timeoutMs) || 60_000, 1000), 180_000);
          const outcome = await executeCodeInSandbox({
            execId,
            nonce,
            code,
            input,
            toolNames: Array.isArray(toolNames) ? toolNames : [],
            timeoutMs,
          });
          sendResponse(outcome);
          return;
        }
        case 'cancel-sandbox-code': {
          const execId = typeof msg.execId === 'string' ? msg.execId : '';
          const cancel = activeSandboxes.get(execId);
          if (cancel) {
            cancel();
          }
          sendResponse({ ok: true, cancelled: Boolean(cancel) });
          return;
        }
        default:
          sendResponse({ error: `unknown offscreen kind: ${msg.kind}` });
      }
    } catch (err) {
      sendResponse({ error: err instanceof Error ? err.message : String(err) });
    }
  })();
  return true; // keep channel open for async
});

interface SandboxRunOptions {
  execId: string;
  nonce: string;
  code: string;
  input: unknown;
  toolNames: string[];
  timeoutMs: number;
}

function executeCodeInSandbox(opts: SandboxRunOptions): Promise<{
  ok: boolean;
  result?: unknown;
  error?: string;
  stack?: string;
  logs: string[];
  durationMs: number;
}> {
  return new Promise((resolve) => {
    const startTime = Date.now();
    const logs: string[] = [];
    let settled = false;

    const iframe = document.createElement('iframe');
    iframe.src = chrome.runtime.getURL('dist/sandbox.html');
    iframe.style.display = 'none';
    iframe.setAttribute('title', 'prompt-in-a-box code sandbox');
    document.body.appendChild(iframe);

    let timer: ReturnType<typeof setTimeout>;
    let logFlushTimer: ReturnType<typeof setTimeout> | null = null;
    const pendingLogBatch: string[] = [];

    const flushLogBatch = () => {
      if (logFlushTimer) {
        clearTimeout(logFlushTimer);
        logFlushTimer = null;
      }
      if (pendingLogBatch.length === 0) return;
      const batchedText = pendingLogBatch.splice(0, pendingLogBatch.length).join('\n');
      chrome.runtime
        .sendMessage({
          type: 'code-mode-log',
          execId: opts.execId,
          nonce: opts.nonce,
          text: batchedText,
        })
        .catch(() => {});
    };

    const cleanup = () => {
      clearTimeout(timer);
      flushLogBatch();
      activeSandboxes.delete(opts.execId);
      window.removeEventListener('message', onMessage);
      try {
        iframe.remove();
      } catch {
        // already removed
      }
    };

    const settle = (val: {
      ok: boolean;
      result?: unknown;
      error?: string;
      stack?: string;
    }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        ...val,
        logs,
        durationMs: Date.now() - startTime,
      });
    };

    timer = setTimeout(() => {
      settle({
        ok: false,
        error: `Sandbox script execution timed out after ${opts.timeoutMs}ms`,
      });
    }, opts.timeoutMs);

    activeSandboxes.set(opts.execId, () => {
      settle({
        ok: false,
        error: 'Sandbox script execution aborted',
      });
    });

    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow) return;
      const data = event.data;
      if (data?.type === 'pib:sandbox-ready') {
        sendExecute();
        return;
      }
      if (!data || data.execId !== opts.execId || data.nonce !== opts.nonce) return;

      switch (data.type) {
        case 'pib:code-tool-call': {
          (async () => {
            try {
              const res = (await chrome.runtime.sendMessage({
                type: 'code-mode-tool-call',
                execId: opts.execId,
                nonce: opts.nonce,
                callId: data.callId,
                toolName: data.toolName,
                args: data.args,
              })) as { ok: boolean; result?: unknown; error?: string };

              iframe.contentWindow?.postMessage(
                {
                  type: 'pib:code-tool-result',
                  execId: opts.execId,
                  nonce: opts.nonce,
                  callId: data.callId,
                  ok: res?.ok ?? false,
                  result: res?.result,
                  error: res?.error,
                },
                '*',
              );
            } catch (err: any) {
              iframe.contentWindow?.postMessage(
                {
                  type: 'pib:code-tool-result',
                  execId: opts.execId,
                  nonce: opts.nonce,
                  callId: data.callId,
                  ok: false,
                  error: err instanceof Error ? err.message : String(err),
                },
                '*',
              );
            }
          })();
          break;
        }

        case 'pib:code-chrome-call': {
          (async () => {
            try {
              const res = (await chrome.runtime.sendMessage({
                type: 'code-mode-chrome-call',
                execId: opts.execId,
                nonce: opts.nonce,
                callId: data.callId,
                api: data.api,
                args: data.args,
              })) as { ok: boolean; result?: unknown; error?: string };

              iframe.contentWindow?.postMessage(
                {
                  type: 'pib:code-tool-result',
                  execId: opts.execId,
                  nonce: opts.nonce,
                  callId: data.callId,
                  ok: res?.ok ?? false,
                  result: res?.result,
                  error: res?.error,
                },
                '*',
              );
            } catch (err: any) {
              iframe.contentWindow?.postMessage(
                {
                  type: 'pib:code-tool-result',
                  execId: opts.execId,
                  nonce: opts.nonce,
                  callId: data.callId,
                  ok: false,
                  error: err instanceof Error ? err.message : String(err),
                },
                '*',
              );
            }
          })();
          break;
        }

        case 'pib:code-log': {
          if (logs.length >= 500) break;
          const text = String(data.text ?? '').slice(0, 4000);
          logs.push(text);
          pendingLogBatch.push(text);
          if (!logFlushTimer) {
            logFlushTimer = setTimeout(flushLogBatch, 100);
          }
          break;
        }

        case 'pib:code-result': {
          settle({ ok: true, result: data.result });
          break;
        }

        case 'pib:code-error': {
          settle({ ok: false, error: data.error, stack: data.stack });
          break;
        }
      }
    };

    window.addEventListener('message', onMessage);

    let sent = false;
    const sendExecute = () => {
      if (sent || settled) return;
      sent = true;
      iframe.contentWindow?.postMessage(
        {
          type: 'pib:code-execute',
          execId: opts.execId,
          nonce: opts.nonce,
          code: opts.code,
          input: opts.input,
          toolNames: opts.toolNames,
        },
        '*',
      );
    };

    iframe.addEventListener('load', sendExecute);
    iframe.onerror = () => {
      settle({
        ok: false,
        error: 'Failed to load sandbox iframe',
      });
    };
  });
}

const OFFSCREEN_BUILTIN_AI_MAP: Record<string, { globalName: string; defaultAction: string }> = {
  languageModel: { globalName: 'LanguageModel', defaultAction: 'prompt' },
  summarizer: { globalName: 'Summarizer', defaultAction: 'summarize' },
  translator: { globalName: 'Translator', defaultAction: 'translate' },
  languageDetector: { globalName: 'LanguageDetector', defaultAction: 'detect' },
  writer: { globalName: 'Writer', defaultAction: 'write' },
  rewriter: { globalName: 'Rewriter', defaultAction: 'rewrite' },
};

async function invokeBuiltinAiInOffscreen(
  feature: string,
  action: string | undefined,
  args: unknown[],
): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const info = OFFSCREEN_BUILTIN_AI_MAP[feature];
  if (!info) {
    return {
      ok: false,
      error: `Unsupported Chrome Built-in AI feature "${feature}"`,
    };
  }

  const g = globalThis as Record<string, unknown>;
  const aiNamespace = g.ai as Record<string, unknown> | undefined;
  const api = (g[info.globalName] ?? aiNamespace?.[feature]) as Record<string, unknown> | undefined;

  if (!api || (typeof api !== 'object' && typeof api !== 'function')) {
    return {
      ok: false,
      error: 'Chrome Built-in AI API not available in this browser',
    };
  }

  try {
    let effectiveAction = action || info.defaultAction;
    if (effectiveAction === 'availability' || effectiveAction === 'capabilities') {
      const fn = api[effectiveAction];
      if (typeof fn === 'function') {
        const res = await (fn as (...a: unknown[]) => unknown).apply(api, args);
        return { ok: true, result: res };
      }
      return { ok: true, result: 'unavailable' };
    }

    if (typeof api.create !== 'function') {
      const directFn = api[effectiveAction];
      if (typeof directFn === 'function') {
        const res = await (directFn as (...a: unknown[]) => unknown).apply(api, args);
        return { ok: true, result: res };
      }
      return {
        ok: false,
        error: 'Chrome Built-in AI API not available in this browser',
      };
    }

    let input: unknown = args[0];
    let createOptions: Record<string, unknown> | undefined;
    let invokeOptions: Record<string, unknown> | undefined;

    if (args.length === 1 && input && typeof input === 'object' && !Array.isArray(input)) {
      const obj = input as Record<string, unknown>;
      if (typeof obj.action === 'string') effectiveAction = obj.action;
      if (obj.options && typeof obj.options === 'object') {
        createOptions = obj.options as Record<string, unknown>;
      }
      if (obj.invokeOptions && typeof obj.invokeOptions === 'object') {
        invokeOptions = obj.invokeOptions as Record<string, unknown>;
      }
      input = obj.prompt ?? obj.text ?? obj.input ?? '';
    } else if (args[1] && typeof args[1] === 'object' && !Array.isArray(args[1])) {
      createOptions = args[1] as Record<string, unknown>;
    }

    if (effectiveAction === 'availability' || effectiveAction === 'capabilities') {
      const fn = api[effectiveAction];
      if (typeof fn === 'function') {
        const res = await (fn as (...a: unknown[]) => unknown).apply(
          api,
          createOptions ? [createOptions] : [],
        );
        return { ok: true, result: res };
      }
      return { ok: true, result: 'unavailable' };
    }

    const session = (await (api.create as (opts?: unknown) => Promise<Record<string, unknown>>)(
      createOptions,
    )) as Record<string, unknown>;

    try {
      const actionFn = session?.[effectiveAction];
      if (typeof actionFn !== 'function') {
        return {
          ok: false,
          error: `Built-in AI session for "${feature}" has no method "${effectiveAction}"`,
        };
      }
      const callArgs = invokeOptions ? [input, invokeOptions] : [input];
      const result = await (actionFn as (...a: unknown[]) => unknown).apply(session, callArgs);
      return { ok: true, result };
    } finally {
      if (session && typeof session.destroy === 'function') {
        try {
          (session.destroy as () => void)();
        } catch {
          // ignore cleanup errors
        }
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
