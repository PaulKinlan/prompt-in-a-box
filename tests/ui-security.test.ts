import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateChromeApiCall,
  resolveSafeIcon,
  isSafeImageSrc,
  sanitizeCssColor,
  sanitizeCssGradient,
  sanitizeCustomCss,
} from '../src/security/ui-sanitizer';
import {
  isAuthorizedExtensionSender,
  checkMessagePolicy,
} from '../src/security/message-guard';
import {
  resolvePromptPath,
  getAgentSettingsStorageKey,
  LEGACY_AGENT_SETTINGS_KEY,
} from '../src/config';

describe('declarative UI sanitizer & renderer security (#19)', () => {
  it('enforces strict allowlist and URL checks on chrome-api button actions', () => {
    assert.equal(
      validateChromeApiCall('tabs.create', [{ url: 'https://example.com' }]).allowed,
      true,
    );
    assert.equal(validateChromeApiCall('runtime.openOptionsPage', []).allowed, true);

    // Block arbitrary/dangerous APIs
    assert.equal(validateChromeApiCall('cookies.getAll', [{}]).allowed, false);
    assert.equal(validateChromeApiCall('browsingData.remove', [{}, { cookies: true }]).allowed, false);
    assert.equal(validateChromeApiCall('scripting.executeScript', [{}]).allowed, false);
    assert.equal(validateChromeApiCall('tabs.remove', [1]).allowed, false);
    assert.equal(validateChromeApiCall('__proto__.polluted', []).allowed, false);

    // Block unsafe URL schemes in allowlisted navigation APIs
    assert.equal(
      validateChromeApiCall('tabs.create', [{ url: 'javascript:alert(1)' }]).allowed,
      false,
    );
    assert.equal(
      validateChromeApiCall('tabs.update', [1, { url: 'chrome://settings' }]).allowed,
      false,
    );
  });

  it('prevents raw HTML/SVG injection in icon rendering', () => {
    const known = resolveSafeIcon('spark');
    assert.ok(known && known.kind === 'svg');

    const emoji = resolveSafeIcon('✨');
    assert.deepEqual(emoji, { kind: 'text', text: '✨' });

    assert.equal(resolveSafeIcon('<svg><foreignObject><script>alert(1)</script></foreignObject></svg>'), null);
    assert.equal(resolveSafeIcon('</span><img src=x onerror=alert(1)>'), null);
  });

  it('blocks unsafe image src URIs', () => {
    assert.equal(isSafeImageSrc('https://example.com/pic.png'), true);
    assert.equal(isSafeImageSrc('data:image/png;base64,iVBORw0KGgo='), true);
    assert.equal(isSafeImageSrc('javascript:alert(1)'), false);
    assert.equal(isSafeImageSrc('data:image/svg+xml;base64,PHN2Zz4='), false);
    assert.equal(isSafeImageSrc('data:text/html,<script>alert(1)</script>'), false);
  });

  it('sanitizes CSS tokens and drops/restricts customCss against injection', () => {
    assert.equal(sanitizeCssColor('#2563eb'), '#2563eb');
    assert.equal(sanitizeCssColor('rgb(37, 99, 235)'), 'rgb(37, 99, 235)');
    assert.equal(sanitizeCssColor('#fff; background: url(https://evil.test)'), null);

    assert.equal(
      sanitizeCssGradient('linear-gradient(135deg, #6366f1, #8b5cf6)'),
      'linear-gradient(135deg, #6366f1, #8b5cf6)',
    );
    assert.equal(sanitizeCssGradient('url(https://evil.test/track.png)'), null);

    // Model-supplied customCss is always dropped
    assert.equal(sanitizeCustomCss('.ui-title { color: red; }', 'model'), '');

    // Author-supplied customCss is scoped and stripped of unsafe rules/declarations
    const sanitized = sanitizeCustomCss(
      `
      @import url("https://evil.test/x.css");
      .ui-title {
        color: #111827;
        background: url(https://evil.test/bg.png);
        position: fixed;
        content: "spoofed";
        border-radius: 8px;
      }
      `,
      'prompt',
    );
    assert.match(sanitized, /^\.ui-container \.ui-title \{/);
    assert.match(sanitized, /color: #111827/);
    assert.match(sanitized, /border-radius: 8px/);
    assert.doesNotMatch(sanitized, /@import|url\(|position|content/);
  });
});

describe('service worker sender guard, UI flags, and config wiring (#26)', () => {
  const extId = 'abcdefghijklmnop';
  const baseUrl = `chrome-extension://${extId}/`;

  it('verifies extension sender origin and rejects external/content-script senders', () => {
    assert.equal(
      isAuthorizedExtensionSender({ id: extId, url: `${baseUrl}dist/popup.html` }, extId, baseUrl),
      true,
    );
    assert.equal(
      isAuthorizedExtensionSender(
        { id: extId, tab: { id: 1, url: `${baseUrl}dist/options.html` }, url: `${baseUrl}dist/options.html` },
        extId,
        baseUrl,
      ),
      true,
    );
    // Reject another extension
    assert.equal(
      isAuthorizedExtensionSender({ id: 'other-ext', url: `${baseUrl}dist/popup.html` }, extId, baseUrl),
      false,
    );
    // Reject web page content script tab
    assert.equal(
      isAuthorizedExtensionSender(
        { id: extId, tab: { id: 2, url: 'https://evil.example/' }, url: 'https://evil.example/' },
        extId,
        baseUrl,
      ),
      false,
    );
  });

  it('enforces UI allow* flags in service worker policy checks', () => {
    assert.equal(checkMessagePolicy('run-now', { allowManualRun: false }).allowed, false);
    assert.equal(checkMessagePolicy('ui-interaction', { allowManualRun: false }).allowed, false);
    assert.equal(checkMessagePolicy('clear-audit', { allowClearAudit: false }).allowed, false);
    assert.equal(checkMessagePolicy('list-artifacts', { allowArtifacts: false }).allowed, false);
    assert.equal(checkMessagePolicy('delete-artifact', { allowDeleteArtifacts: false }).allowed, false);
    assert.equal(checkMessagePolicy('test-provider', { allowTestConnection: false }).allowed, false);
    assert.equal(checkMessagePolicy('studio-test-run', { showStudio: false }).allowed, false);

    assert.equal(checkMessagePolicy('run-now', { allowManualRun: true }).allowed, true);
    assert.equal(checkMessagePolicy('studio-test-run', { showStudio: true }).allowed, true);
  });

  it('resolves config.prompt and agentSettings.storageKey safely', () => {
    assert.equal(resolvePromptPath({ prompt: 'prompts/custom.md' }), 'prompts/custom.md');
    assert.equal(resolvePromptPath({ prompt: '../secret.md' }), 'prompt.md');
    assert.equal(resolvePromptPath({ prompt: 'https://evil.test/p.md' }), 'prompt.md');
    assert.equal(resolvePromptPath({}), 'prompt.md');

    assert.equal(
      getAgentSettingsStorageKey({ storageKey: 'sorting_hat_state', fields: [] }),
      'sorting_hat_state',
    );
    assert.equal(getAgentSettingsStorageKey({ storageKey: '', fields: [] }), LEGACY_AGENT_SETTINGS_KEY);
    assert.equal(
      getAgentSettingsStorageKey({ storageKey: '__pib_reserved', fields: [] }),
      LEGACY_AGENT_SETTINGS_KEY,
    );
  });
});

describe('Batch 5 UI renderer & accessibility hardening', () => {
  it('scopes form IDs, guards preview RPCs, and avoids nested interactive console controls', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const rendererSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'ui-renderer.ts'),
      'utf8',
    );
    const rendererCss = fs.readFileSync(
      path.join(process.cwd(), 'src', 'ui-renderer.css'),
      'utf8',
    );
    const artifactsSrc = fs.readFileSync(
      path.join(process.cwd(), 'src', 'artifacts-browser.ts'),
      'utf8',
    );

    // Namespaced DOM IDs
    assert.match(rendererSrc, /pib-ui-\$\{this\.viewName\}-\$\{safe\}/);
    assert.match(rendererSrc, /private async sendRuntimeMessage</);
    // Only the helper itself and module-level fetchLiveLogs() call chrome.runtime.sendMessage directly
    assert.equal((rendererSrc.match(/chrome\.runtime\.sendMessage\(/g) || []).length, 2);

    // Non-nested console header toggle button
    assert.match(rendererSrc, /ui-console-toggle-btn/);
    assert.match(rendererCss, /\.ui-console-toggle-btn\s*\{/);
    assert.match(rendererSrc, /aria-expanded/);
    assert.match(rendererSrc, /role="switch"|setAttribute\('role', 'switch'\)/);
    assert.match(rendererSrc, /radiogroup/);
    assert.match(rendererSrc, /aria-labelledby/);

    // Artifact viewer focus trap
    assert.match(artifactsSrc, /handleViewerFocusTrap/);
    assert.match(artifactsSrc, /removeEventListener\('keydown', handleViewerFocusTrap\)/);
  });
});
