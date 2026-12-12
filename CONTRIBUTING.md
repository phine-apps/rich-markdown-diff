# Contributing to Rich Markdown Diff

First off, thank you for considering contributing to Rich Markdown Diff!

## How Can I Contribute?

### Reporting Bugs

- **Check for existing issues.**
- **Use a clear and descriptive title.**
- **Describe the exact steps** to reproduce the problem.

### Suggesting Enhancements

- **Make sure it fits the goals** of the project.
- **Detail your idea** clearly.

### Pull Requests

1. **Create a new branch** for your feature or bug fix.
2. **Write clear commit messages.**
3. **Include tests** (unit, integration, or Playwright behavior/VRT tests) covering your changes.
4. **Keep localization in sync**: If you add or modify user-facing strings, update all three locales (`en`, `ja`, `zh-cn`) in `package.nls*.json` and `l10n/bundle.l10n*.json`.
5. **Ensure all checks pass** (`compile`, `lint`, `test:unit`, and VRT when UI/rendering changes).

## Development Setup

1. **Clone the repository.**
2. **Install dependencies:**
   ```bash
   pnpm install
   ```
3. **Compile and Lint:**
   ```bash
   pnpm run compile
   pnpm run lint
   ```
4. **Run Extension:**
   - Open this folder in VS Code.
   - Press `F5` to start debugging (Launches a new Extension Development Host window).
5. **Run Tests:**
   ```bash
   # Unit tests (including l10n key sync & security tests)
   pnpm run test:unit

   # VS Code integration tests
   pnpm test

   # Visual Regression & Webview browser behavior tests (Docker, matches CI)
   pnpm run test:visual:docker
   ```

For architecture details, security invariants, and the local VSIX smoke test checklist, see [DEVELOPMENT.md](DEVELOPMENT.md).

## License

By contributing, you agree that your contributions will be licensed under the MIT License of the project.
