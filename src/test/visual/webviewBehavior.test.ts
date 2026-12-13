/*
 * MIT License
 *
 * Copyright (c) 2026 Rich Markdown Diff Authors
 */

import { expect, type Page, test } from "@playwright/test";
import * as fs from "fs";
import * as path from "path";
import {
  getConflictResolverShellHtml,
  parseConflictBlocks,
  renderConflictBlocks,
} from "../../markdown/conflictParser";
import { MarkdownDiffProvider } from "../../markdownDiff";

let cachedMermaidScript: string | undefined;
function getMermaidScript(): string {
  if (!cachedMermaidScript) {
    const mermaidPath = path.join(
      __dirname,
      "../../../media/mermaid/mermaid.min.js",
    );
    cachedMermaidScript = fs
      .readFileSync(mermaidPath, "utf8")
      .replace(/<\/script>/gi, "<\\/script>");
  }
  return cachedMermaidScript;
}

function buildInteractiveTestHtml(
  provider: MarkdownDiffProvider,
  oldMd: string,
  newMd: string,
  options: {
    defaultViewMode?: "side-by-side" | "inline";
    defaultFoldUnchanged?: boolean;
    blameInfo?: { original?: unknown; modified?: unknown };
    showGitBlame?: boolean;
    lineHoverDelay?: number;
    includeMermaid?: boolean;
    theme?: "light" | "dark";
    imageResolver?: (src: string) => string;
    oldImageResolver?: (src: string) => string;
  } = {},
): string {
  const { html: diffHtml, marpCss, marpJs } = provider.computeDiff(
    oldMd,
    newMd,
    options.imageResolver,
    options.oldImageResolver,
  );
  const rawHtml = provider.getWebviewContent(
    diffHtml,
    "",
    options.includeMermaid ? "__TEST_MERMAID_SCRIPT__" : "",
    "",
    "",
    "Original",
    "Modified",
    "",
    {},
    marpCss,
    marpJs,
    options.blameInfo,
    true,
    options.showGitBlame ?? false,
    options.lineHoverDelay ?? 500,
    "",
    "",
    options.defaultViewMode ?? "side-by-side",
    options.defaultFoldUnchanged ?? false,
  );

  // Inject a mock acquireVsCodeApi before the first <script> tag so we can capture postMessage calls
  const vscodeMock = `<script>
    window.__postedMessages = [];
    window.acquireVsCodeApi = () => ({
      postMessage: (msg) => window.__postedMessages.push(msg),
      getState: () => window.__webviewState || {},
      setState: (s) => { window.__webviewState = s; },
    });
  </script>`;
  const themeClass = options.theme === "light" ? "vscode-light" : "vscode-dark";
  let html = rawHtml
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/i, "")
    .replace("VRT_LAYOUT_CLASS", themeClass)
    .replace("<head>", `<head>${vscodeMock}`);

  if (options.includeMermaid) {
    html = html.replace(
      /<script\b[^>]*src="__TEST_MERMAID_SCRIPT__"[^>]*><\/script>/i,
      () => `<script>${getMermaidScript()}</script>`,
    );
  }
  return html;
}

async function getPostedMessages(
  page: Page,
  command?: string,
): Promise<Array<Record<string, unknown>>> {
  return page.evaluate((cmd) => {
    const msgs = (
      window as unknown as { __postedMessages: Array<Record<string, unknown>> }
    ).__postedMessages;
    return cmd ? msgs.filter((m) => m.command === cmd) : msgs;
  }, command);
}

async function waitForWebviewReady(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    Boolean((window as unknown as { __init_ok?: boolean }).__init_ok),
  );
}

async function getOpenSourceMessages(
  page: Page,
): Promise<Array<Record<string, unknown>>> {
  return page.evaluate(() =>
    (
      window as unknown as { __postedMessages: Array<Record<string, unknown>> }
    ).__postedMessages.filter((m) => m.command === "openSource"),
  );
}

