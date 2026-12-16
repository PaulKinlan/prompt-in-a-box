# Building and packaging

How to build the root extension, build an example as its own extension, scaffold a new one, and package the result. Everything here is driven by `package.json` scripts.

- [Prerequisites](#prerequisites)
- [Development loop](#development-loop)
- [Building an example as a standalone extension](#building-an-example-as-a-standalone-extension)
- [How an example manifest is merged](#how-an-example-manifest-is-merged)
- [npm run use](#npm-run-use)
- [Packaging](#packaging)
- [Versioning](#versioning)
- [Scaffolding with npm run create](#scaffolding-with-npm-run-create)
- [Icons](#icons)
- [The Studio](#the-studio)
- [Adding a tool](#adding-a-tool)

## Prerequisites

- Node.js and npm. The repo is developed on Node 22. No `engines` field is declared.
- Chrome 120 or newer (the esbuild target).
- The `zip` command on your `PATH`, for `npm run pack`.
- `sharp` (installed by `npm install`) for icon generation.
- Optional: `GEMINI_API_KEY` for `npm run create` and AI-generated icons.

## Development loop

```sh
npm install
npm run watch        # rebuilds dist/ when a source file changes
```

Load the repository root with **Load unpacked** once. After a rebuild, press the reload button on the extension's card in `chrome://extensions`. A change to `prompt.md` or `config.json` needs a reload too, because `config.json` is cached and the cached UI is only cleared on reload.

`npm run watch` does not bump the version or regenerate anything other than the bundles. `npm run build` does more:

1. Regenerates `src/generated-examples.json` from `examples/` (the Studio's starter templates).
2. Bundles every entry point into `dist/` and copies the HTML and CSS.
3. Compares a content hash with the stored `pack_hash` and, if it changed, bumps the patch version in `package.json`, `manifest.json`, `config.json` and the templates.

So an ordinary build can leave version changes in your working tree. That is expected. Commit them or discard them as you prefer.

Useful flags: `node build.js --prod` minifies and omits source maps.

To debug a run, open the service worker's DevTools from `chrome://extensions`. Every step, tool call and result is logged there, and mirrored to the console of any open popup, side panel or options page.

## Building an example as a standalone extension

```sh
npm run build <example>          # for instance: npm run build focus-mode
```

This turns `examples/<example>/` into a loadable extension:

1. Fails if `prompt.md` is missing.
2. Writes a complete `manifest.json` by merging the example's manifest over the baseline template (see the next section). If the example has no manifest, one is generated with a name derived from the folder.
3. Copies `scripts/templates/config.json` if the example has no `config.json`.
4. Copies any missing icon sizes from the repository root.
5. Bundles the runtime into `examples/<example>/dist/`, without the Studio unless you pass `--with-studio`.
6. Updates the version and `pack_hash`, then creates `<example>-<version>.zip` and `<example>.zip` in the folder.

Load `examples/<example>/` with **Load unpacked**.

Note that step 2 **rewrites the example's `manifest.json` in place**. After the first build it is no longer a short partial file but the full merged manifest.

## How an example manifest is merged

Starting from `scripts/templates/manifest.json`, `build.js` applies the example's manifest like this:

| Field | Behaviour |
| --- | --- |
| `name`, `version`, `description` | Taken from the example if present. `action.default_title` is set to the name. |
| `action` | Shallow-merged over the template. |
| `permissions` | **Replaces** the template's list. |
| `optional_permissions` | Union with the template's list, minus anything already required. |
| `host_permissions` | Union with the template's list, so `<all_urls>` and the provider origins are always present. |
| `sandbox`, `content_security_policy` | Always taken from the template. |
| `prompt_in_a_box` | Removed. Its `pack_hash`, if any, is moved to `config.json`. |
| Anything else (`commands`, `omnibox`, `background`, `side_panel`, …) | Taken from the template. Keys that exist only in the example are **dropped**. |

Two consequences worth knowing:

- Because `permissions` replaces the baseline, list everything the extension needs, including the runtime's own `storage`, `alarms`, `offscreen` and `sidePanel`. A manifest that lists only `["storage"]` produces an extension with no scheduler, no clipboard or `code_mode` (both need `offscreen`), and no side panel.
- You cannot narrow host access or add a `commands` or `omnibox` block through an example manifest. Edit the built manifest afterwards, or change the template.

## npm run use

```sh
npm run use <example>     # copy the example over the root files
npm run use default       # restore the baseline templates
npm run use               # list examples
```

`use` copies the example's `prompt.md`, `manifest.json` and `config.json` to the repository root (falling back to the templates for a missing manifest or config), then tells you to rebuild and reload.

Caveats:

- It **overwrites** the root `prompt.md`, `manifest.json` and `config.json` without a backup. The root prompt is the Studio hub. Use git to get it back.
- `npm run use default` restores `scripts/templates/prompt.md`, which is the tab-hygiene sample, **not** the Studio hub prompt that the repository ships at the root.
- The example's manifest is copied as is, without merging. If the example has only a partial manifest that has never been built (for example one with just `name`, `description` and `permissions`), the root manifest will be missing `manifest_version`, `background` and the rest, and Chrome will refuse to load it. Run `npm run build <example>` first so the example has a complete manifest, or prefer loading the example folder directly.

For these reasons, building the example as a standalone extension is the recommended way to try one.

## Packaging

```sh
npm run pack                 # root extension → prompt-in-a-box-<version>.zip and prompt-in-a-box.zip
npm run pack <example>       # example → examples/<example>/<example>-<version>.zip and <example>.zip
npm run release              # build then pack, root extension
```

The root zip contains `prompt.md`, `manifest.json`, `config.json`, the icons and the runtime in `dist/` (including the Studio). Source maps, sources and `examples/` are left out. An example zip is the example folder minus source maps, other zips and Studio files.

Flags: `--no-bump`, `--force-bump`, `--minor`, `--major`, and `--with-studio` for examples. Older zips in the target folder are deleted first.

`npm run pack` builds without `--prod`, so the bundles are not minified. The background and Studio bundles are several megabytes each.

Before uploading to the Chrome Web Store, review the manifest. The baseline requests `<all_urls>` and a long list of optional permissions, both of which the store asks you to justify. Trim them to what your prompt uses.

## Versioning

`scripts/version.js` keeps the version consistent and bumps it when content changes.

- The content hash covers `prompt.md`, `config.json` and `manifest.json` (ignoring `version` and `pack_hash`), the icons and the files in `dist/`.
- On build or pack, a changed hash bumps the patch version. The first time, the hash is recorded without a bump.

```sh
npm run version:status            # versions and hash state across the workspace
npm run bump                      # bump the root patch version
npm run bump -- minor             # or major, or an explicit 1.2.3
npm run bump -- focus-mode minor  # bump an example
```

## Scaffolding with npm run create

```sh
export GEMINI_API_KEY=…
npm run create "Bookmark hygiene assistant that finds dead links"
npm run create mockup.png "Build a tab manager inspired by this design"
npm run create -- --from ./spec.md --pro --pack
```

The script asks a Gemini model to produce a blueprint, then writes `examples/<slug>/` with a `prompt.md`, `manifest.json`, `config.json` and icons. Inspiration can be images, SVGs, PDFs, documents, directories or URLs.

| Option | Meaning |
| --- | --- |
| `--from`, `-i`, `--image`, `--file <path-or-url>` | An inspiration source. Repeatable. |
| `--model <id>`, `--pro`, `--flash` | Choose the Gemini model. The script falls back from the larger model to the faster one on failure. |
| `--slug <slug>` | Override the folder name. |
| `--dry-run` | Print the blueprint without writing files. |
| `--use` | Activate the new example at the root (see the caveats above). |
| `--pack` | Build and zip it. |
| `--no-icons` | Skip icon generation. |

The key is read from `GEMINI_API_KEY`, `GOOGLE_API_KEY` or `GOOGLE_GENERATIVE_AI_API_KEY`. `GEMINI_MODEL` sets the default model.

The output is model-written. Read the generated prompt and, in particular, the permissions in the generated manifest before you load it.

## Icons

```sh
npm run icons                        # root and every example, skipping ones that already have icons
npm run icons -- --force             # regenerate everything
npm run icons -- --only=focus-mode   # one example
npm run icons -- --no-ai             # procedural glyphs only
```

Each extension gets `icon-16.png`, `icon-32.png`, `icon-48.png`, `icon-128.png` and `icon.png`. With `GEMINI_API_KEY` or `OPENAI_API_KEY` set, an image model draws the icon from the extension's name and description. Without a key, a flat icon is composed from a gradient and a glyph chosen from the name. `ICON_PROVIDER` (`google`, `openai` or `none`) and `ICON_MODEL` override the defaults.

## The Studio

The Studio does the same job as the CLI, inside the browser. Open it from the root extension's popup.

- Create a project from scratch, from an example, or from a description and attachments.
- Edit the prompt, permissions, settings and UI, with a live preview of the declarative UI.
- **Activate** runs the project inside the root extension as a live override, so you can test without packaging. Only the prompt and config change. The host extension's permissions stay as they are.
- Infer the permissions a prompt needs from its text, then review and apply them.
- Compile a zip, or export an unpacked folder straight to disk.

Projects are stored in the browser profile (`chrome.storage.local`), not in the repository. Export anything you want to keep.

Differences from the CLI build:

- The Studio reuses the runtime bundles of the extension it is running in. It does not recompile source.
- It writes its own `config.json`, with a single provider's model list.
- Like the CLI, it does not add `commands` or `omnibox` blocks.

The Studio is hidden unless `ui.showStudio` is true. The root `config.json` enables it. Example builds leave it out unless you pass `--with-studio`.

## Adding a tool

1. Create `src/tools/my-tool.ts` exporting a tool built with `tool()` from `ai` and a Zod `inputSchema`. Use an existing file such as `src/tools/bookmark-search.ts` as a model.
2. Register it in `TOOLS_BY_PERMISSION` in `src/tools/index.ts` under the permission that gates it, or under `__always__`.
3. If the permission is new, add it to `optional_permissions` in `scripts/templates/manifest.json` and the root `manifest.json`, and add an entry to `CAPABILITIES` in `src/capabilities.ts` so it appears in the options page.
4. If the tool changes browser state, call `recordAction()` with an undo payload (and add the inverse in `src/action-history.ts`), and mark the affected ids with the helpers in `src/events/mutation-guard.ts` so the agent does not react to its own change.
5. Run `npm run typecheck` and `npm run build`.

The tool cannot make network requests to arbitrary hosts: the extension CSP restricts `connect-src` to the provider APIs.

To add an event source, add an entry to `src/events/registry.ts`, and to `WAKEABLE_QUEUED_EVENTS` in `src/events/dispatcher.ts` if prompts should be able to wake on it.
