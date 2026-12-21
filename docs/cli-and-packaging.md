# CLI Tooling, Icons, Versioning & Packaging

Prompt in a Box ships Node scripts (`engines.node >= 22`) for building the extension, scaffolding multimodal AI examples, switching active prompts, generating icon sets, auto-bumping content-hashed versions, and packaging Chrome-ready `.zip` archives.

## `package.json` Scripts Overview

| Command | Underlying Script | Purpose |
| --- | --- | --- |
| `npm run build` | `node build.js` | Bundles TypeScript entrypoints (`esbuild`) into `dist/` (with shared ESM chunks, `dist/runtime-manifest.json`, and `dist/examples-catalog.json`) and regenerates `src/generated-examples.json`. |
| `npm run build:prod` | `node build.js --prod` | Builds a minified, sourcemap-free production bundle into `dist/`. |
| `npm run build:examples` | `node build.js --all-examples` | Builds the root workspace plus all standalone production examples into `dist/examples/<slug>/`. |
| `npm run build <slug>` | `node build.js <slug>` | Builds a standalone unpacked extension into `dist/examples/<slug>/` without modifying `examples/<slug>/`. |
| `npm run watch` | `node build.js --watch` | Runs esbuild in incremental watch mode for root `dist/` (pruning stale chunks and watching `src/*.html` / `src/ui-renderer.css`). |
| `npm run typecheck` | `tsc --noEmit` | Type-checks the TypeScript codebase. |
| `npm test` | `node scripts/run-tests.js` | Compiles and runs pure-Node unit tests in `tests/*.test.ts` via `node --test` (does not launch Chrome). |
| `npm run use <slug>` | `node scripts/use.js <slug>` | Activates an example in the repo root (backs up `prompt.md`, `manifest.json`, `config.json` to `.pib-backup/`). |
| `npm run use default` | `node scripts/use.js default` | Restores the default Studio Hub workspace (`default` or `reset`). |
| `npm run create "<idea>"` | `node scripts/create.js` | Scaffolds a new example under `examples/<slug>/` from text and/or multimodal inspiration files/URLs. |
| `npm run icons` | `node scripts/gen-icons.js` | Generates `icon-16/32/48/128.png` + `icon.png` for the root and all examples. |
| `npm run pack` | `node scripts/pack.js` | Builds (`--prod` by default) and packages the root extension into `prompt-in-a-box.zip` and `prompt-in-a-box-<version>.zip`. |
| `npm run pack <slug>` | `node scripts/pack.js <slug>` | Builds (`--prod` by default) and packages an example into `examples/<slug>/<slug>.zip` and `<slug>-<version>.zip`. |
| `npm run release` | `node scripts/pack.js` | Full root production build + pack release workflow (alias of `npm run pack`; pass `--dev` to opt out of `--prod`). |
| `npm run bump` | `node scripts/version.js` | Increments semver (`patch`, `minor`, `major`, explicit `X.Y.Z`, or `<slug> [type]`). |
| `npm run version:status` | `node scripts/version.js --status` | Prints current version and SHA-256 content hash status across root and all examples. |

---

## Building & Bundling (`build.js`)

`build.js` uses `esbuild` (`format: 'esm'`, `platform: 'browser'`, `target: ['chrome120']`) to compile:

- `dist/background.js` (`src/background.ts`)
- `dist/popup.js` + `dist/popup.html` (`src/popup.ts`)
- `dist/sidepanel.js` + `dist/sidepanel.html` (`src/sidepanel.ts`)
- `dist/options.js` + `dist/options.html` (`src/options.ts`)
- `dist/offscreen.js` + `dist/offscreen.html` (`src/offscreen.ts`)
- `dist/artifacts-browser.js` + `dist/artifacts.html` (`src/artifacts-browser.ts`)
- `dist/sandbox.js` + `dist/sandbox.html` (`src/sandbox.ts`)
- `dist/ui-renderer.css`
- `dist/chunks/*` — shared ESM code-splitting chunks referenced across module entrypoints
- `dist/runtime-manifest.json` — index of runtime files, shared chunks, and Studio files consumed by the in-browser compiler (`src/compiler.ts`)
- `dist/studio.js` + `dist/studio.html` + `dist/examples-catalog.json` (included for root builds, or standalone examples when `--with-studio` is passed)

