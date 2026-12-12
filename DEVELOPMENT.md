# Development Guide - Rich Markdown Diff

This document is for developers who want to contribute to the extension or understand its internals.

## Technical Architecture

### Extension & Host Integration (`src/`)

- `src/extension.ts`: Main entry point. Registers commands, Custom Editor Providers (`DiffEditorProvider`, `ConflictEditorProvider`), Webview message handlers (`attachDiffWebviewMessageHandler`), file watchers, clipboard comparison, and local resource roots.
- `src/commandTarget.ts`: Normalizes Explorer, editor, and SCM command payloads into a consistent comparison target and hint.
- `src/gitDiffResolver.ts`: Resolves Git-backed comparisons for working tree, staged, untracked, deleted, and `HEAD`-based Markdown diffs.
- `src/gitBlameResolver.ts`: Streams `git blame --porcelain` metadata (including SHA-256 commit hashes) for hover annotations.
- `src/conflictEditorProvider.ts`: Custom text editor provider for the Visual Conflict Resolver (2-way and `diff3` merge conflicts, local image resolution, stale-version guards).
- `src/exportHtml.ts`: Exports rendered diffs as self-contained standalone HTML documents with asset allowlist/root checks and symlink protection.
- `src/markdownDiff.ts`: Core orchestrator for frontmatter extraction, Markdown rendering, diffing (`htmldiff-js`), and Marp slide delegation.
- `src/wikilinksPlugin.ts`: `markdown-it` plugin for `[[wikilink]]` parsing and validation.

### Markdown Rendering & Diff Pipeline (`src/markdown/`)

- `src/markdown/renderer.ts`: Configures `markdown-it`, KaTeX, Highlight.js, GitHub Alerts, footnotes, task lists, Obsidian, and MDX plugins, plus `data-line` source-map injection.
- `src/markdown/structuralDiff.ts`: Tokenization (`replaceComplexBlocksWithTokens`), attribute masking/restoration, chunked diffing, HTML nesting repair (`fixInvalidNesting`, `balanceDiffTags`, `cleanupUnbalancedDiffTags`), list/math/alert refinement, and post-condition integrity checks.
- `src/markdown/tableDiff.ts`: Row/column-aware structured HTML table diffing.
- `src/markdown/mermaidDiff.ts`: Semantic element-level flowchart diffing for Mermaid diagrams.
- `src/markdown/marpRenderer.ts`: Marp slide rendering, CSS scoping (`scopeMarpCss`), `@import` allowlisting, and script isolation.
- `src/markdown/mdxPlugin.ts`: Native parsing/rendering for MDX, Docusaurus, and Astro Starlight components (Tabs, Steps, Badges, Cards, Admonitions).
- `src/markdown/obsidianPlugin.ts`: Support for Obsidian `#tags` and `![[transclusions]]`.
- `src/markdown/conflictParser.ts`: Parser, HTML renderer, and document reconstructor for Git merge conflicts (`<<<<<<<`, `|||||||`, `=======`, `>>>>>>>`).
- `src/markdown/sanitizer.ts` & `src/markdown/domUtils.ts`: `sanitize-html` configuration, CSS/URI filtering, reserved Webview UI ID stripping, and quote-aware linear HTML tag scanning.
- `src/markdown/webviewTemplate.ts`: Webview HTML/CSS/JS template for split/inline views, scroll sync, folding, Quick Edit, image swipe/onion-skin, and Overview Ruler.

### Localization & Assets

- `package.nls.json`, `package.nls.ja.json`, `package.nls.zh-cn.json`: Extension manifest translations (`en`, `ja`, `zh-cn`).
- `l10n/bundle.l10n*.json`: Runtime `l10n.t(...)` string bundles (`en`, `ja`, `zh-cn`).
- `images/`: Brand assets and screenshots.

## Security & Engineering Invariants

When modifying rendering, diffing, or host message handlers, preserve these invariants:

