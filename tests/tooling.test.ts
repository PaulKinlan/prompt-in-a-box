import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { compile } from '@earendil-works/pi-schema';

import {
  mergeExampleManifest,
  sanitizeWebAccessibleResources,
} from '../scripts/lib/manifest-merge.js';
import { scanTools, scanEvents } from '../scripts/lib/registry-scanner.js';
import { parseInspirationArgs, inspirationAnalysisSchema } from '../scripts/lib/inspiration.js';
import { extractPermissionsFromPrompt } from '../build.js';

const templateManifest = JSON.parse(
  readFileSync(resolve('scripts/templates/manifest.json'), 'utf8'),
);

describe('scripts/lib/manifest-merge hardening', () => {
  it('blocks normalized relative, case-variant, and wildcard patterns matching prompt.md/config.json', () => {
    const cleaned = sanitizeWebAccessibleResources([
      {
        resources: [
          'prompt.md',
          './prompt.md',
          '/PROMPT.MD',
          'config.json',
          './Config.JSON',
          '*',
          '*.md',
          '*.json',
          '**/*',
          '**/*.md',
          '*prompt*',
          '*config*',
          'assets/widget.png',
          'assets/*.svg',
        ],
        matches: ['<all_urls>'],
      },
      {
        resources: ['*', '*.md', '*.json', './prompt.md'],
        matches: ['<all_urls>'],
      },
    ]);

    assert.deepEqual(cleaned, [
      {
        resources: ['assets/widget.png', 'assets/*.svg'],
        matches: ['<all_urls>'],
      },
    ]);
  });

  it('preserves custom exampleManifest.action.default_title when specified', () => {
    const merged = mergeExampleManifest(
      templateManifest,
      {
        name: 'My Cool Extension',
        action: {
          default_title: 'Open My Cool Dashboard',
        },
      },
      'my-cool-extension',
    );
    assert.equal(merged.name, 'My Cool Extension');
    assert.equal(merged.action.default_title, 'Open My Cool Dashboard');

    const mergedFallback = mergeExampleManifest(
      templateManifest,
      { name: 'Fallback Title Ext' },
      'fallback-title-ext',
    );
    assert.equal(mergedFallback.action.default_title, 'Fallback Title Ext');
  });

  it('merges slimmed focus-mode and dynamic-tab-manager manifests without <all_urls> or scripting', () => {
    for (const slug of ['focus-mode', 'dynamic-tab-manager']) {
      const exampleManifest = JSON.parse(
        readFileSync(resolve(`examples/${slug}/manifest.json`), 'utf8'),
      );
      const merged = mergeExampleManifest(templateManifest, exampleManifest, slug);
      assert.equal(merged.permissions.includes('scripting'), false, `${slug} should not require scripting`);
      assert.equal(merged.host_permissions.includes('<all_urls>'), false, `${slug} should not require <all_urls>`);
    }
  });
});

