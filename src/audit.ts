/**
 * Audit log.
 *
 * Every agent run captures:
 *   - trigger, timestamps, duration, status
 *   - provider / model
 *   - full tool-call trace (name, args, result, duration, whether blocked)
 *   - token usage (input / output / cost per step)
 *   - final text summary
 *
 * Audit entries live in OPFS under `audit/<runId>.json` so each can be
 * arbitrarily large without crowding chrome.storage.local (which has
 * a 10 MB quota per extension). The list of run IDs lives in
 * chrome.storage.local for fast pagination in the options page.
 *
 * The options page reads entries lazily via OPFS when the user expands
 * a row, so the list view stays cheap even with a few thousand runs.
 */

import { opfs } from './storage/opfs';
import { withKeyLock } from './storage/mutex';

export const AUDIT_DIR = 'audit';
const INDEX_KEY = '__pib_audit_index';
const AUDIT_INDEX_LOCK = 'audit_index';
export const MAX_AUDIT_ENTRIES = 500;

export interface AuditToolCall {
  at: number;
  name: string;
  args: unknown;
  /** Present when the tool finished. */
  durationMs?: number;
  /** Present when the tool returned successfully or with a handled error. */
  result?: unknown;
  /** Set if a pre/post-tool hook blocked this call. */
  blocked?: boolean;
  error?: string;
}

export interface AuditEntry {
  runId: string;
  startedAt: number;
  finishedAt?: number;
  trigger:
    | 'alarm'
    | 'manual'
    | 'event'
    | 'onboarding-test'
    | 'install'
    | 'update'
    | 'startup';
  status: 'ok' | 'error' | 'skipped' | 'stopped';
  provider: string;
  model: string;
  /** One-line summary for the list view. */
  summary: string;
  /** Full final text the model returned, if any. */
  finalText?: string;
  steps?: number;
  toolCalls: AuditToolCall[];
  /** Aggregated usage across all steps of this run. */
  tokens: {
    input: number;
    output: number;
    estimatedCost: number;
  };
  /** Set on error path. */
  error?: string;
}

export interface AuditIndexEntry {
  runId: string;
  startedAt: number;
  trigger?: AuditEntry['trigger'];
  status: AuditEntry['status'];
  provider: string;
  model: string;
  summary: string;
  durationMs?: number;
  toolCallCount: number;
  totalTokens?: number;
  estimatedCost: number;
}

/**
 * Trims an audit index to `maxEntries` and deletes the evicted per-run OPFS
 * detail files (`audit/<runId>.json`) so orphaned files do not grow without bound.
 */
export async function pruneAuditIndex(
  entries: AuditIndexEntry[],
  maxEntries = MAX_AUDIT_ENTRIES,
  removeFile: (path: string) => Promise<void> = (p) => opfs.remove(p),
): Promise<{ kept: AuditIndexEntry[]; evicted: AuditIndexEntry[] }> {
  const kept = entries.slice(0, maxEntries);
  const evicted = entries.slice(maxEntries);
  for (const old of evicted) {
    try {
      await removeFile(`${AUDIT_DIR}/${old.runId}.json`);
    } catch {
      // File may already be missing — ignore.
    }
  }
  return { kept, evicted };
}

const SAFE_RUN_ID_RE = /^[a-zA-Z0-9_-]+$/;

/**
 * Append a full audit entry. Writes the detailed record to OPFS and a
 * thin summary to the chrome.storage index, pruning any evicted OPFS files.
 */
export async function writeAudit(entry: AuditEntry): Promise<void> {
  const summary: AuditIndexEntry = {
    runId: entry.runId,
    startedAt: entry.startedAt,
    trigger: entry.trigger,
    status: entry.status,
    provider: entry.provider,
    model: entry.model,
    summary: entry.summary,
    durationMs: entry.finishedAt ? entry.finishedAt - entry.startedAt : undefined,
    toolCallCount: entry.toolCalls.length,
    totalTokens: (entry.tokens?.input ?? 0) + (entry.tokens?.output ?? 0),
    estimatedCost: entry.tokens.estimatedCost,
  };

  await withKeyLock(AUDIT_INDEX_LOCK, async () => {
    try {
      await opfs.writeText(
        `${AUDIT_DIR}/${entry.runId}.json`,
        JSON.stringify(entry, null, 2),
      );
    } catch (err) {
      // OPFS failure shouldn't hide the run from the list. Fall through
      // to updating the index anyway so the operator at least sees
      // *something* happened.
      console.warn('[audit] OPFS write failed, continuing:', err);
    }

    const { [INDEX_KEY]: existing = [] } = await chrome.storage.local.get(INDEX_KEY);
    const { kept } = await pruneAuditIndex(
      [summary, ...(existing as AuditIndexEntry[])],
      MAX_AUDIT_ENTRIES,
    );
    await chrome.storage.local.set({ [INDEX_KEY]: kept });
  });
}

export async function getAuditIndex(): Promise<AuditIndexEntry[]> {
  const { [INDEX_KEY]: stored = [] } = await chrome.storage.local.get(INDEX_KEY);
  return stored as AuditIndexEntry[];
}

export async function getAuditEntry(runId: string): Promise<AuditEntry | null> {
  if (!SAFE_RUN_ID_RE.test(runId)) return null;
  try {
    const raw = await opfs.readText(`${AUDIT_DIR}/${runId}.json`);
    return JSON.parse(raw) as AuditEntry;
  } catch {
    return null;
  }
}

export async function clearAudit(): Promise<void> {
  await withKeyLock(AUDIT_INDEX_LOCK, async () => {
    await chrome.storage.local.set({ [INDEX_KEY]: [] });
    try {
      const entries = await opfs.list(AUDIT_DIR);
      for (const e of entries) {
        if (e.kind === 'file' && e.name.endsWith('.json')) {
          await opfs.remove(`${AUDIT_DIR}/${e.name}`);
        }
      }
    } catch {
      // Directory may not exist yet — ignore.
    }
  });
}

export function newRunId(): string {
  // Short, sortable, enough collision resistance for a single
  // extension instance. Timestamp + 4 hex chars.
  const t = Date.now().toString(36);
  const rnd = Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return `${t}-${rnd}`;
}