- **Sanitization & CSP**: All untrusted Markdown/HTML passes through `sanitize-html` (`src/markdown/sanitizer.ts`), Webview `<style>`/`<script>` elements use per-session CSP nonces, and Marp CSS is scoped and filtered against `</style>` breakouts, `url()` exfiltration, and `position: fixed`/`sticky` overlays.
- **Path & Asset Boundaries**: Wikilinks, local links, and HTML export asset inlining must stay within allowed roots (`isPathInsideRoot` / `allowedRoots`) and reject symlinks escaping those roots.
- **Linear-Time Parsing (ReDoS Defense)**: HTML scanning, block consolidation, checkbox cleanup, and CSS filtering must avoid polynomial/catastrophic regex backtracking; prefer quote-aware linear scanners (`domUtils.ts`).
- **Localization Sync**: Keep all keys and `{0}` placeholders synchronized across `en`, `ja`, and `zh-cn` in `package.nls*.json` and `l10n/bundle.l10n*.json` (enforced by `src/test/unit/l10nSync.test.ts`).

## Getting Started

1. **Clone the repository.**
2. **Install dependencies:**
   ```bash
   pnpm install
   ```
3. **Compile the code:**
   ```bash
   pnpm run compile
   ```
4. **Run/Debug:**
   - Open this project in VS Code.
   - Press `F5` to launch an "Extension Development Host" instance.

## Testing

- **Unit Tests**: `pnpm run test:unit` (Tests diff logic, security, ReDoS guards, parsers, and l10n key sync in isolation).
- **Integration Tests**: `pnpm test` (Runs VS Code Extension Host integration tests in `src/test/suite/`).
- **Visual & Browser Behavior Tests (Playwright)**:
  - `pnpm run test:visual:docker`: Run VRT and Webview browser behavior tests (`src/test/visual/`) inside Docker (recommended for environment consistency).
  - `pnpm run test:visual:update`: Update baseline screenshots (run inside Docker).
  - `pnpm run test:visual`: Run Playwright tests locally (may have anti-aliasing differences compared to CI).

> [!IMPORTANT]
> To ensure consistency between local development and CI, always use the Docker-based commands for generating and verifying baseline screenshots.

## Local VSIX Smoke Test

1. Build a package with `pnpm run package`.
2. Install the generated `.vsix` into a normal VS Code window.
3. Validate Source Control diffs for unstaged-only, staged-only, mixed staged/unstaged, untracked, and deleted Markdown changes.
4. Validate that the editor title action only appears when the active Markdown file has a meaningful Git-backed diff (and stays hidden in Markdown preview diffs).
5. Validate that an already-open SCM diff retargets its labels and baseline correctly when the same file moves between unstaged and staged states.
6. Validate rendered diffs for tables, Mermaid (including flowchart element-level diffs), KaTeX, alerts, MDX/Obsidian, clipboard comparison, and split/inline view toggling.
7. Validate that KaTeX inline and block math renders with correct font metrics (not just raw symbols).
8. Validate Quick Edit, `rich-markdown-diff.doubleClickAction` (`openSource` and `openModifiedBeside`), and double-click navigation in both Split and Inline modes.
9. Validate Visual Conflict Resolver on both 2-way and `diff3` (`|||||||`) conflicts, including local image previews.
10. Validate **Export Diff to HTML** (including files outside the workspace) and verify the exported file opens cleanly in a browser.
11. Validate that the panel remains stable while staging, unstaging, and editing the same Markdown file, and that split view keeps both panes evenly sized during refreshes.

## Quality Control

- **Linting**: `pnpm run lint` (Checks for style and common errors using ESLint).
- **Auto-fix**: `pnpm exec eslint src --fix`.
- **CI**: `.github/workflows/ci.yml` runs compile, lint, unit tests, and VS Code integration tests on every PR and push to `main`; `.github/workflows/vrt.yml` runs Playwright VRT in Docker.
- **Release baseline**: `pnpm run compile`, `pnpm run lint`, `pnpm run test:unit`, `pnpm test`, `pnpm run test:visual:docker`, then `pnpm run package`.

## License

This project is licensed under the MIT License.