describe('scripts/lib/registry-scanner (TypeScript Compiler API)', () => {
  it('parses all tools cleanly with untruncated descriptions including apostrophes', () => {
    const tools = scanTools(resolve('.'));
    assert.ok(tools.length >= 70, `expected >= 70 tools, got ${tools.length}`);

    const byName = new Map(tools.map((t) => [t.name, t]));

    const expectations: Array<{ name: string; permission: string; descIncludes: string; paramIncludes: string }> = [
      {
        name: 'tab_list',
        permission: 'tabs',
        descIncludes: "List the user's open browser tabs across windows.",
        paramIncludes: 'ungroupedOnly',
      },
      {
        name: 'bookmark_search',
        permission: 'bookmarks',
        descIncludes: "Search the user's bookmarks by keyword",
        paramIncludes: 'query',
      },
      {
        name: 'history_search',
        permission: 'history',
        descIncludes: "Search the user's browsing history.",
        paramIncludes: 'maxResults',
      },
      {
        name: 'opfs_read',
        permission: 'None (Always available)',
        descIncludes: "Read a text file from the extension's sandboxed file system (OPFS).",
        paramIncludes: 'path',
      },
      {
        name: 'tab_open',
        permission: 'tabs',
        descIncludes: "Returns the new tab's id and title",
        paramIncludes: 'url',
      },
      {
        name: 'window_list',
        permission: 'None (Always available)',
        descIncludes: "List the user's browser windows.",
        paramIncludes: 'populate',
      },
    ];

    for (const exp of expectations) {
      const tool = byName.get(exp.name);
      assert.ok(tool, `missing scanned tool: ${exp.name}`);
      assert.equal(tool.permission, exp.permission);
      assert.ok(
        tool.description.includes(exp.descIncludes),
        `${exp.name} description mismatch: ${tool.description}`,
      );
      assert.ok(
        tool.parameters.includes(exp.paramIncludes),
        `${exp.name} parameters missing ${exp.paramIncludes}: ${tool.parameters}`,
      );
    }

    for (const tool of tools) {
      assert.notEqual(
        tool.description,
        'Granted extension tool.',
        `${tool.name} fell back to placeholder description`,
      );
      assert.equal(
        tool.description.endsWith('\\'),
        false,
        `${tool.name} description appears apostrophe-truncated: ${tool.description}`,
      );
    }
  });

  it('scans immediate and queued event sources from src/events/registry.ts', () => {
    const events = scanEvents(resolve('.'));
    assert.ok(events.immediate.some((e) => e.id === 'contextMenus.onClicked'));
    assert.ok(events.immediate.some((e) => e.id === 'commands.onCommand'));
    assert.ok(events.queued.some((e) => e.id === 'tabs.onUpdated'));
    assert.ok(events.queued.some((e) => e.id === 'tabGroups.onUpdated'));
  });
});

describe('scripts/lib/inspiration & build.js helpers', () => {
  it('preserves query-string "=" characters in --from= URLs', () => {
    const parsed = parseInspirationArgs([
      '--from=https://example.com/mockup.png?token=abc=123&size=lg',
      'Build a dashboard',
    ]);
    assert.deepEqual(parsed.inspirationTargets, [
      'https://example.com/mockup.png?token=abc=123&size=lg',
    ]);
    assert.equal(parsed.userPrompt, 'Build a dashboard');
  });

  it('aligns inspirationAnalysisSchema themes and agentSettings field types', () => {
    const base = {
      name: 'Sample',
      slug: 'sample',
      description: 'Desc',
      intentSummary: 'Intent',
      visualAndUi: {
        hasUi: true,
        theme: 'warm-paper',
        suggestedTitle: 'Sample',
        keyMetrics: [],
        keyActions: [],
      },
      triggers: {
        alarmMinutes: 30,
        immediateEvents: [],
        queuedEvents: [],
      },
      permissions: ['storage'],
      optional_permissions: [],
      host_permissions: [],
      optional_host_permissions: [],
      codeModeStrategy: 'Batch with Promise.all',
      agentSettings: [
        { id: 'enabled', label: 'Enabled', hint: 'Toggle', type: 'boolean', defaultValue: true },
        {
          id: 'mode',
          label: 'Mode',
          hint: 'Choose mode',
          type: 'select',
          defaultValue: 'warn',
          options: [{ label: 'Warn', value: 'warn' }],
        },
      ],
      iconBrief: { symbol: 'spark', colors: ['#fff'], styleDescription: 'clean' },
    };

    const validator = compile(inspirationAnalysisSchema, { coerce: true });
    assert.equal(validator.parse(base).ok, true);
    assert.equal(
      validator.parse({
        ...base,
        visualAndUi: { ...base.visualAndUi, theme: 'dark' },
      }).ok,
      true,
    );
    assert.equal(
      validator.parse({
        ...base,
        agentSettings: [{ id: 'bad', label: 'Bad', hint: 'Bad', type: 'number', defaultValue: '1' }],
      }).ok,
      false,
    );
  });

  it('extractPermissionsFromPrompt extracts required permissions cleanly without grabbing later paragraphs', () => {
    const sample = `
# Example

## Required permissions
\`notifications\`, \`clipboardWrite\`, \`offscreen\`.

(Commands are declared in manifest's top-level \`commands\` block, not in \`permissions\`.)
`;
    assert.deepEqual(extractPermissionsFromPrompt(sample), [
      'notifications',
      'clipboardWrite',
      'offscreen',
    ]);
  });
});
