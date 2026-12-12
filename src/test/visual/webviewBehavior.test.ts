/*
 * MIT License
 *
 * Copyright (c) 2026 Rich Markdown Diff Authors
 */

import { expect, test } from "@playwright/test";
import { MarkdownDiffProvider } from "../../markdownDiff";

function buildInteractiveTestHtml(
  provider: MarkdownDiffProvider,
  oldMd: string,
  newMd: string,
  options: {
    defaultViewMode?: "side-by-side" | "inline";
    defaultFoldUnchanged?: boolean;
  } = {},
): string {
  const { html: diffHtml, marpCss, marpJs } = provider.computeDiff(oldMd, newMd);
  const rawHtml = provider.getWebviewContent(
    diffHtml,
    "",
    "",
    "",
    "",
    "Original",
    "Modified",
    "",
    {},
    marpCss,
    marpJs,
    undefined,
    true,
    false,
    500,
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
  return rawHtml
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/i, "")
    .replace("<head>", `<head>${vscodeMock}`);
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
    await page.waitForTimeout(300);

    await page.locator("#left-content p", { hasText: "paragraph line." }).dblclick();
    await page.locator("#right-content p", { hasText: "paragraph line." }).dblclick();
    const splitMessages = await page.evaluate(
      () => (window as unknown as { __postedMessages: Array<Record<string, unknown>> }).__postedMessages,
    );
    const splitOpenMessages = splitMessages.filter((m) => m.command === "openSource");
    expect(splitOpenMessages).toHaveLength(2);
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

    const oldMd = "# Title\n\nOld paragraph line.\n\nShared paragraph.\n";
    const newMd = "# Title\n\nNew paragraph line.\n\nShared paragraph.\n";

    const inlineHtml = buildInteractiveTestHtml(provider, oldMd, newMd, {
      defaultViewMode: "inline",
    });
    await page.setContent(inlineHtml, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(300);

    await expect(page.locator("body")).toHaveClass(/inline-mode/);
    await page.locator("#right-content p", { hasText: "paragraph line." }).dblclick();
    const inlineMessages = await page.evaluate(
      () => (window as unknown as { __postedMessages: Array<Record<string, unknown>> }).__postedMessages,
    );
    const inlineClickMsg = inlineMessages.find((m) => m.command === "openSource");
    expect(inlineClickMsg).toBeDefined();
    expect(inlineClickMsg?.side).toBe("modified");
    expect(typeof inlineClickMsg?.line).toBe("number");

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
    await page.waitForTimeout(300);

    const placeholders = page.locator(".fold-placeholder");
    const initialCount = await placeholders.count();
    expect(initialCount).toBeGreaterThan(0);

    // Clicking a placeholder in the left pane should expand its paired placeholder too
    await page.locator("#left-content .fold-placeholder").first().click();
    await page.waitForTimeout(100);

    const afterCount = await placeholders.count();
    expect(afterCount).toBeLessThan(initialCount);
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
    await page.waitForTimeout(300);

    await page.evaluate(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { command: "nextChange" } }));
    });
    await page.waitForTimeout(150);

    const selectedCount = await page.locator(".selected-ins, .selected-del, .selected-mod").count();
    expect(selectedCount).toBeGreaterThan(0);

    await page.evaluate(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { command: "prevChange" } }));
    });
    await page.waitForTimeout(150);

    expect(pageErrors).toEqual([]);
  });
});
