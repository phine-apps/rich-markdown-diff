/*
 * MIT License
 *
 * Copyright (c) 2026 Rich Markdown Diff Authors
 */

import { MarkdownDiffProvider } from "../../markdownDiff";
import * as assert from "assert";

describe("MDX and Admonition Rendering Tests", () => {
  let provider: MarkdownDiffProvider;

  beforeEach(async () => {
    provider = new MarkdownDiffProvider();
    await provider.waitForReady();
  });

  it("should render Tabs and TabItem MDX blocks correctly", () => {
    const md = `
<Tabs>
  <TabItem value="npm" label="NPM" default>
    pnpm install
  </TabItem>
  <TabItem value="yarn" label="Yarn">
    yarn install
  </TabItem>
</Tabs>
`.trim();

    const { html: diffHtml } = provider.computeDiff(md, md);

    assert.ok(diffHtml.includes('class="mdx-tabs-container"'), "Should contain mdx-tabs-container");
    assert.ok(diffHtml.includes('class="mdx-tab-content"'), "Should contain mdx-tab-content");
    assert.ok(diffHtml.includes('data-value="npm"'), "Should have npm value");
    assert.ok(diffHtml.includes('data-label="NPM"'), "Should have NPM label");
    assert.ok(diffHtml.includes('data-default="true"'), "Should mark npm as default");
    assert.ok(diffHtml.includes('data-value="yarn"'), "Should have yarn value");
    assert.ok(diffHtml.includes("pnpm install"), "Should include nested markdown text pnpm");
    assert.ok(diffHtml.includes("yarn install"), "Should include nested markdown text yarn");
  });

  it("should render self-closing and inline Badge components", () => {
    const md = `
This is a self-closing badge: <Badge text="Caution" variant="caution" />
This is an inline badge: <Badge text="Tip" variant="tip" />
`.trim();

    const { html: diffHtml } = provider.computeDiff(md, md);

    assert.ok(diffHtml.includes('class="mdx-badge mdx-badge-caution"'), "Should contain caution badge");
    assert.ok(diffHtml.includes("Caution"), "Should render caution text");
    assert.ok(diffHtml.includes('class="mdx-badge mdx-badge-tip"'), "Should contain tip badge");
    assert.ok(diffHtml.includes("Tip"), "Should render tip text");
  });

  it("should render Steps timeline blocks correctly", () => {
    const md = `
<Steps>
1. Step One
2. Step Two
</Steps>
`.trim();

    const { html: diffHtml } = provider.computeDiff(md, md);

    assert.ok(diffHtml.includes('class="mdx-steps"'), "Should contain mdx-steps");
    assert.ok(diffHtml.includes("Step One"), "Should contain step text");
  });

  it("should render Docusaurus Admonitions correctly", () => {
    const md = `
:::note Custom Note Title
This is some note content.
:::

:::danger
Danger!
:::
`.trim();

    const { html: diffHtml } = provider.computeDiff(md, md);

    assert.ok(diffHtml.includes('class="mdx-admonition mdx-admonition-note"'), "Should contain admonition-note");
    assert.ok(diffHtml.includes('class="mdx-admonition-title"'), "Should contain admonition-title");
    assert.ok(diffHtml.includes("Custom Note Title"), "Should render custom title");
    assert.ok(diffHtml.includes("This is some note content."), "Should render nested content");
    assert.ok(diffHtml.includes('class="mdx-admonition mdx-admonition-danger"'), "Should contain admonition-danger");
    assert.ok(diffHtml.includes("Danger!"), "Should render danger content");
  });

  it("should render Cards with title and icon correctly", () => {
    const md = `
<Card title="Starlight Card" icon="document">
  Card description inside.
</Card>
`.trim();

    const { html: diffHtml } = provider.computeDiff(md, md);

    assert.ok(diffHtml.includes('class="mdx-card"'), "Should render card class");
    assert.ok(diffHtml.includes('class="mdx-card-title"'), "Should render card title class");
    assert.ok(diffHtml.includes("Starlight Card"), "Should render title text");
    assert.ok(diffHtml.includes('class="mdx-card-icon mdx-codicon mdx-icon-document"'), "Should render correct icon");
    assert.ok(diffHtml.includes("Card description inside."), "Should render card nested content");
  });

  it("should fall back gracefully on unknown block and inline custom components", () => {
    const md = `
<MySpecialBlock user="Alice" age={30}>
  Some block text.
</MySpecialBlock>

And a self-closing unknown component: <CustomInline text="test" />
`.trim();

    const { html: diffHtml } = provider.computeDiff(md, md);

    // Block unknown fallback
    assert.ok(diffHtml.includes('class="mdx-fallback-card"'), "Should render block fallback card");
    assert.ok(diffHtml.includes("Custom Component: &lt;MySpecialBlock&gt;"), "Should render component tag name");
    assert.ok(diffHtml.includes("user"), "Should list property keys");
    assert.ok(diffHtml.includes("Alice"), "Should list property values");
    assert.ok(diffHtml.includes("Some block text."), "Should render nested block text");

    // Inline unknown fallback
    assert.ok(diffHtml.includes('class="mdx-inline-fallback"'), "Should render inline fallback");
    assert.ok(diffHtml.includes("&lt;CustomInline text=\"test\" /&gt;"), "Should escape and render tag snippet");
  });

  it("should support correct data-line mapping and offsets for all custom blocks", () => {
    const md = `
<Tabs>
  <TabItem value="first">
    Content
  </TabItem>
</Tabs>

:::note Title
Admonition
:::
`.trim();

    const { html: diffHtml } = provider.computeDiff(md, md);

    // Verify presence of data-line attributes inside MDX blocks and Admonitions
    assert.ok(diffHtml.includes('data-line="0"'), "Tabs block should have a data-line");
    assert.ok(diffHtml.includes('data-line="1"'), "TabItem block should have a data-line");
    assert.ok(diffHtml.includes('data-line="6"'), "Admonition block should have a data-line");
  });

  it("should not count <TabItem> as nested <Tabs> open tag (BUG-02)", () => {
    const oldDoc = `<Tabs>
  <TabItem value="apple" label="Apple">
    This is an apple.
  </TabItem>
</Tabs>
Paragraph outside tabs.`;

    const newDoc = `<Tabs>
  <TabItem value="apple" label="Apple">
    This is a fresh apple.
  </TabItem>
</Tabs>
Paragraph outside tabs.`;

    const result = provider.computeDiff(oldDoc, newDoc);
    assert.ok(result.html.includes("mdx-tabs-container"));
    assert.ok(result.html.includes("Paragraph outside tabs"));
    assert.ok(result.html.indexOf("Paragraph outside tabs") > 0);
  });

  it("should not swallow subsequent blocks when nested self-closing component is present", () => {
    const doc = `<Card title="Parent">
  <Card title="Nested Self-Closing" />
</Card>

Paragraph between cards.

<Card title="Second Parent">
  Second card content.
</Card>`;

    const result = provider.computeDiff(doc, doc);
    assert.ok(result.html.includes("Paragraph between cards"), "Paragraph outside must not be swallowed");
    assert.ok(result.html.includes("Second Parent"), "Second card must be rendered");
    // Ensure the paragraph is outside the first card
    const firstCardEnd = result.html.indexOf("Nested Self-Closing");
    const paragraphPos = result.html.indexOf("Paragraph between cards");
    const secondCardPos = result.html.indexOf("Second Parent");
    assert.ok(firstCardEnd < paragraphPos, "Paragraph must appear after first card");
    assert.ok(paragraphPos < secondCardPos, "Second card must appear after paragraph");
  });

  it("should parse component opening tags whose attribute values contain > inside quotes", () => {
    const doc = `<Card title="Comparison: A > B" icon="star">
  Content inside card.
</Card>`;

    const result = provider.computeDiff(doc, doc);
    assert.ok(result.html.includes('class="mdx-card"'), "Should render card");
    assert.ok(result.html.includes("Comparison: A &gt; B") || result.html.includes("Comparison: A > B"), "Should preserve full title with >");
    assert.ok(result.html.includes("Content inside card."), "Should render card body");
  });

  it("should not swallow subsequent blocks or discard text for single-line Badges", () => {
    const doc = `<Badge>Active</Badge>\nParagraph after badge.`;
    const result = provider.computeDiff(doc, doc);
    assert.ok(result.html.includes("Active"), "Should preserve badge text");
    assert.ok(result.html.includes("Paragraph after badge."), "Subsequent paragraph must not be swallowed");
    const badgePos = result.html.indexOf("Active");
    const paragraphPos = result.html.indexOf("Paragraph after badge.");
    assert.ok(badgePos < paragraphPos, "Paragraph must appear after badge");
    assert.ok(!result.html.includes("mdx-fallback-card"), "Badge must render as badge, not fallback card");
  });

  it("should not erase trailing text when self-closing tag is followed by text on same line", () => {
    const doc = `<Badge text="v1.0" /> is the latest version.\n\nSecond line.`;
    const result = provider.computeDiff(doc, doc);
    assert.ok(result.html.includes("v1.0"), "Should render badge text");
    assert.ok(result.html.includes("is the latest version."), "Trailing text on the same line must not be erased");
    assert.ok(result.html.includes("Second line."), "Second line must be preserved");
  });

  it("should render single-line closed Card without discarding content or swallowing next block", () => {
    const doc = `<Card title="Quick Note">Important single line note.</Card>\n\nOutside paragraph.`;
    const result = provider.computeDiff(doc, doc);
    assert.ok(result.html.includes('class="mdx-card"'), "Should render card");
    assert.ok(result.html.includes("Quick Note"), "Should render title");
    assert.ok(result.html.includes("Important single line note."), "Inner content must not be discarded");
    assert.ok(result.html.includes("Outside paragraph."), "Outside paragraph must not be swallowed");
    const cardEnd = result.html.indexOf("Important single line note.");
    const paragraphPos = result.html.indexOf("Outside paragraph.");
    assert.ok(cardEnd < paragraphPos, "Outside paragraph must follow the card");
  });

  it("should handle nested single-line Card inside multi-line Card without swallowing following text", () => {
    const doc = `<Card title="Outer">
  <Card title="Inner">Nested inner content</Card>
</Card>

Paragraph after cards.`;
    const result = provider.computeDiff(doc, doc);
    assert.ok(result.html.includes("Outer"), "Should render Outer card");
    assert.ok(result.html.includes("Inner"), "Should render Inner card");
    assert.ok(result.html.includes("Nested inner content"), "Should render nested inner content");
    assert.ok(result.html.includes("Paragraph after cards."), "Paragraph after cards must not be swallowed");
    const innerPos = result.html.indexOf("Nested inner content");
    const paragraphPos = result.html.indexOf("Paragraph after cards.");
    assert.ok(innerPos < paragraphPos, "Paragraph after cards must follow the outer card");
  });

  it("should support inline Badge with children inside sentence text", () => {
    const doc = `Here is <Badge variant="tip">Tip text</Badge> in a sentence.`;
    const result = provider.computeDiff(doc, doc);
    assert.ok(result.html.includes('class="mdx-badge mdx-badge-tip"'), "Should render tip badge");
    assert.ok(result.html.includes("Tip text"), "Should render tip text");
    assert.ok(result.html.includes("in a sentence."), "Should preserve trailing sentence text");
    assert.ok(!result.html.includes("&lt;/Badge&gt;"), "Closing tag must not leak into HTML");
  });

  it("should parse component opening tags with comparison operators > inside curly braces", () => {
    const doc = `<Card title={x > y ? "Active" : "Inactive"}>\nCard body.\n</Card>`;
    const result = provider.computeDiff(doc, doc);
    assert.ok(result.html.includes('class="mdx-card"'), "Should render card");
    assert.ok(result.html.includes('class="mdx-card-title">x &gt; y ?'), "Title should contain full expression");
    assert.ok(result.html.includes("Card body."), "Should render card body");
    const bodyContent = result.html.split('class="mdx-card-body"')[1] || "";
    assert.ok(!bodyContent.includes('&gt; y ?'), "Expression must not spill into body as raw text");
  });

  it("should not convert generic type expressions into inline MDX fallback badges (H-6)", () => {
    const doc = "Use Promise<Response>, Array<Foo>, and Map<String, Number> in TypeScript.";
    const result = provider.computeDiff(doc, doc);

    assert.strictEqual(
      result.html.includes("mdx-inline-fallback"),
      false,
      `Generic type expressions must not become MDX badges: ${result.html}`,
    );
    assert.ok(
      result.html.includes("Map&lt;String, Number&gt;"),
      "Generic type with comma should remain escaped text",
    );
  });

  it("should ignore closing MDX tags inside fenced code blocks (M-10)", () => {
    const doc = [
      '<Card title="Outer">',
      "```html",
      "</Card>",
      "```",
      "Still inside Card.",
      "</Card>",
      "",
      "Outside paragraph.",
    ].join("\n");
    const result = provider.computeDiff(doc, doc);
    const stillInsidePos = result.html.indexOf("Still inside Card.");
    const outsidePos = result.html.indexOf("Outside paragraph.");
    const cardBodyEnd = result.html.indexOf("</div>", stillInsidePos);
    assert.ok(stillInsidePos > 0);
    assert.ok(cardBodyEnd > stillInsidePos && cardBodyEnd < outsidePos);
  });

  it("should support nested Docusaurus admonitions without premature closure (M-10)", () => {
    const doc = [
      ":::note Outer Note",
      "Outer before",
      "",
      ":::tip Inner Tip",
      "Inner body",
      ":::",
      "",
      "Outer after",
      ":::",
    ].join("\n");
    const result = provider.computeDiff(doc, doc);
    assert.ok(result.html.includes("mdx-admonition-note"));
    assert.ok(result.html.includes("mdx-admonition-tip"));
    const outerAfterPos = result.html.indexOf("Outer after");
    const tipPos = result.html.indexOf("mdx-admonition-tip");
    assert.ok(outerAfterPos > tipPos, "Outer after must stay inside outer admonition");
  });

  it("should close multi-line MDX blocks when closing tag follows content on the same line (#20)", () => {
    const doc = [
      '<Card title="Inline Close">',
      "  First line",
      "  Content</Card>",
      "",
      "Outside paragraph.",
    ].join("\n");
    const result = provider.computeDiff(doc, doc);
    const contentPos = result.html.indexOf("Content");
    const outsidePos = result.html.indexOf("Outside paragraph.");
    const cardBodyEnd = result.html.indexOf("</div>", contentPos);
    assert.ok(contentPos > 0, "Content before closing tag must be preserved");
    assert.ok(outsidePos > contentPos, "Outside paragraph must be preserved");
    assert.ok(cardBodyEnd > contentPos && cardBodyEnd < outsidePos, "Outside paragraph must not be swallowed into Card");
  });

  it("should track mid-line opening tags and avoid closing PascalCase blocks on lowercase HTML tags (#20)", () => {
    const nestedMidLineDoc = [
      '<Card title="Outer">',
      '  Prefix <Card title="Inner">',
      "    Nested body",
      "  </Card>",
      "  Still in outer",
      "</Card>",
      "",
      "After outer card.",
    ].join("\n");
    const nestedResult = provider.computeDiff(nestedMidLineDoc, nestedMidLineDoc);
    const stillInOuterPos = nestedResult.html.indexOf("Still in outer");
    const afterOuterPos = nestedResult.html.indexOf("After outer card.");
    const outerEnd = nestedResult.html.indexOf("</div>", stillInOuterPos);
    assert.ok(stillInOuterPos > 0, "Text after inner </Card> must remain in outer Card");
    assert.ok(outerEnd > stillInOuterPos && outerEnd < afterOuterPos, "Outer Card must close after Still in outer");

    const lowercaseHtmlDoc = [
      "<Table>",
      "  <table><tr><td>Cell</td></tr></table>",
      "  Still inside Table block",
      "</Table>",
      "",
      "Paragraph after Table.",
    ].join("\n");
    const lowercaseResult = provider.computeDiff(lowercaseHtmlDoc, lowercaseHtmlDoc);
    const insideTablePos = lowercaseResult.html.indexOf("Still inside Table block");
    const afterTablePos = lowercaseResult.html.indexOf("Paragraph after Table.");
    const tableBlockEnd = lowercaseResult.html.indexOf("</div>", insideTablePos);
    assert.ok(insideTablePos > 0, "Text after </table> must stay inside <Table>");
    assert.ok(tableBlockEnd > insideTablePos && tableBlockEnd < afterTablePos, "<Table> must not be closed by </table>");
  });

  it("should not swallow the rest of the document when an unclosed PascalCase tag appears on a line", () => {
    const doc = [
      "<TODO>",
      "",
      "Important paragraph that must remain outside any custom component card.",
      "",
      "## Next Heading",
    ].join("\n");

    const result = provider.computeDiff(doc, doc);
    assert.strictEqual(
      result.html.includes("mdx-fallback-card"),
      false,
      `Unclosed capitalized tag must not wrap document in mdx-fallback-card: ${result.html}`,
    );
    assert.ok(
      result.html.includes("Important paragraph that must remain outside any custom component card."),
      "Subsequent paragraph must be preserved",
    );
    assert.ok(result.html.includes("<h2"), "Subsequent heading must still be parsed as a heading");
  });

  it("should not swallow the rest of the document when a Docusaurus admonition is unclosed", () => {
    const doc = [
      ":::note",
      "",
      "Paragraph that must not be swallowed into an unclosed admonition.",
      "",
      "## Following Heading",
    ].join("\n");

    const result = provider.computeDiff(doc, doc);
    assert.strictEqual(
      result.html.includes("mdx-admonition"),
      false,
      `Unclosed admonition must fall back to standard Markdown: ${result.html}`,
    );
    assert.ok(
      result.html.includes("Paragraph that must not be swallowed into an unclosed admonition."),
      "Subsequent paragraph must be preserved",
    );
    assert.ok(result.html.includes("<h2"), "Following heading must still be parsed as a heading");
  });

  it("should preserve content on the opening line of a multi-line MDX block", () => {
    const doc = [
      '<Card title="Greeting">First line on opening tag',
      "Second line inside card",
      "</Card>",
    ].join("\n");

    const result = provider.computeDiff(doc, doc);
    assert.ok(
      result.html.includes("First line on opening tag"),
      `Opening-line content after tag must not be dropped: ${result.html}`,
    );
    assert.ok(
      result.html.includes("Second line inside card"),
      `Subsequent inner line must be preserved: ${result.html}`,
    );
  });

  it("should track nested same-name opening tags on the opening line of a multi-line MDX block", () => {
    const doc = [
      '<Card title="Outer"><Card title="Inner">',
      "Nested body content",
      "</Card>",
      "</Card>",
    ].join("\n");

    const result = provider.computeDiff(doc, doc);
    assert.ok(
      result.html.includes("Outer") && result.html.includes("Inner"),
      `Both outer and inner card titles must be rendered: ${result.html}`,
    );
    assert.ok(
      result.html.includes("Nested body content"),
      `Nested body content must be preserved: ${result.html}`,
    );
    const cardMatches = result.html.match(/class="mdx-card"/g) || [];
    assert.strictEqual(
      cardMatches.length,
      2,
      `Should render both outer and inner mdx-card elements: ${result.html}`,
    );
  });

  it("should ignore closing tags inside multi-line HTML comments in MDX blocks", () => {
    const doc = [
      '<Card title="Commented">',
      "<!--",
      "</Card>",
      "```",
      "-->",
      "After comment body",
      "</Card>",
    ].join("\n");

    const result = provider.computeDiff(doc, doc);
    assert.ok(
      result.html.includes("After comment body"),
      `Content after multi-line HTML comment must remain inside card: ${result.html}`,
    );
    assert.strictEqual(
      result.html.includes("&lt;/Card&gt;"),
      false,
      `Real closing </Card> must not leak as raw paragraph text: ${result.html}`,
    );
    const cardBodyIdx = result.html.indexOf('class="mdx-card-body"');
    const afterCommentIdx = result.html.indexOf("After comment body");
    assert.ok(
      cardBodyIdx !== -1 && afterCommentIdx > cardBodyIdx,
      `After comment body should appear inside mdx-card-body: ${result.html}`,
    );

    // Multi-line comment opened on the same line as the opening tag and closed on the same line as </Card>
    const sameLineCommentDoc = [
      '<Card title="InlineStart"><!--',
      "</Card>",
      "--> </Card>",
    ].join("\n");
    const sameLineResult = provider.computeDiff(sameLineCommentDoc, sameLineCommentDoc);
    assert.ok(
      sameLineResult.html.includes("InlineStart"),
      `Card with comment starting on opening line should render properly: ${sameLineResult.html}`,
    );
    assert.strictEqual(
      sameLineResult.html.includes("&lt;/Card&gt;"),
      false,
      `Closing tag after --> on same line should close the card cleanly: ${sameLineResult.html}`,
    );
  });

  it("should parse JSX attributes containing escaped quotes and template literals with > or }", () => {
    const doc = [
      '<Card title={"a\\"b > c"} />',
      "",
      '<Card title={`count: ${x > 1 ? "a\\"}" : "b"}`} />',
    ].join("\n");

    const result = provider.computeDiff(doc, doc);
    const fallbackMatches = result.html.match(/class="mdx-fallback-card mdx-self-closing"/g) || [];
    assert.strictEqual(
      fallbackMatches.length,
      2,
      `Both self-closing cards with escaped quotes / template literals should be parsed: ${result.html}`,
    );
    assert.strictEqual(
      result.html.includes("&lt;Card title="),
      false,
      `JSX tags must not fall back to raw paragraph text: ${result.html}`,
    );
  });

  it("should tokenize block Markdown on the closing line before and after </Tag>", () => {
    const doc = [
      '<Card title="Demo">',
      "Body line",
      "## Inner Heading </Card> ## Outer Heading",
    ].join("\n");

    const result = provider.computeDiff(doc, doc);
    assert.ok(
      result.html.includes("<h2") && result.html.includes("Inner Heading"),
      `Heading before </Card> should be tokenized as <h2>: ${result.html}`,
    );
    assert.ok(
      result.html.includes("Outer Heading") && !result.html.includes("<p>## Outer Heading</p>"),
      `Heading after </Card> should be tokenized as <h2>, not raw <p>: ${result.html}`,
    );
    const h2Matches = result.html.match(/<h2\b/g) || [];
    assert.strictEqual(
      h2Matches.length,
      2,
      `Expected two <h2> headings (before and after </Card>): ${result.html}`,
    );
  });
});

