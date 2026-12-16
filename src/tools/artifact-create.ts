import { arr, obj, oneOf, opt, str } from '@earendil-works/pi-schema';
import { createArtifact } from '../artifacts';
import { defineTool } from './define';

/**
 * Create an artifact — a user-facing output the agent wants to surface
 * in the popup and artifacts browser. Use this instead of `opfs_write`
 * when the thing you're writing is meant for the human to read, view,
 * or browse.
 *
 * Good uses: summaries, digests, journal entries, meeting notes,
 * screenshots, extracted quotes, translations, reports.
 *
 * Keep using `opfs_write` / `storage_set` for internal state: cursors,
 * dedup keys, event logs, snapshots, settings the user never needs to
 * look at directly.
 */
export const artifactCreate = defineTool({
  description:
    "Save a user-facing output (an 'artifact') so it appears in the popup and artifacts browser. " +
    "Use for anything the human will want to read, view, or browse later. " +
    "For internal state (cursors, dedup keys, raw logs), use opfs_write / storage_set instead. " +
    "Images must be passed as base64 without the `data:` prefix.",
  parameters: obj({
    kind: oneOf(['markdown', 'html', 'json', 'text', 'image-png', 'image-jpeg'] as const, {
      description: 'Content kind. Affects how the artifact is rendered in the browser.',
    }),
    title: str({
      minLength: 1,
      maxLength: 200,
      description: 'Short, human-readable title. Shown in the list view.',
    }),
    content: str({
      minLength: 1,
      description:
        'Text content for text kinds; base64 (no data: URI prefix) for image kinds.',
    }),
    tags: opt(
      arr(str(), {
        description: "Optional tags for filtering (e.g. ['summary', 'arxiv']).",
      }),
    ),
    sourceUrl: opt(
      str({
        description:
          'Optional URL this artifact was derived from (the original page, event URL, etc.).',
      }),
    ),
  }),
  execute: async ({ kind, title, content, tags, sourceUrl }) => {
    try {
      const entry = await createArtifact({ kind, title, content, tags, sourceUrl });
      return {
        ok: true as const,
        artifactId: entry.artifactId,
        path: entry.path,
      };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  },
});
