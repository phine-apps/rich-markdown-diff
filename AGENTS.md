# Rich Markdown Diff

VS Code extension providing visual Markdown diffing with Git integration, KaTeX math, Mermaid diagrams, Marp slides, and Quick Edit.

## Tech Stack & Layout
- **Runtime / Tooling**: TypeScript, VS Code Extension API (`^1.80.0`), `pnpm`, `esbuild`, ESLint, Mocha, Playwright
- **Key Paths**:
  - `src/extension.ts`: Extension entrypoint, commands, and Webview / Custom Editor integration
  - `src/markdownDiff.ts`: Core Markdown rendering (`markdown-it`) and diff orchestration (`htmldiff-js`)
  - `src/markdown/`: Diff post-processing (`structuralDiff.ts`, `tableDiff.ts`, `mermaidDiff.ts`), sanitization (`sanitizer.ts`, `domUtils.ts`), renderers (`renderer.ts`, `marpRenderer.ts`, `mdxPlugin.ts`, `obsidianPlugin.ts`), and Webview template (`webviewTemplate.ts`)
  - `src/gitDiffResolver.ts`, `src/commandTarget.ts`, `src/exportHtml.ts`: Git diff resolution, command targeting, and HTML export
  - `package.nls*.json`, `l10n/`: Localization bundles (`en`, `ja`, `zh-cn`)

## Essential Commands
- **Install**: `pnpm install`
- **Build**: `pnpm run compile`
- **Lint**: `pnpm run lint`
- **Unit Tests**: `pnpm run test:unit`
- **Integration Tests (VS Code)**: `pnpm test`
- **Visual Regression Tests (Docker, recommended)**: `pnpm run test:visual:docker`
- **Update VRT Baselines (Docker)**: `pnpm run test:visual:update`
- **Package VSIX**: `pnpm run package`

## Basic Guidelines
- Always use `pnpm` (do not mix `npm` or `yarn`).
- Generate and verify VRT baseline screenshots via Docker (`pnpm run test:visual:docker` / `test:visual:update`) for CI parity.
- Keep user-facing strings synchronized across `package.nls.json`, `package.nls.ja.json`, `package.nls.zh-cn.json`, and `l10n/`.