### MV3 CSP, SDK Shims & Pure-Browser Bundling

- **Zero-`eval` Validation**: Tool and CLI schemas use `@earendil-works/pi-schema`, compiling pure-JS JSON Schema validators with zero `eval` or `new Function` calls — no runtime CSP banners or JITless workarounds are required.
- **Browser-Native SDK Shims (`src/sdk-shims/*`)**: At bundle time, `build.js` aliases `@google/genai`, `openai`, and `@anthropic-ai/sdk` to lightweight native `fetch` shims (`src/sdk-shims/{google-genai,openai,anthropic,sse}.ts`), saving ~1 MB minified with zero runtime dependency on those SDKs inside the extension. Pass `--full-sdks` to bundle the upstream packages instead.
- **Zero Node.js Stubs**: `@earendil-works/pi-agent-core`, `@earendil-works/pi-ai/providers/{anthropic,google,openai}`, and `@earendil-works/pi-schema` bundle cleanly with `platform: 'browser'` for Chrome MV3 service workers without `node:*` or MCP SDK shims.
- **Catalog Generation**: Every `build.js` invocation scans `examples/*` and writes `src/generated-examples.json`. When Studio is included (`includeStudio`), `copyAndOptimizeStaticAssets()` also writes `dist/examples-catalog.json` (minified JSON on `--prod`, copied as-is otherwise; tracked under `studioFiles` in `dist/runtime-manifest.json`). Standalone non-Studio example builds omit `examples-catalog.json`.

### Build CLI Flags

- `npm run build <example-slug>` or `npm run build -- --example=<example-slug>` — builds a standalone unpacked extension to `dist/examples/<example-slug>/`, merging the example's `manifest.json` onto [`scripts/templates/manifest.json`](../scripts/templates/manifest.json) without modifying source files under `examples/<example-slug>/`.
- `--all-examples` (via `npm run build:examples`) — builds the root workspace plus all standalone examples (production-minified by default unless `--dev` is passed), grouped by provider-pruning defines.
- `--with-studio` — retains `dist/studio.html`, `dist/studio.js`, and `dist/examples-catalog.json` in standalone example builds.
- `--full-sdks` — disables `src/sdk-shims/*` aliasing and bundles the full upstream provider SDK packages.
- `--prod` (via `npm run build:prod`) — disables linked sourcemaps, minifies JS/CSS and inline `<style>` blocks, strips HTML comments, and drops `debugger`.
- `--no-bump` (or `PIB_NO_BUMP=1`) — skips content-hash version syncing after a root build.

---

## Scaffolding New Examples (`npm run create`)

`scripts/create.js` scans the repository's live tool and event registries (`scripts/lib/registry-scanner.js`), analyzes optional multimodal inspiration (`scripts/lib/inspiration.js` — images, screenshots, mockups, SVGs, PDFs, documents, directories, or URLs) via Gemini, and writes `examples/<slug>/` containing `prompt.md`, `manifest.json`, `config.json`, `README.md`, and icon PNGs.

Requires `GEMINI_API_KEY` (or `GOOGLE_GENERATIVE_AI_API_KEY` / `GOOGLE_API_KEY`) in the environment. Calls the Gemini REST API directly via Node 22 native `fetch()` (with no `@google/genai` or `@earendil-works/pi-ai` Node runtime import) and automatically falls back across the Gemini 4 lineup (`gemini-4-carbon`, `gemini-4-neon`, `gemini-4-hydrogen`) (`scripts/lib/ai-models.js`).

