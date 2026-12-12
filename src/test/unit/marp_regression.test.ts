
import * as assert from "assert";
import { MarkdownDiffProvider } from "../../markdownDiff";
import { resolveCssUrls, scopeMarpCss, splitMarpSlides } from "../../markdown/marpRenderer";

describe("Marp Regression Tests", () => {
  let provider: MarkdownDiffProvider;

  beforeEach(async () => {
    provider = new MarkdownDiffProvider();
    await provider.waitForReady();
  });

  it("should detect differences in the 3rd slide when it is different", () => {
    const oldM = `---
marp: true
---
# Slide 1
Content 1

---

# Slide 2
Content 2

---

# Slide 3 (Old)
Content 3 (Old)`;

    const newM = `---
marp: true
---
# Slide 1
Content 1

---

# Slide 2
Content 2

---

# Slide 3 (New)
Content 3 (New)`;

    const { html, hasDiff } = provider.computeDiff(oldM, newM);
    
    // The 3rd slide should have diff markers (ins/del)
    // We expect it to either be matched and diffed internally, or replaced entirely.
    
    assert.ok(hasDiff, "Should detect differences in slides");
    
    // Check if "Slide 3 (New)" is present and wrapped in <ins>
    assert.ok(html.includes("Slide 3 (New)"), "New content should be present");
    
    // If it's a replacement, it should be in <ins class="... marp-slide-wrapper">
    // If it's an internal diff, it should be in <ins> inside <div class="marp-slide-wrapper">
    
    const isReplacement = html.includes('class="diffins diff-block marp-slide-wrapper">');
    const isInternalDiff = html.includes('<ins>') || html.includes('<ins class="diffins">');
    
    assert.ok(isReplacement || isInternalDiff, "3rd slide should have diff markers");
    
    if (isReplacement) {
        console.log("3rd slide treated as replacement");
    } else {
        console.log("3rd slide treated as internal diff");
    }
  });

  it("should detect small changes in the 3rd slide", () => {
    const oldM = `---
marp: true
---
# S1
---
# S2
---
# S3
Old text`;

    const newM = `---
marp: true
---
# S1
---
# S2
---
# S3
New text`;

    const { html, hasDiff } = provider.computeDiff(oldM, newM);
    // htmldiff-js might produce <ins class="diffmod">New</ins> text for "New text"
    // so we check for both words and the ins tag.
    assert.ok(hasDiff, "Should detect small changes");
    assert.ok(html.includes("New") && html.includes("text"), "New and text should be present");
    assert.ok(html.includes("<ins"), "Should have insertion tags");
    assert.ok(html.includes("<del"), "Should have deletion tags");
    assert.ok(html.includes('class="marp-slide-wrapper"'), "Should have marp wrapper");
  });

  it("should show diffs even if only the theme changed in frontmatter", () => {
      // This is a common case where Marp slides look different but content is same
      const oldM = `---
marp: true
theme: default
---
# Slide 1`;

      const newM = `---
marp: true
theme: gaia
---
# Slide 1`;

      const { html, hasDiff } = provider.computeDiff(oldM, newM);
      
      // If the theme changed, the slide string is different because of normalized attributes or content.
      // But splitMarpSlides returns the HTML of the slides.
      
      // If the theme change affects the rendered HTML (e.g. classes on section), 
      // then they will be different.
      
      // Check if there are any diff tags
      assert.ok(hasDiff, "Should detect changes when frontmatter differs");
      assert.ok(html.includes("fm-changed"), "Frontmatter should show changes");
  });

  it("should scope Marp CSS correctly and preserve keyframes selectors without prefixing", () => {
    const rawCss = `
      @keyframes fade-in {
        from { opacity: 0; }
        to { opacity: 1; }
      }
      .test-class {
        color: red;
      }
    `;
    const { scoped } = scopeMarpCss(rawCss, "#left-pane .marpit");
    
    // Check normal class scoping
    assert.ok(scoped.includes("#left-pane .marpit .test-class"), "Normal class should be scoped");
    
    // Check @keyframes preservation
    assert.ok(scoped.includes("@keyframes fade-in"), "Keyframes statement should be preserved");
    assert.ok(scoped.includes("from { opacity: 0; }"), "'from' selector inside keyframes should not be scoped");
    assert.ok(scoped.includes("to { opacity: 1; }"), "'to' selector inside keyframes should not be scoped");
    assert.ok(!scoped.includes("#left-pane .marpit from"), "'from' selector should not get prepended with scopeSelector");
  });

  it("should ignore braces in CSS comments/strings and semicolons inside @import URLs (M-7)", () => {
    const rawCss = `
      @import url("https://fonts.googleapis.com/css2?family=Inter:wght@400;700");
      /* comment with { brace } */
      .with-content { content: "{not-a-block}"; }
      .after-comment { color: blue; }
    `;
    const { imports, scoped } = scopeMarpCss(rawCss, "#left-pane .marpit");
    assert.strictEqual(imports.length, 1);
    assert.ok(
      imports[0].includes("wght@400;700"),
      `@import URL containing ';' must not be truncated: ${imports[0]}`,
    );
    assert.ok(scoped.includes("#left-pane .marpit .with-content"));
    assert.ok(scoped.includes("#left-pane .marpit .after-comment"));
  });

  it("should skip data:, http(s): case-insensitively and protocol-relative // URLs in resolveCssUrls (M-7)", () => {
    const css = [
      "a { background: url(HTTPS://example.com/a.png); }",
      "b { background: url(DATA:image/png;base64,AAA); }",
      "c { background: url(//cdn.example.com/c.png); }",
      "d { background: url(./local.png); }",
    ].join("\n");
    const resolved = resolveCssUrls(css, (src) => `resolved:${src}`);
    assert.ok(resolved.includes("url(HTTPS://example.com/a.png)"));
    assert.ok(resolved.includes("url(DATA:image/png;base64,AAA)"));
    assert.ok(resolved.includes("url(//cdn.example.com/c.png)"));
    assert.ok(resolved.includes("url('resolved:./local.png')"));
  });

  it("should not lose slides when splitMarpSlides encounters leading HTML comments or attributes containing <section>", () => {
    const html = [
      "<!-- <section> fake comment slide -->",
      '<div data-hint="<section>attr</section>">wrapper</div>',
      "<section><h1>Slide 1</h1></section>",
      "<!-- <section> mid comment -->",
      "<section><h1>Slide 2</h1><section>nested</section></section>",
    ].join("");
    const slides = splitMarpSlides(html);
    assert.strictEqual(slides.length, 2);
    assert.strictEqual(slides[0], "<section><h1>Slide 1</h1></section>");
    assert.strictEqual(
      slides[1],
      "<section><h1>Slide 2</h1><section>nested</section></section>",
    );
  });

  it("should preserve functional pseudo-classes and attribute selectors containing commas in scopeMarpCss", () => {
    const rawCss = [
      ":is(h1, h2), :where(ul, ol) { margin: 0; }",
      'div.marpit :not(.a, .b)[data-x="1,2"] { color: red; }',
    ].join("\n");
    const { scoped } = scopeMarpCss(rawCss, "#left-pane .marpit");
    assert.ok(
      scoped.includes("#left-pane .marpit :is(h1, h2), #left-pane .marpit :where(ul, ol)"),
      `Functional pseudo-classes must not be split on inner commas: ${scoped}`,
    );
    assert.ok(
      scoped.includes('#left-pane .marpit :not(.a, .b)[data-x="1,2"]'),
      `Attribute selector with comma must not be split: ${scoped}`,
    );
  });

  it("should skip backslash-escaped braces, enforce .marpit boundary, and filter untrusted @import in scopeMarpCss", () => {
    const rawCss = `
      @import url("https://attacker.example/evil.css");
      @import "http://insecure.example/style.css";
      @import url("https://fonts.googleapis.com/css2?family=Roboto:wght@400;700");
      .esc\\{brace\\} { color: red; }
      .marpit-custom { padding: 4px; }
      div.marpit-wrapper { margin: 8px; }
      .after { color: green; }
    `;
    const { imports, scoped } = scopeMarpCss(rawCss, "#left-pane .marpit");
    assert.strictEqual(imports.length, 1, `Only trusted Google Fonts @import should remain: ${JSON.stringify(imports)}`);
    const trustedImportUrl = imports[0]
      .replace(/^@import\s+/i, "")
      .replace(/;$/, "")
      .replace(/^url\((.*)\)$/i, "$1")
      .replace(/^['"]|['"]$/g, "")
      .trim();
    const trustedImportHost = new URL(trustedImportUrl).hostname.toLowerCase();
    assert.strictEqual(trustedImportHost, "fonts.googleapis.com");
    assert.ok(scoped.includes("#left-pane .marpit .esc\\{brace\\}"), `Escaped braces must not break scoping: ${scoped}`);
    assert.ok(scoped.includes("#left-pane .marpit .marpit-custom"), `.marpit-custom must not be corrupted: ${scoped}`);
    assert.ok(scoped.includes("#left-pane .marpit div.marpit-wrapper"), `div.marpit-wrapper must not be corrupted: ${scoped}`);
    assert.ok(scoped.includes("#left-pane .marpit .after"), `Following rule must remain properly scoped: ${scoped}`);
  });

  it("should escape single quotes, backslashes, and newlines in resolveCssUrls", () => {
    const css = `section { background-image: url("user's-bg.png"); }`;
    const resolved = resolveCssUrls(
      css,
      (src) => `https://file+.vscode-resource.vscode-cdn.net/dir/${src}`,
    );
    assert.strictEqual(
      resolved,
      `section { background-image: url('https://file+.vscode-resource.vscode-cdn.net/dir/user\\'s-bg.png'); }`,
    );

    const injected = resolveCssUrls(
      `section { background-image: url(bg.png); }`,
      () => `https://example.test/a\\b'c\nd`,
    );
    assert.strictEqual(
      injected,
      `section { background-image: url('https://example.test/a\\\\b\\'c\\a d'); }`,
    );
  });

  it("should preserve parentheses inside quoted CSS url() paths in resolveCssUrls", () => {
    const doubleQuoted = `section { background-image: url("images/diagram (1).png"); }`;
    assert.strictEqual(
      resolveCssUrls(doubleQuoted, (src) => `https://cdn.example/${src}`),
      `section { background-image: url('https://cdn.example/images/diagram (1).png'); }`,
    );

    const singleQuoted = `section { background-image: url('images/diagram (2).png'); }`;
    assert.strictEqual(
      resolveCssUrls(singleQuoted, (src) => `https://cdn.example/${src}`),
      `section { background-image: url('https://cdn.example/images/diagram (2).png'); }`,
    );

    const externalWithParens = `section { background-image: url("https://cdn.example/a (1).png"); }`;
    assert.strictEqual(
      resolveCssUrls(externalWithParens, (src) => `resolved:${src}`),
      externalWithParens,
    );
  });

  it("should invoke scaleSlides() when switching from split view to inline view in webview template", () => {
    const html = provider.getWebviewContent(
      '<div class="marp"><div class="marpit"><section><h1>Slide 1</h1></section></div></div>',
      "",
      "",
      "",
      "",
      "Original",
      "Modified",
      "",
      {},
      "section { color: black; }",
    );
    const toggleInlineMatch = html.match(/const toggleInline = \(\) => \{[\s\S]*?\n\s{8}\};/);
    assert.ok(toggleInlineMatch, "toggleInline function should be present in webview HTML");
    const body = toggleInlineMatch[0];
    // scaleSlides() must be called outside the split-only else branch so inline mode also rescales slides
    const elseIdx = body.indexOf("} else {");
    const afterElseCloseIdx = body.indexOf("cleanupGhosts();", elseIdx);
    const afterIfElse = body.slice(afterElseCloseIdx);
    assert.ok(
      /\}\s*\n\s*scaleSlides\(\);/.test(afterIfElse),
      `scaleSlides() must run for both inline and split view transitions: ${body}`,
    );
  });

  it("should preserve options.newLineOffset when rendering Marp slides", () => {
    const oldM = `---
marp: true
---
# Slide 1
Old body`;
    const newM = `---
marp: true
---
# Slide 1
New body`;

    const base = provider.computeDiff(oldM, newM);
    const shifted = provider.computeDiff(oldM, newM, undefined, undefined, {
      newLineOffset: 10,
    });

    const baseLineMatch = base.html.match(/<h1[^>]*\bdata-line="(\d+)"/);
    const shiftedLineMatch = shifted.html.match(/<h1[^>]*\bdata-line="(\d+)"/);
    assert.ok(baseLineMatch, `Expected data-line on Marp heading: ${base.html}`);
    assert.ok(shiftedLineMatch, `Expected data-line on shifted Marp heading: ${shifted.html}`);
    assert.strictEqual(
      Number.parseInt(shiftedLineMatch![1], 10),
      Number.parseInt(baseLineMatch![1], 10) + 10,
      "Marp rendering must apply options.newLineOffset to data-line",
    );
  });
});
