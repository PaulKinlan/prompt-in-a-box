import { obj } from '@earendil-works/pi-schema';
import { opfs } from '../storage/opfs';
import { defineTool } from './define';

/**
 * Chrome doesn't expose an enumeration API for context menu items the
 * extension owns. We keep our own list via the `context_menu_*` tools
 * and mirror it to OPFS so the prompt can query its own registry.
 *
 * Items written here by other tools land in
 * `state/context-menu-index.json`. If nothing is stored yet, returns
 * an empty list.
 */
const INDEX_PATH = 'state/context-menu-index.json';

export interface ContextMenuEntry {
  id: string;
  title?: string;
  contexts?: string[];
  parentId?: string;
  type?: string;
  enabled?: boolean;
  documentUrlPatterns?: string[];
  targetUrlPatterns?: string[];
  checked?: boolean;
}

let indexLock: Promise<void> = Promise.resolve();

function withIndexLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = indexLock.then(fn, fn);
  indexLock = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function readContextMenuIndexUnlocked(): Promise<ContextMenuEntry[]> {
  try {
    const raw = await opfs.readText(INDEX_PATH);
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function readContextMenuIndex(): Promise<ContextMenuEntry[]> {
  return await withIndexLock(() => readContextMenuIndexUnlocked());
}

export async function upsertContextMenuIndex(entry: ContextMenuEntry): Promise<void> {
  return await withIndexLock(async () => {
    const current = await readContextMenuIndexUnlocked();
    const existingIdx = current.findIndex((item) => item.id === entry.id);
    if (existingIdx >= 0) {
      current[existingIdx] = { ...current[existingIdx], ...entry };
    } else {
      current.push(entry);
    }
    await opfs.writeText(INDEX_PATH, JSON.stringify(current, null, 2));
  });
}

export async function removeContextMenuIndex(opts: { id?: string; all?: boolean }): Promise<void> {
  return await withIndexLock(async () => {
    if (opts.all) {
      await opfs.writeText(INDEX_PATH, JSON.stringify([], null, 2));
      return;
    }
    if (!opts.id) return;
    const current = await readContextMenuIndexUnlocked();
    const next = current.filter((item) => item.id !== opts.id);
    await opfs.writeText(INDEX_PATH, JSON.stringify(next, null, 2));
  });
}

export const contextMenuList = defineTool({
  description:
    "List context menu items the agent has registered (tracked in an OPFS-backed registry; Chrome does not expose a query API for context menus).",
  parameters: obj({}),
  execute: async () => {
    return await readContextMenuIndex();
  },
});