```sh
npm run create "Clean tabs by topic"
npm run create mockup.png "Build a tab manager inspired by this design"
npm run create -- --from ./spec.md --pro --use
npm run create -- --from https://example.com/screenshot.png --pack
```

Supported flags:

| Flag | Description |
| --- | --- |
| `--from`, `-i`, `--image`, `--file <path-or-url>` | Multimodal inspiration source (repeatable). |
| `--model <id>` | Gemini model override (defaults to `GEMINI_MODEL` or `gemini-4-hydrogen`). |
| `--pro`, `-p` | Shortcut for `gemini-4-carbon`. |
| `--flash`, `-f` | Shortcut for `gemini-4-hydrogen`. |
| `--slug <slug>` | Override target `examples/<slug>/` directory name. |
| `--dry-run` | Analyze intent and print inferred architecture without writing files. |
| `--use` | Activate the created example in the workspace root (`scripts/use.js`). |
| `--pack` | Build and package a standalone ZIP (`scripts/pack.js`). |
| `--no-icons` | Skip icon generation. |

---

## Switching Active Examples (`npm run use`)

`scripts/use.js` activates any folder under `examples/` in the repository root:

```sh
npm run use <example-name>
npm run build
```

- Backs up existing root `prompt.md`, `manifest.json`, and `config.json` into `.pib-backup/` before overwriting.
- Merges `examples/<example-name>/manifest.json` onto [`scripts/templates/manifest.json`](../scripts/templates/manifest.json) via `scripts/lib/manifest-merge.js`.
- Copies `examples/<example-name>/config.json` if present (otherwise restores [`scripts/templates/config.json`](../scripts/templates/config.json)).
- Run `npm run use default` (or `npm run use reset`) to restore [`scripts/templates/studio-prompt.md`](../scripts/templates/studio-prompt.md), [`scripts/templates/manifest.json`](../scripts/templates/manifest.json), and [`scripts/templates/studio-config.json`](../scripts/templates/studio-config.json).

---

## Icon Generation (`npm run icons`)

Every extension needs `icon-16.png`, `icon-32.png`, `icon-48.png`, `icon-128.png`, and `icon.png` (`scripts/gen-icons.js` + `scripts/lib/icons.js`, rasterized with `sharp`).

```sh
npm run icons                      # root + every example (skips existing icons)
npm run icons -- --force           # regenerate everything
npm run icons -- --only=focus-mode # single example only
npm run icons -- --no-ai           # skip image model, use procedural vector glyphs
npm run icons -- --no-root         # skip root project icon
```

Two generation modes:

- **AI generation (preferred)**: If `GEMINI_API_KEY` (`GOOGLE_GENERATIVE_AI_API_KEY` / `GOOGLE_API_KEY`) or `OPENAI_API_KEY` is set, renders a bespoke icon from the extension's name, description, and `iconBrief` (defaults: `gemini-nano-banana-2.1` for Google, `gpt-image-2.5-flare` for OpenAI). Override with `ICON_MODEL` or force `ICON_PROVIDER=google|openai|none`.
- **Procedural fallback**: With no key (or `--no-ai`), draws a crisp flat rounded-square gradient with a hand-drawn glyph matched to the extension's intent (e.g., funnel for organizer, bookmark ribbon, camera for screenshot) — no network required.

`npm run create` runs icon generation automatically as its final step unless `--no-icons` is passed.

---

## Packaging & Content-Hash Versioning (`npm run pack`, `release`, `bump`)

### Root Package (`npm run pack` / `npm run release`)

