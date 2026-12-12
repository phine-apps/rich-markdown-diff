/*
 * MIT License
 *
 * Copyright (c) 2026 Rich Markdown Diff Authors
 */

import { expect, type Page, test } from "@playwright/test";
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
});
