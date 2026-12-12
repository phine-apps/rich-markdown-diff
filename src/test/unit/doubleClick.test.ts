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
import { MarkdownDiffProvider } from "../../markdownDiff";
import { createMarkdownRenderer } from "../../markdown/renderer";
import { getWebviewContent } from "../../markdown/webviewTemplate";

describe("Double Click Navigation", () => {
  let provider: MarkdownDiffProvider;

  before(async () => {
    provider = new MarkdownDiffProvider();
    await provider.waitForReady();
  });

  it("should inject data-line attributes into paragraphs", () => {
    const md = "Line 1\n\nLine 3";
    // data-line attributes are injected by markdown-it at render time,
    // but stripped before htmldiff to prevent block element fragmentation
    // (e.g. identical headings at different source lines being split into
    // <del>/<ins> pairs). The diff output should NOT contain data-line.

    const { html: diff } = provider.computeDiff(md, md);
    assert.ok(
      diff.includes("data-line="),
      "Diff output should contain data-line attributes (preserved for Quick Edit)",
    );
  });

  it("should inject data-line attributes into headers", () => {
    const md = "# Header 1";
    const { html: diff } = provider.computeDiff(md, md);
    assert.ok(
      diff.includes("data-line="),
      "Header diff should contain data-line attributes",
    );
  });

  it("should inject data-line attributes into lists", () => {
    const md = "- Item 1\n- Item 2";
    const { html: diff } = provider.computeDiff(md, md);
    assert.ok(
      diff.includes("data-line="),
      "List diff should contain data-line attributes",
    );
  });

  it("should inject data-line attributes into definition lists", () => {
    const md = "Term 1\n: Definition 1";
    const { html: diff } = provider.computeDiff(md, md);
    assert.ok(
      diff.includes("data-line="),
      "Definition List diff should contain data-line attributes",
    );
  });

  it("never produces inverted data-line > data-line-end on dd_open even for [i, i] maps (#8)", () => {
    const md = createMarkdownRenderer();
    const ddRule = md.renderer.rules.dd_open;
    assert.ok(ddRule, "dd_open renderer rule should be registered");

    const tokens = [
      { type: "dl_open", tag: "dl", nesting: 1, map: [0, 1], attrSet: () => {}, attrGet: () => null },
      { type: "dt_open", tag: "dt", nesting: 1, map: [0, 0], attrSet: () => {}, attrGet: () => null },
      {
        type: "dd_open",
        tag: "dd",
        nesting: 1,
        map: [0, 0],
        attrs: [] as [string, string][],
        attrSet(name: string, val: string) {
          this.attrs.push([name, val]);
        },
        attrGet(name: string) {
          const found = this.attrs.find(([k]) => k === name);
          return found ? found[1] : null;
        },
      },
    ];
    const html = ddRule!(tokens as any, 2, md.options, {}, md.renderer);
    const startMatch = html.match(/data-line="(\d+)"/);
    const endMatch = html.match(/data-line-end="(\d+)"/);
    assert.ok(startMatch && endMatch, `Expected data-line and data-line-end on dd: ${html}`);
    const start = Number.parseInt(startMatch![1], 10);
    const end = Number.parseInt(endMatch![1], 10);
    assert.ok(
      end >= start,
      `dd_open data-line-end (${end}) must not be less than data-line (${start})`,
    );
  });

  it("routes Inline-mode double-click on <del> blocks to original side in webviewTemplate", () => {
    const html = getWebviewContent("<del><p data-line=\"3\">old</p></del>", "", "", "", "");
    assert.ok(
      html.includes("pane === leftPane || (isInline && Boolean(lineEl.closest('del')))"),
      "Double-click handler should map <del> blocks in Inline mode to original side",
    );
  });

  it("displays 1-indexed line numbers in Quick Edit hover badge via data-line-display", () => {
    const html = getWebviewContent('<p data-line="0">first line</p>', "", "", "", "");
    assert.ok(
      html.includes('content: "✎ Line " attr(data-line-display);'),
      "Hover badge CSS should read 1-indexed data-line-display attribute",
    );
    assert.strictEqual(
      html.includes('content: "✎ Line " attr(data-line);'),
      false,
      "Hover badge CSS must not display raw 0-indexed data-line attribute",
    );
    assert.ok(
      html.includes("el.setAttribute('data-line-display', String(parsedLine + 1));"),
      "showBlame should populate data-line-display with 1-indexed line number",
    );
  });
});