- Runs `node build.js --prod` (unless `--dev` or `PIB_SKIP_BUILD` is set).
- Syncs version via `scripts/version.js` (`syncVersionOnPack`), computing a deterministic SHA-256 hash across `prompt.md`, normalized `config.json`, normalized `manifest.json`, icons, and `dist/` outputs recursively (including `dist/chunks/`, excluding `dist/examples/`, dotfiles, and `*.map`). If contents changed since `pack_hash`, patch version auto-bumps across `package.json`, `package-lock.json`, `manifest.json`, `config.json`, and `scripts/templates/*`.
- Stages only runtime files (`prompt.md`, `manifest.json`, `config.json`, icons, and `dist/*` including `dist/chunks/*` and `dist/runtime-manifest.json`) and creates `prompt-in-a-box.zip` + `prompt-in-a-box-<version>.zip` (excluding `examples/`, `src/`, tests, and `*.map`).
- Flags: `--dev`, `--force-bump`, `--no-bump`, `--minor`, `--major`.

### Standalone Example Package (`npm run pack <example-name>`)

- Runs `node build.js <example-name> --prod` (unless `--dev` or `PIB_SKIP_BUILD` is set) into `dist/examples/<example-name>/`.
- Removes older `.zip` files in `examples/<example-name>/`, excludes `*.map`, `*studio*`, and `dist/runtime-manifest.json` (unless `--with-studio` is passed), and writes `examples/<example-name>/<example-name>-<version>.zip` plus canonical `examples/<example-name>/<example-name>.zip`.

---

## Automated Unit Tests (`npm test`)

`npm test` executes `scripts/run-tests.js`, which uses `esbuild` to transpile `tests/*.test.ts` into an isolated temporary directory under `os.tmpdir()` and runs them with Node's native test runner (`node --test`). No browser or Chrome process is launched.

Current test suites in `tests/` (13 suites on disk):

- `tests/chrome-bridge-and-optimizations.test.ts` — Universal `chrome.*` Bridge guards, discovery, dry-run simulation, undo snapshot capture, and optimization checks.
- `tests/compiler-and-codemode.test.ts` — Compiler CRC32/PKZIP archive builder, `resolveRuntimeDistFiles`, `NON_OPTIONAL_PERMISSIONS` stripping, `code_mode` RPC guards, and wakeable event trigger detection.
- `tests/event-queue.test.ts` — OPFS event queue batch preservation (`MAX_EVENTS_PER_BATCH = 50`) and prompt-scoped event subscription detection.
- `tests/hardening-regressions.test.ts` — Security and runtime hardening regression tests.
- `tests/manifest-merge.test.ts` — Manifest merging, host permission narrowing, `commands`/`omnibox` preservation, and `web_accessible_resources` hygiene.
- `tests/opfs-pruning.test.ts` — Audit index (`500`), artifact index + empty date folder (`2,000`), and screenshot (`50`) pruning.
- `tests/pi-runtime.test.ts` — Pi SDK runtime (`defineTool` / `toPiAgentTools` validation & coercion, `withNativeProviderTools` & Google grounding/code-execution extraction, and deterministic `runPiAgentLoop` / `Agent` execution with `fauxProvider`).
- `tests/scheduling.test.ts` — System alarm `prompt-in-a-box-tick` deletion protection, scheduled-run timestamp rules, and 85% jitter guard.
- `tests/sdk-shims.test.ts` — Browser-native `src/sdk-shims/*` (`@google/genai`, `openai`, `@anthropic-ai/sdk`, SSE parsing) compatibility tests.
- `tests/security-and-runtime.test.ts` — Runtime security boundary and guard tests.
- `tests/tooling.test.ts` — `manifest-merge` hardening, TypeScript Compiler API tool/event registry scanner, `inspirationAnalysisSchema` validation, and `extractPermissionsFromPrompt`.
- `tests/ui-security.test.ts` — `chrome-api` allowlists, SVG/icon/image sanitization, CSS & model `customCss` stripping, `message-guard` sender/policy verification, `resolvePromptPath`, and `agentSettings` key resolution.
- `tests/voice-input.test.ts` — Web Speech dictation helpers and voice-input state checks for Studio quick-create.
