/*
 * MIT License
 *
 * Copyright (c) 2026 Rich Markdown Diff Authors
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import * as assert from "assert";
import MarkdownIt = require("markdown-it");
import wikilinksPlugin = require("../../wikilinksPlugin");
import { MarkdownDiffProvider } from "../../markdownDiff";

describe("MarkdownDiffProvider - Obsidian Plugin", () => {
  let provider: MarkdownDiffProvider;

  before(async () => {
    provider = new MarkdownDiffProvider();
    await provider.waitForReady();
  });

  it("should render tags correctly", () => {
    const oldMd = "";
    const newMd = "#project/task-123";
    const { html: diff } = provider.computeDiff(oldMd, newMd);
    if (process.env.DEBUG_TEST) { console.log("DEBUG TAG DIFF HTML:", diff); }

    assert.ok(diff.includes('class="obsidian-tag"'), "Should contain obsidian-tag class");
    assert.ok(diff.includes('data-tag="project/task-123"'), "Should contain tag data attribute");
    assert.ok(diff.includes("#project/task-123"), "Should contain the tag text");
  });

  it("should render multi-byte tags correctly (Japanese & Chinese)", () => {
    const oldMd = "";
    const newMd = "#日本語タグ/サブタグ-1 #中文标签";
    const { html: diff } = provider.computeDiff(oldMd, newMd);

    assert.ok(diff.includes('data-tag="日本語タグ/サブタグ-1"'), "Should support Japanese tag");
    assert.ok(diff.includes('data-tag="中文标签"'), "Should support Chinese tag");
    assert.ok(diff.includes("#日本語タグ/サブタグ-1"), "Should contain Japanese tag text");
    assert.ok(diff.includes("#中文标签"), "Should contain Chinese tag text");
  });

  it("should render emoji tags correctly (L-1)", () => {
    const oldMd = "";
    const newMd = "#🚀 #🚀launch #project/🔥/task";
    const { html: diff } = provider.computeDiff(oldMd, newMd);

    assert.ok(diff.includes('data-tag="🚀"'), "Should support standalone emoji tag");
    assert.ok(diff.includes('data-tag="🚀launch"'), "Should support emoji-prefixed tag");
    assert.ok(diff.includes('data-tag="project/🔥/task"'), "Should support tag with embedded emoji");
  });

  it("should render transclusions correctly (non-image)", () => {
    const oldMd = "";
    const newMd = "![[My Note]]";
    const { html: diff } = provider.computeDiff(oldMd, newMd);

    assert.ok(diff.includes('class="obsidian-embed"'), "Should contain obsidian-embed class");
    assert.ok(diff.includes('data-page="My Note"'), "Should contain page data attribute");
    assert.ok(diff.includes("My Note"), "Should contain the page name");
  });

  it("should render transclusions correctly (image)", () => {
    const oldMd = "";
    const newMd = "![[photo.png]]";
    const { html: diff } = provider.computeDiff(oldMd, newMd);

    assert.ok(diff.includes('class="obsidian-embedded-image"'), "Should contain obsidian-embedded-image class");
    assert.ok(diff.includes('src="photo.png"'), "Should contain image src");
  });

  it("should render highlights correctly", () => {
    const oldMd = "";
    const newMd = "==highlighted text==";
    const { html: diff } = provider.computeDiff(oldMd, newMd);

    assert.ok(diff.includes("<mark>"), "Should contain <mark> tag");
    assert.ok(diff.includes("highlighted text"), "Should contain the text");
  });

  it("should verify Breadcrumb and Obsidian CSS in Webview", () => {
    const html = provider.getWebviewContent(
      "<div></div>",
      "katex.css",
      "mermaid.js",
      "light.css",
      "dark.css",
    );
    assert.ok(html.includes(".breadcrumbs-bar"), "Should include .breadcrumbs-bar CSS styles");
    assert.ok(html.includes(".obsidian-tag"), "Should include .obsidian-tag CSS styles");
    assert.ok(html.includes("updateBreadcrumbs"), "Should include updateBreadcrumbs JS function");
    assert.ok(html.includes("handleTagClick"), "Should include handleTagClick JS function");
  });

  it("should not swallow Mermaid block when preceded by an Obsidian transclusion deletion", () => {
    const oldMd = `
## 9. Obsidian
- ![[Page]]

## 10. Mermaid
\`\`\`mermaid
graph TD
    A --> B
\`\`\`
`;
    const newMd = `
## 9. Obsidian
- [[sample.md|Alias]]

## 10. Mermaid
\`\`\`mermaid
graph TD
    A --> C
\`\`\`
`;
    const { html: diff } = provider.computeDiff(oldMd, newMd);
    assert.ok(!diff.includes("style Page fill"), "Should not leak Page as a Mermaid node style");
    assert.ok(!diff.includes("style Alias fill"), "Should not leak Alias as a Mermaid node style");
    assert.ok(diff.includes('class="obsidian-embed"'), "Should keep obsidian-embed inside its list item");
    assert.ok(diff.includes('class="mermaid"'), "Should render mermaid diagram separately");
  });

  it("should keep ZWJ compound emoji tags intact without splitting", () => {
    const md = "Tag #👨‍💻 here";
    const { html } = provider.computeDiff(md, md);
    assert.ok(
      html.includes('data-tag="👨‍💻"'),
      `Expected compound ZWJ emoji tag to stay intact, got: ${html}`,
    );
  });

  it("should render inline obsidian-embed with span instead of div inside paragraphs (M-10)", () => {
    const md = "Before ![[Embedded Note]] after";
    const { html } = provider.computeDiff(md, md);
    assert.ok(
      html.includes('<span class="obsidian-embed"'),
      `Expected span.obsidian-embed, got: ${html}`,
    );
    assert.strictEqual(
      html.includes('<div class="obsidian-embed"'),
      false,
      "Must not emit div inside inline paragraph",
    );
  });

  it("should preserve alias as alt attribute on embedded images ![[pic.png|Alt]] (#31)", () => {
    const md = "![[pic.png|Architecture Diagram]]";
    const { html } = provider.computeDiff(md, md);
    assert.ok(
      html.includes('src="pic.png"') && html.includes('alt="Architecture Diagram"'),
      `Expected alt="Architecture Diagram", got: ${html}`,
    );
  });

  it("should insert uriSuffix before #fragment and omit suffix for same-file heading wikilinks", () => {
    const md = new MarkdownIt().use(wikilinksPlugin, { uriSuffix: ".md" });
    const pageWithAnchor = md.render("[[Note#Section]]");
    assert.ok(
      pageWithAnchor.includes('href="Note.md#Section"'),
      `Expected href="Note.md#Section", got: ${pageWithAnchor}`,
    );
    const sameFileAnchor = md.render("[[#Section]]");
    assert.ok(
      sameFileAnchor.includes('href="#Section"'),
      `Expected href="#Section", got: ${sameFileAnchor}`,
    );
  });

  it("should display alias text while preserving data-page for Obsidian note embeds ![[Note|Alias]]", () => {
    const { html } = provider.computeDiff(
      "![[My Note|Custom Label]]",
      "![[My Note|Custom Label]]",
    );
    assert.ok(
      html.includes('data-page="My Note"'),
      `Expected data-page="My Note", got: ${html}`,
    );
    assert.ok(
      html.includes('<span class="obsidian-embed-link">Custom Label</span>'),
      `Expected alias label inside .obsidian-embed-link, got: ${html}`,
    );

    const { html: escapedHtml } = provider.computeDiff(
      "![[My Note|<tag>]]",
      "![[My Note|<tag>]]",
    );
    assert.ok(
      escapedHtml.includes('<span class="obsidian-embed-link">&lt;tag&gt;</span>'),
      `Expected escaped alias text, got: ${escapedHtml}`,
    );

    const { html: emptyAliasHtml } = provider.computeDiff(
      "![[My Note|]]",
      "![[My Note|]]",
    );
    assert.ok(
      emptyAliasHtml.includes('<span class="obsidian-embed-link">My Note</span>'),
      `Expected fallback to pageName when alias is empty, got: ${emptyAliasHtml}`,
    );
  });
});
