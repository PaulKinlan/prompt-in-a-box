import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pruneAuditIndex, AUDIT_DIR, type AuditIndexEntry } from '../src/audit';
import { pruneArtifactIndex, type ArtifactIndexEntry } from '../src/artifacts';
import { pruneScreenshots, SCREENSHOT_DIR } from '../src/tools/tab-screenshot';

describe('OPFS pruning (#22)', () => {
  it('deletes orphaned per-run audit JSON files when the audit index is capped', async () => {
    const entries: AuditIndexEntry[] = Array.from({ length: 5 }, (_, i) => ({
      runId: `run-${i}`,
      startedAt: 1000 - i,
      status: 'ok',
      provider: 'google',
      model: 'gemini-3.8-flash',
      summary: `run ${i}`,
      toolCallCount: 0,
      estimatedCost: 0,
    }));

    const deleted: string[] = [];
    const { kept, evicted } = await pruneAuditIndex(entries, 3, async (path) => {
      deleted.push(path);
    });

    assert.equal(kept.length, 3);
    assert.equal(evicted.length, 2);
    assert.deepEqual(deleted, [`${AUDIT_DIR}/run-3.json`, `${AUDIT_DIR}/run-4.json`]);
  });

  it('deletes evicted artifact detail files and prunes empty date folders', async () => {
    const entries: ArtifactIndexEntry[] = [
      {
        artifactId: 'a1',
        createdAt: 3,
        kind: 'markdown',
        title: 'Newest',
        path: 'artifacts/2026-05-02/newest-a1.md',
        size: 10,
      },
      {
        artifactId: 'a2',
        createdAt: 2,
        kind: 'markdown',
        title: 'Same day',
        path: 'artifacts/2026-05-02/same-a2.md',
        size: 10,
      },
      {
        artifactId: 'a3',
        createdAt: 1,
        kind: 'markdown',
        title: 'Old day',
        path: 'artifacts/2026-05-01/old-a3.md',
        size: 10,
      },
    ];

    const files = new Map<string, Set<string>>([
      ['artifacts/2026-05-02', new Set(['newest-a1.md', 'same-a2.md'])],
      ['artifacts/2026-05-01', new Set(['old-a3.md'])],
    ]);
    const removedPaths: string[] = [];

    const adapter = {
      remove: async (p: string) => {
        removedPaths.push(p);
        const lastSlash = p.lastIndexOf('/');
        const dir = p.slice(0, lastSlash);
        const name = p.slice(lastSlash + 1);
        if (files.has(p)) {
          files.delete(p);
        } else {
          files.get(dir)?.delete(name);
        }
      },
      list: async (dir: string) => {
        return Array.from(files.get(dir) ?? []).map((name) => ({ name, kind: 'file' as const }));
      },
    };

    const { kept, evicted } = await pruneArtifactIndex(entries, 1, adapter);
    assert.equal(kept.length, 1);
    assert.equal(evicted.length, 2);
    assert.ok(removedPaths.includes('artifacts/2026-05-02/same-a2.md'));
    assert.ok(removedPaths.includes('artifacts/2026-05-01/old-a3.md'));
    // Empty 2026-05-01 directory removed, non-empty 2026-05-02 directory preserved
    assert.ok(removedPaths.includes('artifacts/2026-05-01'));
    assert.equal(removedPaths.includes('artifacts/2026-05-02'), false);
  });

  it('retains only the newest screenshots in OPFS', async () => {
    const names = [
      '2026-05-01T10-00-00-000Z.png',
      '2026-05-02T10-00-00-000Z.png',
      '2026-05-03T10-00-00-000Z.png',
      '2026-05-04T10-00-00-000Z.png',
    ];
    const deleted: string[] = [];

    const removed = await pruneScreenshots(
      {
        list: async () => names.map((name) => ({ name, kind: 'file' })),
        remove: async (p) => {
          deleted.push(p);
        },
      },
      2,
    );

    assert.deepEqual(removed, [
      `${SCREENSHOT_DIR}/2026-05-02T10-00-00-000Z.png`,
      `${SCREENSHOT_DIR}/2026-05-01T10-00-00-000Z.png`,
    ]);
    assert.deepEqual(deleted, removed);
  });
});
