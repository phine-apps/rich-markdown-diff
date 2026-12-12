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
import { sanitizeCssColor } from "../../markdown/webviewTemplate";
import { scopeMarpCss } from "../../markdown/marpRenderer";

describe("Security Tests", () => {
  it("XSS in Markdown Content", () => {
    const provider = new MarkdownDiffProvider();
    const maliciousMarkdown = `
# Hello
<img src=x onerror=alert(1)>
[Click me](javascript:alert(1))
    `;
    const safeMarkdown = "# Hello";

    const { html: diffHtml } = provider.computeDiff(
      safeMarkdown,
      maliciousMarkdown,
    );

    // Verify sanitization
    assert.strictEqual(
      diffHtml.includes("onerror"),
      false,
      "onerror attribute should be removed",
    );
    assert.strictEqual(
      diffHtml.includes('href="javascript:alert'),
      false,
      "javascript: scheme should be removed from href attributes",
    );
  });

  it("strips dangerous inline styles but keeps safe KaTeX-related ones", () => {
    const provider = new MarkdownDiffProvider();
    const oldMarkdown = '<p style="position:fixed;inset:0">Hello</p>';
    const newMarkdown = "<p>Hello</p>";

    const { html: diffHtml } = provider.computeDiff(oldMarkdown, newMarkdown);

    assert.strictEqual(
      diffHtml.includes("position:fixed"),
      false,
      "dangerous position:fixed should be removed",
    );
    assert.strictEqual(
      diffHtml.includes("inset"),
      false,
      "non-whitelisted CSS property 'inset' should be removed",
    );
  });

  it("rejects url() inside CSS variables to prevent CSS exfiltration bypass (ADV-04)", () => {
    const provider = new MarkdownDiffProvider();
    const maliciousHtml = '<div style="--background: url(https://example.invalid/exfil-token-leak); --theme: url(https://example.invalid/exfil-theme); background-image: var(--background);">leak</div>';
    const { html: diffHtml } = provider.computeDiff("", maliciousHtml);

    assert.strictEqual(
      diffHtml.includes("exfil-token-leak"),
      false,
      "url() in --background must be stripped by sanitizeHtml",
    );
    assert.strictEqual(
      diffHtml.includes("exfil-theme"),
      false,
      "url() in --theme must be stripped by sanitizeHtml",
    );
    assert.strictEqual(
      diffHtml.includes("--background:"),
      false,
      "--background property containing url() must be stripped",
    );
  });

  it("XSS in Filenames (Labels)", () => {
    const provider = new MarkdownDiffProvider();
    const maliciousLabel = '"><script>alert(1)</script>';
    const safeContent = "# Test";

    const { html: diffHtml } = provider.computeDiff(safeContent, safeContent);
    const webviewContent = provider.getWebviewContent(
      diffHtml,
      "katex.css",
      "mermaid.js",
      "hljs-light.css",
      "hljs-dark.css",
      maliciousLabel,
      "Modified",
    );

    // Verify label escaping
    assert.strictEqual(
      webviewContent.includes("<script>alert(1)</script>"),
      false,
      "Webview content should not contain unescaped script tag from label",
    );
    assert.strictEqual(
      webviewContent.includes("&lt;script&gt;alert(1)&lt;/script&gt;"),
      true,
      "Webview content should contain escaped label",
    );
  });

  it("uses nonce-based styles and strict Mermaid rendering in the webview", () => {
    const provider = new MarkdownDiffProvider();
    const { html: diffHtml } = provider.computeDiff(
      "```mermaid\ngraph TD;\nA-->B;\n```",
      "```mermaid\ngraph TD;\nA-->B;\n```",
    );
    const webviewContent = provider.getWebviewContent(
      diffHtml,
      "katex.css",
      "mermaid.js",
      "hljs-light.css",
      "hljs-dark.css",
    );

    assert.strictEqual(
      /<style nonce="[^"]+">/.test(webviewContent),
      true,
      "inline styles should be protected with a nonce",
    );
    // style-src-elem uses nonce for <style> elements;
    // style-src-attr uses 'unsafe-inline' for KaTeX inline style attributes
    assert.match(
      webviewContent,
      /style-src-elem[^;]*'unsafe-inline'/,
      "CSP style-src-elem should allow 'unsafe-inline' for Mermaid's dynamic styles",
    );
    assert.match(
      webviewContent,
      /style-src-attr\s+'unsafe-inline'/,
      "CSP style-src-attr should allow inline style attributes for KaTeX",
    );
    assert.strictEqual(
      webviewContent.includes("el.innerHTML = original"),
      false,
      "Mermaid source should not be restored via innerHTML",
    );
    assert.strictEqual(
      webviewContent.includes(
        "const renderMermaidDiagrams = async (container = document) =>",
      ),
      true,
      "Mermaid diagrams should be rendered through the explicit render helper",
    );
    assert.strictEqual(
      webviewContent.includes(
        "mermaid.render('rich-markdown-diff-mermaid-' + Date.now() + '-' + index, original)",
      ),
      true,
      "Mermaid source should be passed to Mermaid's renderer instead of injected directly into the DOM",
    );
    assert.match(
      webviewContent,
      /const mermaidStyleNonce = '[0-9a-f]+';/,
      "The webview should pass its CSP nonce into the Mermaid SVG insertion helper",
    );
    assert.strictEqual(
      webviewContent.includes(
        "styleEl.setAttribute('nonce', mermaidStyleNonce);",
      ),
      true,
      "Mermaid SVG <style> elements should be nonced before insertion so themed rendering survives CSP",
    );
    assert.strictEqual(
      webviewContent.includes("el.innerHTML = result.svg"),
      false,
      "Mermaid SVG markup should not be inserted directly without first applying the CSP nonce to generated styles",
    );
    assert.strictEqual(
      webviewContent.includes("securityLevel: 'strict'"),
      true,
      "Mermaid should be initialized in strict security mode",
    );
  });

  it("XSS in Frontmatter Values", () => {
    const provider = new MarkdownDiffProvider();
    const oldMarkdown = "---\ntitle: <script>alert('old')</script>\n---\nContent";
    const newMarkdown = "---\ntitle: <script>alert('new')</script>\n---\nContent";

    const { html: diffHtml } = provider.computeDiff(oldMarkdown, newMarkdown);

    assert.strictEqual(
      diffHtml.includes("<script>alert('old')</script>"),
      false,
      "Frontmatter old value should be escaped and not contain raw script tag",
    );
    assert.strictEqual(
      diffHtml.includes("<script>alert('new')</script>"),
      false,
      "Frontmatter new value should be escaped and not contain raw script tag",
    );
    assert.ok(
      diffHtml.includes("&lt;script&gt;alert(&#039;old&#039;)&lt;/script&gt;") ||
      diffHtml.includes("&lt;script&gt;alert(&#039;new&#039;)&lt;/script&gt;"),
      "Frontmatter values should be properly escaped",
    );
  });

  it("prevents XSS via user-supplied <script> in Marp documents", async () => {
    const provider = new MarkdownDiffProvider();
    await provider.waitForReady();
    const maliciousMarp = `---
marp: true
---
# Slide 1
<script>alert("XSS_ATTACK")</script>
`;
    const diff = provider.computeDiff(maliciousMarp, maliciousMarp);

    // Verify that marpJs does NOT contain the malicious script
    assert.strictEqual(
      diff.marpJs ? diff.marpJs.includes("XSS_ATTACK") : false,
      false,
      "marpJs must not extract or execute user-supplied script tags",
    );

    const webview = provider.getWebviewContent(
      diff.html,
      "",
      "",
      "",
      "",
      "Orig",
      "Mod",
      "",
      {},
      diff.marpCss,
      diff.marpJs,
    );

    assert.strictEqual(
      webview.includes('<script>alert("XSS_ATTACK")</script>'),
      false,
      "Webview content must not contain raw executable user script tags",
    );
    assert.ok(
      webview.includes("&lt;script&gt;alert(&quot;XSS_ATTACK&quot;)&lt;/script&gt;") ||
      webview.includes('&lt;script&gt;alert("XSS_ATTACK")&lt;/script&gt;'),
      "User script in markdown must be safely escaped as inert text",
    );
  });

  it("prevents frontmatter offset collision with body content", async () => {
    const provider = new MarkdownDiffProvider();
    const docWithCollision = `---
title: Test
desc: TargetBodyWord
---
TargetBodyWord
SecondLine`;

    const { html } = provider.computeDiff(docWithCollision, docWithCollision);
    // The markdown body starts at line index 4 (0: ---, 1: title, 2: desc, 3: ---, 4: TargetBodyWord)
    // data-line should be 4, NOT 2 (where desc: TargetBodyWord appeared)
    assert.ok(
      html.includes('data-line="4"'),
      `Expected data-line="4" for body content, but got HTML: ${html}`,
    );
    assert.strictEqual(
      html.includes('data-line="2"'),
      false,
      "data-line must not collide with line index 2 inside frontmatter",
    );
  });

  it("blocks Marp script allowlist spoofing via internal-looking comments", async () => {
    const provider = new MarkdownDiffProvider();
    await provider.waitForReady();

    const spoofedMarp = `---
marp: true
---
# Slide 1
<script>/* data-marp-auto-scaling */ alert("SPOOFED_XSS")</script>
`;
    const diff = provider.computeDiff(spoofedMarp, spoofedMarp);

    assert.strictEqual(
      diff.marpJs ? diff.marpJs.includes("SPOOFED_XSS") : false,
      false,
      "marpJs must not extract user scripts that spoof internal Marp identifiers",
    );

    const webview = provider.getWebviewContent(
      diff.html,
      "",
      "",
      "",
      "",
      "Orig",
      "Mod",
      "",
      {},
      diff.marpCss,
      diff.marpJs,
    );
    const scriptBlocks = [
      ...webview.matchAll(/<\s*script\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/\s*script\b[^>]*>/gi),
    ].map((m) => m[1]);
    assert.strictEqual(
      scriptBlocks.some((block) => block.includes("SPOOFED_XSS")),
      false,
      "No <script> block in webview may contain spoofed Marp script payloads",
    );
    assert.ok(
      diff.marpJs && diff.marpJs.length > 0,
      "Legitimate Marp Core internal browser script should still be preserved",
    );
  });

  it("neutralizes </style> breakout sequences in Marp CSS", async () => {
    const provider = new MarkdownDiffProvider();
    await provider.waitForReady();

    const breakoutMarp = `---
marp: true
---
<style>
section { color: red; }
/* </style><script>alert("CSS_BREAKOUT")</script> */
</style>

# Slide 1
`;
    const diff = provider.computeDiff(breakoutMarp, breakoutMarp);
    assert.strictEqual(
      diff.marpCss ? /<\s*\/\s*style/i.test(diff.marpCss) : false,
      false,
      "marpCss must neutralize closing </style> tags",
    );

    const webview = provider.getWebviewContent(
      diff.html,
      "",
      "",
      "",
      "",
      "Orig",
      "Mod",
      "",
      {},
      diff.marpCss,
      diff.marpJs,
    );
    assert.strictEqual(
      webview.includes('</style><script>alert("CSS_BREAKOUT")</script>'),
      false,
      "Webview must not allow </style> breakout into raw <script>",
    );
  });

  it("strips dangerous javascript: scheme from <img src> attributes", () => {
    const provider = new MarkdownDiffProvider();
    const malicious = '<img src="javascript:alert(1)" alt="bad">';
    const { html } = provider.computeDiff("", malicious);

    assert.strictEqual(
      /javascript:/i.test(html),
      false,
      "javascript: scheme must be stripped from img src attributes",
    );
  });

  it("blocks obfuscated CSS url() exfiltration via backslash escapes, comments, and image-set()", () => {
    const provider = new MarkdownDiffProvider();
    const malicious =
      '<div style="background-image: u\\72 l(https://example.invalid/leak1); --theme: url/**/(https://example.invalid/leak2); background: image-set(https://example.invalid/leak3);">x</div>';
    const { html } = provider.computeDiff("", malicious);

    assert.strictEqual(html.includes("leak1"), false, "CSS backslash-escaped url() must be stripped");
    assert.strictEqual(html.includes("leak2"), false, "CSS comment-obfuscated url() must be stripped");
    assert.strictEqual(html.includes("leak3"), false, "CSS image-set() must be stripped");
  });

  it("disables gray-matter JavaScript frontmatter engine to prevent RCE (C-1)", () => {
    const provider = new MarkdownDiffProvider();
    (globalThis as any).__rmd_rce_test = false;
    const jsFrontmatter = `---js
{ title: (() => { globalThis.__rmd_rce_test = true; return "pwned"; })() }
---
# Safe Body`;
    const javascriptFrontmatter = `---javascript
{ title: (() => { globalThis.__rmd_rce_test = true; return "pwned"; })() }
---
# Safe Body`;

    provider.computeDiff("# Normal", jsFrontmatter);
    provider.computeDiff("# Normal", javascriptFrontmatter);

    assert.strictEqual(
      (globalThis as any).__rmd_rce_test,
      false,
      "JavaScript/JS frontmatter must never be evaluated",
    );
    delete (globalThis as any).__rmd_rce_test;
  });

  it("validates lineHoverDelay before interpolating into webview script (C-2)", () => {
    const provider = new MarkdownDiffProvider();
    const { html: diffHtml } = provider.computeDiff("# A", "# B");
    const maliciousDelay = "500; window.__injected = true; //" as unknown as number;

    const webview = provider.getWebviewContent(
      diffHtml,
      "",
      "",
      "",
      "",
      "Old",
      "New",
      "",
      {},
      undefined,
      undefined,
      undefined,
      true,
      true,
      maliciousDelay,
    );

    assert.strictEqual(
      webview.includes("__injected"),
      false,
      "Malicious string in lineHoverDelay must not be interpolated into script",
    );
    assert.ok(
      webview.includes("const lineHoverDelay = 500;"),
      "Invalid lineHoverDelay should safely fall back to 500",
    );
  });

  it("computes accurate data-line offsets for ---json, ---yaml, trailing closing spaces, and unloaded Marp fallback (#27)", () => {
    const provider = new MarkdownDiffProvider();

    // ---json frontmatter where body word also appears inside JSON frontmatter
    const jsonMd = "---json\n{\"text\": \"hello\"}\n---\nhello\n";
    const jsonDiff = provider.computeDiff(jsonMd, jsonMd);
    assert.ok(
      jsonDiff.html.includes('data-line="3"'),
      `Expected data-line="3" for ---json body, got: ${jsonDiff.html}`,
    );

    // ---yaml frontmatter with collision word
    const yamlMd = "---yaml\ntitle: hello\n---\nhello\n";
    const yamlDiff = provider.computeDiff(yamlMd, yamlMd);
    assert.ok(
      yamlDiff.html.includes('data-line="3"'),
      `Expected data-line="3" for ---yaml body, got: ${yamlDiff.html}`,
    );

    // Closing delimiter with trailing horizontal spaces and collision in frontmatter
    const wsCloseMd = "---\nnote: |\n  x\n   \n  hello\n---   \n  hello\n";
    const wsCloseDiff = provider.computeDiff(wsCloseMd, wsCloseMd);
    assert.ok(
      wsCloseDiff.html.includes('data-line="6"'),
      `Expected data-line="6" for body after '---   ', got: ${wsCloseDiff.html}`,
    );

    // Unloaded Marp fallback (provider.marp is null/undefined): must still apply frontmatter offset & newLineOffset
    (provider as any).marp = null;
    const marpMd = "---\nmarp: true\ntitle: deck\n---\n# Slide 1\n";
    const marpFallbackDiff = provider.computeDiff(marpMd, marpMd, undefined, undefined, {
      newLineOffset: 10,
    });
    assert.ok(
      marpFallbackDiff.html.includes('data-line="14"'),
      `Expected data-line="14" (4 frontmatter lines + 10 offset) on unloaded Marp fallback, got: ${marpFallbackDiff.html}`,
    );
  });

  it("sanitizes insertedColor / deletedColor against CSS injection and fixes webview CSS/UI bugs (#28)", () => {
    // Valid color formats pass
    assert.strictEqual(sanitizeCssColor("#22c55e"), "#22c55e");
    assert.strictEqual(sanitizeCssColor("rgba(34, 197, 94, 0.25)"), "rgba(34, 197, 94, 0.25)");
    assert.strictEqual(sanitizeCssColor("hsla(120, 60%, 50%, 0.3)"), "hsla(120, 60%, 50%, 0.3)");
    assert.strictEqual(sanitizeCssColor("lightgreen"), "lightgreen");
    assert.strictEqual(sanitizeCssColor("var(--vscode-diffEditor-insertedTextBackground)"), "var(--vscode-diffEditor-insertedTextBackground)");

    // Malicious CSS injection attempts are rejected
    assert.strictEqual(sanitizeCssColor("red; } body { display: none; } /*"), "");
    assert.strictEqual(sanitizeCssColor("url(https://evil.example/leak)"), "");
    assert.strictEqual(sanitizeCssColor("red\n} * { background: url(https://evil.example); }"), "");
    assert.strictEqual(sanitizeCssColor("expression(alert(1))"), "");

    const provider = new MarkdownDiffProvider();
    const webview = provider.getWebviewContent(
      "<p>diff</p>",
      "",
      "",
      "light.css",
      "dark.css",
      "Old",
      "New",
      "",
      {},
      undefined,
      undefined,
      undefined,
      true,
      true,
      500,
      "red; } body { display: none; }",
      "rgba(239, 68, 68, 0.2)",
    );

    assert.strictEqual(
      webview.includes("--custom-ins-bg"),
      false,
      "Injected insertedColor must be dropped",
    );
    assert.ok(
      webview.includes("--custom-del-bg: rgba(239, 68, 68, 0.2);"),
      "Valid deletedColor should be kept",
    );
    assert.strictEqual(
      webview.includes(":parent("),
      false,
      "Non-standard :parent() CSS pseudo-class must not appear in webview template",
    );
    assert.ok(
      webview.includes(":is(ins, del):has(> hr)"),
      "Added/deleted <hr> should receive width: 100% rule",
    );
    assert.ok(
      webview.includes("applySelectedGroupClasses(changeElements[currentChangeIndex])"),
      "collectChanges re-scan must restore selected-ins/del/mod classes",
    );
    assert.ok(
      webview.includes("if (el.classList?.contains('image-diff-block')) return 'mod';"),
      "image-diff-block should report 'mod' kind for Overview Ruler rendering",
    );
    assert.ok(
      webview.includes("if (visibleToHide.length === 0)"),
      "applyFolding must not emit '0 unchanged blocks' placeholder",
    );
    assert.ok(
      webview.includes("data-fold-temp-value"),
      "applyFolding must preserve <ol> numbering while folded",
    );
    assert.ok(
      webview.includes("data-fold-key"),
      "applyFolding must expand paired placeholders symmetrically across panes",
    );
    assert.ok(
      webview.indexOf("initMdxTabs();\n        initializeMermaid();") !== -1,
      "initMdxTabs must run before Mermaid rendering so default active tab is visible",
    );
    assert.ok(
      webview.includes("body:is(.vscode-dark, .vscode-high-contrast) .markdown-alert-note"),
      "Alert dark colors must respect VS Code theme classes",
    );
    assert.ok(
      webview.includes("const isDarkTheme = () =>"),
      "Webview theme detection must respect VS Code body theme classes",
    );
    assert.ok(
      webview.includes("box-sizing: border-box;"),
      "image-diff-block and block-editor-textarea should use border-box",
    );
    assert.strictEqual(
      webview.includes("min-width: 300px;"),
      false,
      "block-editor-textarea must not force 300px min-width overflow",
    );
  });

  it("neutralizes position: fixed and sticky UI overlay declarations in Marp CSS including obfuscated forms", async () => {
    const provider = new MarkdownDiffProvider();
    await provider.waitForReady();

    const overlayMarp = `---
marp: true
style: |
  section {
    position: fixed;
    inset: 0;
    z-index: 999999;
  }
---
<style>
h1 { pos\\69tion/*x*/: f\\69xed !important; }
p { position: sticky; top: 0; }
.quoted::after { content: "position: fixed"; position: relative; }
</style>

# Slide
`;
    const diff = provider.computeDiff(overlayMarp, overlayMarp);
    const css = diff.marpCss || "";
    const cssWithoutStrings = css.replace(/"[^"]*"|'[^']*'/g, "");
    assert.strictEqual(
      /position\s*:\s*(?:fixed|sticky)/i.test(cssWithoutStrings),
      false,
      `Marp CSS must neutralize fixed/sticky positioning: ${css}`,
    );
    assert.strictEqual(
      /f\\?69xed/i.test(css),
      false,
      `Obfuscated position: fixed must be neutralized: ${css}`,
    );
    assert.ok(
      css.includes("position: relative !important"),
      `Obfuscated fixed !important should be rewritten to relative !important: ${css}`,
    );
    assert.ok(
      css.includes('content:"position: fixed"') ||
        css.includes('content: "position: fixed"'),
      `Quoted strings like content: "position: fixed" must be preserved: ${css}`,
    );
  });

  it("prevents scope escape via unclosed braces inside @keyframes and unmatched braces in scopeMarpCss", () => {
    const css = [
      "@keyframes k { 0% { }",
      "body { background: red; }",
      ".toolbar { display: none; }",
    ].join("\n");
    const res = scopeMarpCss(css, "#left-pane .marpit");

    assert.ok(
      res.scoped.includes("#left-pane .marpit body"),
      `body selector after unclosed @keyframes must still be scoped: ${res.scoped}`,
    );
    assert.ok(
      res.scoped.includes("#left-pane .marpit .toolbar"),
      `.toolbar selector after unclosed @keyframes must still be scoped: ${res.scoped}`,
    );

    // Unclosed brace in old CSS must not leak into new CSS when concatenated
    const openCount = (res.scoped.match(/\{/g) || []).length;
    const closeCount = (res.scoped.match(/\}/g) || []).length;
    assert.strictEqual(
      openCount,
      closeCount,
      `scopeMarpCss must balance braces so unclosed blocks cannot swallow subsequent styles: ${res.scoped}`,
    );

    // Extra closing braces must not escape scope for following rules
    const extraClose = "} body { color: red; }";
    const extraRes = scopeMarpCss(extraClose, "#right-pane .marpit");
    assert.ok(
      extraRes.scoped.includes("#right-pane .marpit body"),
      `Rules after unmatched '}' must stay scoped: ${extraRes.scoped}`,
    );
  });

  it("strips reserved Webview UI ids while preserving footnote/user anchors and uses containment-based pane checks (#5)", async () => {
    const provider = new MarkdownDiffProvider();
    await provider.waitForReady();

    const md = [
      '<div id="left-pane">spoof</div>',
      '<div id="right-pane">spoof</div>',
      '<div id="left-overview-ruler">spoof</div>',
      '<div id="right-overview-ruler">spoof</div>',
      '<div id="blame-tooltip">spoof</div>',
      '<a id="left-content" href="#fn1">jump</a>',
      '<div id="custom-anchor">ok</div>',
      "",
      "Footnote ref[^1]",
      "",
      "[^1]: Footnote body",
    ].join("\n");

    const { html: diffHtml } = provider.computeDiff(md, md);

    for (const reserved of [
      'id="left-pane"',
      'id="right-pane"',
      'id="left-overview-ruler"',
      'id="right-overview-ruler"',
      'id="blame-tooltip"',
      'id="left-content"',
    ]) {
      assert.strictEqual(
        diffHtml.includes(reserved),
        false,
        `Reserved Webview UI ${reserved} must be stripped from diffHtml: ${diffHtml}`,
      );
    }

    assert.ok(diffHtml.includes('id="custom-anchor"'), "User anchor id should be preserved");
    assert.ok(diffHtml.includes('id="fn-new-1"'), "Footnote id should be preserved");
    assert.ok(diffHtml.includes('id="fnref-new-1"'), "Footnote backref id should be preserved");

    const webview = provider.getWebviewContent(
      diffHtml,
      "",
      "",
      "",
      "",
      "Old",
      "New",
    );
    assert.strictEqual(
      webview.includes("closest('#left-pane')") || webview.includes("closest('#right-pane')"),
      false,
      "Webview script must not rely on closest('#left-pane'|'#right-pane') which can be spoofed by user content",
    );
    assert.strictEqual(
      webview.includes("document.getElementById('blame-tooltip')") ||
        webview.includes("document.getElementById('left-overview-ruler')") ||
        webview.includes("document.getElementById('right-overview-ruler')"),
      false,
      "Webview script must not use bare document.getElementById for UI chrome placed after diffHtml",
    );
  });

  it("restricts <input> to checkboxes, constrains SVG <image> schemes, blocks position:absolute, and strips raw HTML data-line spoofing (#6)", () => {
    const provider = new MarkdownDiffProvider();

    const inputMd = [
      "- [x] Done",
      '<input type="password" value="secret">',
      '<input type="text" placeholder="email">',
      '<svg><image href="ftp://evil.example/a.png" /><image href="https://example.com/ok.png" /></svg>',
      '<div style="position:absolute;top:0;left:0;width:100%;height:100%">overlay</div>',
      '<div data-line="0" data-line-end="50000">spoofed block</div>',
      '<p>Inline <span data-line="12" data-line-end="999">spoof</span> and <span title="data-line=&quot;77&quot;">safe</span></p>',
      "",
      "$$\\frac{a}{b} + \\sqrt{x^2}$$",
    ].join("\n");

    const { html: diffHtml } = provider.computeDiff(inputMd, inputMd);

    assert.strictEqual(
      /type=["']?password/i.test(diffHtml),
      false,
      "<input type='password'> must be stripped",
    );
    assert.strictEqual(
      /type=["']?text/i.test(diffHtml),
      false,
      "<input type='text'> must be stripped",
    );
    assert.ok(
      /type=["']?checkbox/i.test(diffHtml),
      "Task-list checkbox <input> must remain allowed",
    );

    assert.strictEqual(
      diffHtml.includes("ftp://evil.example"),
      false,
      "SVG <image> must reject non-allowed schemes like ftp:",
    );
    assert.ok(
      diffHtml.includes("https://example.com/ok.png"),
      "SVG <image> should still allow https:",
    );

    assert.strictEqual(
      /position\s*:\s*absolute/i.test(diffHtml),
      false,
      "position:absolute inline style must be stripped",
    );
    assert.ok(
      diffHtml.includes('class="katex"') && /style="[^"]*top:\s*-/.test(diffHtml),
      "KaTeX inline styles (top/height) must continue to work",
    );

    assert.strictEqual(
      diffHtml.includes('data-line="50000"') || diffHtml.includes('data-line-end="50000"') || diffHtml.includes('data-line-end="999"'),
      false,
      "Raw HTML data-line / data-line-end spoofing must be stripped",
    );
    assert.ok(
      diffHtml.includes('title="data-line=&quot;77&quot;"') || diffHtml.includes("title=\"data-line='77'\""),
      "Quoted attribute values mentioning data-line must not be corrupted",
    );
  });

  it("guards webview message listener against null/non-object payloads, non-finite syncScroll ratio, and tracks documentVersion (#7, #8)", () => {
    const provider = new MarkdownDiffProvider();
    const webview = provider.getWebviewContent("<p>diff</p>", "", "", "", "");

    assert.ok(
      webview.includes("if (!message || typeof message !== 'object' || typeof message.command !== 'string')"),
      "Webview message listener must guard against null/non-object payloads",
    );
    assert.ok(
      webview.includes("typeof ratio === 'number' && Number.isFinite(ratio)"),
      "syncScroll must validate finite numeric ratio",
    );
    assert.ok(
      webview.includes("if (typeof message.content === 'string')"),
      "receiveBlockSource must validate string content",
    );
    assert.ok(
      webview.includes("payload.documentVersion = documentVersion"),
      "BlockEditor applyEdit payload must forward documentVersion",
    );
  });

  it("filters @import rules in scopeMarpCss in linear time without ReDoS on pathological CSS", () => {
    const safeImport = '@import "https://fonts.googleapis.com/css2?family=Inter";';
    const unsafeImport = '@import "https://evil.example/exfil.css";';
    const pathological =
      "@import url(" + " ".repeat(5000) + "'https://evil.example/" + "a".repeat(5000) + "');\n" +
      safeImport + "\n" +
      unsafeImport + "\n" +
      "section { color: blue; }";

    const t0 = performance.now();
    const res = scopeMarpCss(pathological, "#left-pane .marpit");
    const elapsed = performance.now() - t0;

    const hasAllowedGoogleFontsHost = (rule: string): boolean => {
      const match = rule.match(/@import\s+(?:url\(\s*(['"]?)([^'")\s]+)\1\s*\)|(['"])([^'"]+)\3)/i);
      const importUrl = match?.[2] ?? match?.[4];
      if (!importUrl) {
        return false;
      }
      try {
        return new URL(importUrl).hostname === "fonts.googleapis.com";
      } catch {
        return false;
      }
    };

    assert.ok(
      elapsed < 1000,
      `scopeMarpCss took ${elapsed.toFixed(1)}ms on pathological @import payload (expected linear time < 1000ms)`,
    );
    assert.strictEqual(
      res.imports.some((r) => r.includes("evil.example")),
      false,
      "Untrusted @import rules must be stripped",
    );
    assert.strictEqual(
      res.imports.some((r) => hasAllowedGoogleFontsHost(r)),
      true,
      "Trusted Google Fonts @import should remain allowed",
    );
  });
});