test.describe("Webview Interactive Behavior", () => {
  let provider: MarkdownDiffProvider;

  test.beforeAll(async () => {
    provider = new MarkdownDiffProvider();
    await provider.waitForReady();
  });

  test("posts openSource with correct side on double-click in Split mode", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const oldMd = "# Title\n\nOld paragraph line.\n\nShared paragraph.\n";
    const newMd = "# Title\n\nNew paragraph line.\n\nShared paragraph.\n";

    const splitHtml = buildInteractiveTestHtml(provider, oldMd, newMd, {
      defaultViewMode: "side-by-side",
    });
    await page.setContent(splitHtml, { waitUntil: "domcontentloaded" });
    await waitForWebviewReady(page);

    await page.locator("#left-content p", { hasText: "paragraph line." }).dblclick();
    await page.locator("#right-content p", { hasText: "paragraph line." }).dblclick();
    await expect.poll(() => getOpenSourceMessages(page)).toHaveLength(2);

    const splitOpenMessages = await getOpenSourceMessages(page);
    expect(splitOpenMessages[0]?.side).toBe("original");
    expect(typeof splitOpenMessages[0]?.line).toBe("number");
    expect(splitOpenMessages[1]?.side).toBe("modified");
    expect(typeof splitOpenMessages[1]?.line).toBe("number");

    expect(pageErrors).toEqual([]);
  });

  test("posts openSource with correct side on double-click in Inline mode", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const oldMd =
      "# Title\n\nDeleted only paragraph.\n\nOld paragraph line.\n\nShared paragraph.\n";
    const newMd = "# Title\n\nNew paragraph line.\n\nShared paragraph.\n";

    const inlineHtml = buildInteractiveTestHtml(provider, oldMd, newMd, {
      defaultViewMode: "inline",
    });
    await page.setContent(inlineHtml, { waitUntil: "domcontentloaded" });
    await waitForWebviewReady(page);

    await expect(page.locator("body")).toHaveClass(/inline-mode/);
    await page.locator("#right-content p", { hasText: "paragraph line." }).dblclick();
    await expect.poll(() => getOpenSourceMessages(page)).toHaveLength(1);

    const deletedParagraph = page.locator("#right-content del [data-line]", {
      hasText: "Deleted only paragraph.",
    });
    await expect(deletedParagraph).toBeVisible();
    await deletedParagraph.dblclick();
    await expect.poll(() => getOpenSourceMessages(page)).toHaveLength(2);

    const inlineOpenMessages = await getOpenSourceMessages(page);
    expect(inlineOpenMessages[0]?.side).toBe("modified");
    expect(typeof inlineOpenMessages[0]?.line).toBe("number");
    expect(inlineOpenMessages[1]?.side).toBe("original");
    expect(typeof inlineOpenMessages[1]?.line).toBe("number");

    expect(pageErrors).toEqual([]);
  });

  test("folds unchanged blocks symmetrically and expands paired placeholders on click", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const unchangedParas = Array.from(
      { length: 8 },
      (_, i) => `Unchanged paragraph number ${i + 1}.`,
    ).join("\n\n");
    const oldMd = `${unchangedParas}\n\nChanged old line.\n\n${unchangedParas}\n`;
    const newMd = `${unchangedParas}\n\nChanged new line.\n\n${unchangedParas}\n`;

    const html = buildInteractiveTestHtml(provider, oldMd, newMd, {
      defaultViewMode: "side-by-side",
      defaultFoldUnchanged: true,
    });
    await page.setContent(html, { waitUntil: "domcontentloaded" });
    await waitForWebviewReady(page);

    const leftPlaceholders = page.locator("#left-content .fold-placeholder");
    const rightPlaceholders = page.locator("#right-content .fold-placeholder");
    const placeholders = page.locator(".fold-placeholder");
    await expect(leftPlaceholders.first()).toBeVisible();
    await expect(rightPlaceholders.first()).toBeVisible();

    const initialLeft = await leftPlaceholders.count();
    const initialRight = await rightPlaceholders.count();
    const initialCount = await placeholders.count();
    expect(initialLeft).toBeGreaterThan(0);
    expect(initialRight).toBe(initialLeft);
    expect(initialCount).toBe(initialLeft + initialRight);

    // Clicking a placeholder in the left pane should expand its paired placeholder too
    await leftPlaceholders.first().click();

    await expect(leftPlaceholders).toHaveCount(initialLeft - 1);
    await expect(rightPlaceholders).toHaveCount(initialRight - 1);
    await expect(placeholders).toHaveCount(initialCount - 2);
    expect(pageErrors).toEqual([]);
  });

  test("navigates changes via nextChange and prevChange messages", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const oldMd = "# Section 1\n\nAlpha old.\n\n# Section 2\n\nBeta old.\n";
    const newMd = "# Section 1\n\nAlpha new.\n\n# Section 2\n\nBeta new.\n";

    const html = buildInteractiveTestHtml(provider, oldMd, newMd);
    await page.setContent(html, { waitUntil: "domcontentloaded" });
    await waitForWebviewReady(page);

    const statusMsg = page.locator("#status-msg");
    const selectedChange = page.locator(
      ".selected-ins, .selected-del, .selected-mod",
    );
    await expect(statusMsg).toHaveText(/^Found \d+ groups$/);

    await page.evaluate(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: { command: "nextChange" } }),
      );
    });
    await expect(statusMsg).toHaveText(/^Change 1 of \d+$/);
    await expect(selectedChange.first()).toBeVisible();

    await page.evaluate(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: { command: "nextChange" } }),
      );
    });
    await expect(statusMsg).toHaveText(/^Change 2 of \d+$/);
    await expect(selectedChange.first()).toBeVisible();

    await page.evaluate(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: { command: "prevChange" } }),
      );
    });
    await expect(statusMsg).toHaveText(/^Change 1 of \d+$/);
    await expect(selectedChange.first()).toBeVisible();

    expect(pageErrors).toEqual([]);
  });

  test("synchronizes vertical scroll between left and right panes in Split mode", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 500 });

    const paras = Array.from(
      { length: 24 },
      (_, i) => `## Heading ${i + 1}\n\nParagraph content for section ${i + 1} with enough words to take vertical space.`,
    );
    const oldMd = paras.join("\n\n");
    const newMd = paras
      .map((p, i) => (i === 12 ? p.replace("Paragraph content", "Updated paragraph content") : p))
      .join("\n\n");

    const html = buildInteractiveTestHtml(provider, oldMd, newMd);
    await page.setContent(html, { waitUntil: "domcontentloaded" });
    await waitForWebviewReady(page);

    await page.evaluate(() => {
      const left = document.getElementById("left-pane");
      if (left) {
        left.scrollTop = 500;
        left.dispatchEvent(new Event("scroll"));
      }
    });

    await expect
      .poll(() =>
        page.evaluate(() => document.getElementById("right-pane")?.scrollTop ?? 0),
      )
      .toBeGreaterThan(200);

    expect(pageErrors).toEqual([]);
  });

  test("synchronizes vertical scroll between left and right panes for Marp slides", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 500 });

    const marpV1 = fs.readFileSync(
      path.join(__dirname, "../../../fixtures/marp_v1.md"),
      "utf8",
    );
    const marpV2 = fs.readFileSync(
      path.join(__dirname, "../../../fixtures/marp_v2.md"),
      "utf8",
    );
    const marpHtml = buildInteractiveTestHtml(provider, marpV1, marpV2);
    await page.setContent(marpHtml, { waitUntil: "domcontentloaded" });
    await waitForWebviewReady(page);

    await page.evaluate(() => {
      const left = document.getElementById("left-pane");
      if (left) {
        left.scrollTop = 300;
        left.dispatchEvent(new Event("scroll"));
      }
    });

    await expect
      .poll(() =>
        page.evaluate(() => document.getElementById("right-pane")?.scrollTop ?? 0),
      )
      .toBeGreaterThan(100);

    expect(pageErrors).toEqual([]);
  });

  test("handles viewport resize and horizontal scrolling for wide tables and code blocks", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 700 });

    const longToken = "very_long_identifier_".repeat(12);
    const oldMd = [
      "```ts",
      `const a = "${longToken}old";`,
      "```",
      "",
      "| Col1 | Col2 | Col3 | Col4 | Col5 | Col6 |",
      "| ---- | ---- | ---- | ---- | ---- | ---- |",
      `| ${longToken} | B | C | D | E | F |`,
    ].join("\n");
    const newMd = [
      "```ts",
      `const a = "${longToken}new";`,
      "```",
      "",
      "| Col1 | Col2 | Col3 | Col4 | Col5 | Col6 |",
      "| ---- | ---- | ---- | ---- | ---- | ---- |",
      `| ${longToken} | B_updated | C | D | E | F |`,
    ].join("\n");

    const html = buildInteractiveTestHtml(provider, oldMd, newMd);
    await page.setContent(html, { waitUntil: "domcontentloaded" });
    await waitForWebviewReady(page);

    await page.setViewportSize({ width: 600, height: 700 });

    const layoutMetrics = await page.evaluate(() => {
      const pre = document.querySelector("#right-content pre");
      const tableScroll = document.querySelector("#right-content .table-scroll");
      return {
        docOverflow:
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
        preScrollable: pre ? pre.scrollWidth > pre.clientWidth : false,
        tableScrollable: tableScroll
          ? tableScroll.scrollWidth > tableScroll.clientWidth
          : false,
      };
    });

    expect(layoutMetrics.docOverflow).toBe(false);
    expect(layoutMetrics.preScrollable).toBe(true);
    expect(layoutMetrics.tableScrollable).toBe(true);
    expect(pageErrors).toEqual([]);
  });

  test("switches image diff modes (Side-by-Side, Swipe, Onion Skin) and updates slider styles", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const svgOld =
      "data:image/svg+xml;base64," +
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="red"/></svg>',
      ).toString("base64");
    const svgNew =
      "data:image/svg+xml;base64," +
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="blue"/></svg>',
      ).toString("base64");

    const html = buildInteractiveTestHtml(
      provider,
      "![Old](old.svg)",
      "![New](new.svg)",
      {
        imageResolver: () => svgNew,
        oldImageResolver: () => svgOld,
      },
    );
    await page.setContent(html, { waitUntil: "domcontentloaded" });
    await waitForWebviewReady(page);

    const rightBlock = page.locator("#right-content .image-diff-block").first();
    await expect(rightBlock).toHaveAttribute("data-mode", "side-by-side");

    await rightBlock.locator(".image-diff-tab", { hasText: "Swipe" }).click();
    await expect(rightBlock).toHaveAttribute("data-mode", "swipe");
    await expect(rightBlock.locator(".image-diff-divider")).toBeVisible();

    const slider = rightBlock.locator(".image-diff-slider");
    await slider.fill("25");
    await slider.dispatchEvent("input");
    await expect(rightBlock.locator(".image-diff-label")).toHaveText("25%");

    const swipeClip = await rightBlock
      .locator(".diff-image-new img")
      .evaluate((img) => (img as HTMLElement).style.clipPath);
    expect(swipeClip).toContain("inset(");

    await rightBlock.locator(".image-diff-tab", { hasText: "Onion Skin" }).click();
    await expect(rightBlock).toHaveAttribute("data-mode", "onion-skin");
    await expect(rightBlock.locator(".image-diff-divider")).toHaveCount(0);

    await slider.fill("80");
    await slider.dispatchEvent("input");
    await expect(rightBlock.locator(".image-diff-label")).toHaveText("80%");

    const opacities = await rightBlock.evaluate((el) => {
      const n = el.querySelector(".diff-image-new img") as HTMLElement | null;
      const o = el.querySelector(".diff-image-old img") as HTMLElement | null;
      return { newOp: n?.style.opacity, oldOp: o?.style.opacity };
    });
    expect(opacities.newOp).toBe("0.8");
    expect(opacities.oldOp).toBe("0.2");
    expect(pageErrors).toEqual([]);
  });

  test("opens Quick Edit overlay on click and posts applyEdit on Save", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const oldMd = "# Heading\n\nOriginal body line.\n";
    const newMd = "# Heading\n\nModified body line.\n";

    const html = buildInteractiveTestHtml(provider, oldMd, newMd);
    await page.setContent(html, { waitUntil: "domcontentloaded" });
    await waitForWebviewReady(page);

    await page
      .locator("#right-content p", { hasText: "Modified body line." })
      .click();

    await expect
      .poll(() => getPostedMessages(page, "requestBlockSource"))
      .toHaveLength(1);
    const req = (await getPostedMessages(page, "requestBlockSource"))[0];

    await page.evaluate((requestId) => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            command: "receiveBlockSource",
            requestId,
            content: "Modified body line.",
            documentVersion: 3,
          },
        }),
      );
    }, req.requestId);

    const textarea = page.locator(".block-editor-overlay .block-editor-textarea");
    await expect(textarea).toBeVisible();
    await expect(textarea).toHaveValue("Modified body line.");

    await textarea.fill("Saved via Quick Edit.");
    await page.locator(".block-editor-overlay .block-editor-save").click();

    await expect
      .poll(() => getPostedMessages(page, "applyEdit"))
      .toHaveLength(1);
    const editMsg = (await getPostedMessages(page, "applyEdit"))[0];
    expect(editMsg.newContent).toBe("Saved via Quick Edit.");
    expect(editMsg.documentVersion).toBe(3);
    expect(editMsg.lineStart).toBe(req.lineStart);
    expect(editMsg.lineEnd).toBe(req.lineEnd);
    expect(pageErrors).toEqual([]);
  });

  test("displays Git Blame tooltip with short commit hash on element hover", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const oldMd = "# Heading\n\nLine one.\n";
    const newMd = "# Heading\n\nLine two.\n";

    const html = buildInteractiveTestHtml(provider, oldMd, newMd, {
      showGitBlame: true,
      lineHoverDelay: 30,
      blameInfo: {
        original: { lines: {} },
        modified: {
          lines: {
            "1": {
              hash: "abcdef1234567890abcdef1234567890abcdef12",
              author: "Alice Example",
              authorTime: 1700000000,
              summary: "Refine heading copy",
            },
          },
        },
      },
    });
    await page.setContent(html, { waitUntil: "domcontentloaded" });
    await waitForWebviewReady(page);

    const heading = page.locator('#right-content h1[data-line="0"]');
    await heading.hover();

    const tooltip = page.locator("#blame-tooltip");
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText("Alice Example");
    await expect(tooltip).toContainText("abcdef1");
    await expect(tooltip).toContainText("Refine heading copy");
    expect(pageErrors).toEqual([]);
  });

  test("jumps to footnote definition when clicking a footnote reference", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 900, height: 350 });

    const spacers = Array.from(
      { length: 18 },
      (_, i) => `Spacer paragraph ${i + 1} pushing footnote definition off-screen.`,
    ).join("\n\n");
    const md = `Intro with footnote[^1].\n\n${spacers}\n\n[^1]: Target footnote body.`;

    const html = buildInteractiveTestHtml(provider, md, md);
    await page.setContent(html, { waitUntil: "domcontentloaded" });
    await waitForWebviewReady(page);

    const initialTop = await page.evaluate(
      () => document.getElementById("right-pane")?.scrollTop ?? 0,
    );
    expect(initialTop).toBe(0);

    await page.locator('#right-content a[href^="#fn"]').first().click();

    await expect
      .poll(() =>
        page.evaluate(() => document.getElementById("right-pane")?.scrollTop ?? 0),
      )
      .toBeGreaterThan(150);
    expect(pageErrors).toEqual([]);
  });

  test("renders real Mermaid SVG with semantic diff styles without runtime errors", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const oldMd = [
      "```mermaid",
      "flowchart TD",
      "    A[Start] --> B[Review Step]",
      "    B --> Legacy[Legacy Node]",
      "    B --> Z[End]",
      "```",
    ].join("\n");
    const newMd = [
      "```mermaid",
      "flowchart TD",
      "    A[Start] --> B[Automated Review]",
      "    B --> NewNode[Security Check]",
      "    NewNode --> Z[End]",
      "```",
    ].join("\n");

    const html = buildInteractiveTestHtml(provider, oldMd, newMd, {
      includeMermaid: true,
      theme: "dark",
    });
    await page.setContent(html, { waitUntil: "domcontentloaded" });
    await waitForWebviewReady(page);

    const rightSvg = page.locator("#right-content ins .mermaid svg").first();
    const leftSvg = page.locator("#left-content del .mermaid svg").first();
    await expect(rightSvg).toBeVisible({ timeout: 15000 });
    await expect(leftSvg).toBeVisible({ timeout: 15000 });

    const leftSvgMarkup = await leftSvg.evaluate((el) => el.outerHTML);
    expect(leftSvgMarkup).toContain("Legacy Node");
    expect(leftSvgMarkup).toContain("#ef4444");

    const rightSvgMarkup = await rightSvg.evaluate((el) => el.outerHTML);
    expect(rightSvgMarkup).toContain("Security Check");
    expect(rightSvgMarkup).toContain("Automated Review");
    expect(rightSvgMarkup).toContain("#22c55e");
    expect(pageErrors).toEqual([]);
  });

  test("renders Visual Conflict Resolver and posts resolveConflict on button click", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const conflictMd = [
      "# Conflict Doc",
      "",
      "<<<<<<< HEAD",
      "Current paragraph",
      "=======",
      "Incoming paragraph",
      ">>>>>>> feature",
    ].join("\n");

    const blocks = parseConflictBlocks(conflictMd);
    const renderedContent = renderConflictBlocks(blocks, provider);
    const rawShell = getConflictResolverShellHtml("test-nonce", "*");
    const vscodeMock = `<script>
      window.__postedMessages = [];
      window.acquireVsCodeApi = () => ({
        postMessage: (msg) => window.__postedMessages.push(msg),
        getState: () => ({}),
        setState: () => {},
      });
    </script>`;
    const shellHtml = rawShell
      .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/i, "")
      .replace("<head>", `<head>${vscodeMock}`);

    await page.setContent(shellHtml, { waitUntil: "domcontentloaded" });

    await expect
      .poll(() => getPostedMessages(page, "ready"))
      .toHaveLength(1);

    await page.evaluate((content) => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { command: "update", content, documentVersion: 5 },
        }),
      );
    }, renderedContent);

    const mineBtn = page.locator('.btn-resolve[data-choice="mine"]').first();
    await expect(mineBtn).toBeVisible();
    await expect(mineBtn).toContainText("Accept Mine");
    await mineBtn.click();

    await expect
      .poll(() => getPostedMessages(page, "resolveConflict"))
      .toHaveLength(1);
    const resolveMsg = (await getPostedMessages(page, "resolveConflict"))[0];
    expect(resolveMsg.choice).toBe("mine");
    expect(resolveMsg.documentVersion).toBe(5);
    expect(typeof resolveMsg.blockId).toBe("string");
    expect(pageErrors).toEqual([]);
  });

  test("hides empty Obsidian tag/embed/wikilink ghost wrappers in Split View and restores them in Inline mode", async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const oldMd = [
      "## 9. Obsidian",
      "",
      "- #テスト",
      "- ![[sample_after.md]]",
      "",
      "Keep partial #keep-v1 and inline #gone end.",
    ].join("\n");
    const newMd = [
      "## 9. Wikilinks",
      "",
      "- [[sample_before.md]]",
      "- [[sample_before.md|サンプルビフォー]]",
      "",
      "Keep partial #keep and inline end.",
    ].join("\n");

    const html = buildInteractiveTestHtml(provider, oldMd, newMd);
    await page.setContent(html, { waitUntil: "domcontentloaded" });
    await waitForWebviewReady(page);

    const rightTag = page.locator("#right-content li .obsidian-tag").first();
    const rightEmbed = page.locator("#right-content li .obsidian-embed").first();
    const leftWikilink = page.locator("#left-content li .wikilink").first();
    const rightWikilink = page.locator("#right-content li .wikilink").first();
    const rightPartialTag = page.locator("#right-content p .obsidian-tag", { hasText: "#keep" });
    const rightDeletedInlineTag = page.locator("#right-content p .obsidian-tag", { hasText: "#gone" });

    // Split View: deleted-only shells on right and inserted-only shells on left are hidden
    await expect(rightTag).toHaveClass(/ghost-hidden/);
    await expect(rightTag).toBeHidden();
    await expect(rightEmbed).toHaveClass(/ghost-hidden/);
    await expect(rightEmbed).toBeHidden();
    await expect(leftWikilink).toHaveClass(/ghost-hidden/);
    await expect(leftWikilink).toBeHidden();
    await expect(rightDeletedInlineTag).toHaveClass(/ghost-hidden/);
    await expect(rightDeletedInlineTag).toBeHidden();

    // Valid surviving & partially-edited items remain visible
    await expect(rightWikilink).toBeVisible();
    await expect(rightPartialTag).not.toHaveClass(/ghost-hidden/);
    await expect(rightPartialTag).toBeVisible();

    // Toggle to Inline mode: resetGhosts() restores everything
    await page.evaluate(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { command: "toggleInline" } }));
    });
    await expect(page.locator("body")).toHaveClass(/inline-mode/);
    await expect(rightTag).not.toHaveClass(/ghost-hidden/);
    await expect(rightTag).toBeVisible();
    await expect(rightEmbed).not.toHaveClass(/ghost-hidden/);
    await expect(rightEmbed).toBeVisible();

    // Toggle back to Split View: cleanupGhosts() hides the empty shells again
    await page.evaluate(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { command: "toggleInline" } }));
    });
    await expect(page.locator("body")).not.toHaveClass(/inline-mode/);
    await expect(rightTag).toHaveClass(/ghost-hidden/);
    await expect(rightTag).toBeHidden();
    await expect(rightEmbed).toHaveClass(/ghost-hidden/);
    await expect(rightEmbed).toBeHidden();
    expect(pageErrors).toEqual([]);
  });
});
