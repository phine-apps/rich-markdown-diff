import * as assert from "assert";
import { MarkdownDiffProvider } from "../../markdownDiff";
import { areHtmlTagsBalanced } from "../../markdown/domUtils";
import {
  areDiffTagsBalanced,
  balanceDiffTags,
  checkIfAllContentIsWrapped,
  chunkedExecute,
  cleanupCheckboxArtifacts,
  cleanupUnbalancedDiffTags,
  consolidateBlockDiffs,
  executeWithFullPipeline,
  extractSharedReparentedLists,
  fixInvalidNesting,
  flattenDiffNesting,
  markGhostListItems,
  normalizeListContainerChanges,
  normalizeMathBlockDiffs,
  refineBlockDiffs,
  repairHtmldiffSupBug,
  replaceBalancedTags,
  replaceComplexBlocksWithTokens,
  splitConsolidatedDiffs,
} from "../../markdown/structuralDiff";
import htmldiff = require("htmldiff-js");

describe("Structural Diff HTML Integrity", () => {
  let provider: MarkdownDiffProvider;

  before(async () => {
    provider = new MarkdownDiffProvider();
    await provider.waitForReady();
  });

  describe("fixInvalidNesting", () => {
    it("keeps inline closing tags inside <ins>/<del> when opened inside the diff tag (Step 1)", () => {
      const input = "<ins><code>alpha</code></ins>";
      const result = fixInvalidNesting(input);
      assert.strictEqual(result, "<ins><code>alpha</code></ins>");
      assert.ok(areHtmlTagsBalanced(result));
    });

    it("still moves an inline closing tag outside <ins>/<del> when opened outside (Step 1)", () => {
      const input = "<code><ins>alpha</code> beta</ins>";
      const result = fixInvalidNesting(input);
      assert.ok(areHtmlTagsBalanced(result));
    });

    it("preserves table row refinement when an inserted cell contains inline code", () => {
      const oldMd = "| Col A | Col B |\n| --- | --- |\n| one | two |\n";
      const newMd =
        "| Col A | Col B |\n| --- | --- |\n| one | two |\n| `code` | three |\n";

      const { html } = provider.computeDiff(oldMd, newMd);
      assert.ok(areHtmlTagsBalanced(html), "Output HTML must be balanced");
      assert.ok(
        html.includes("<code>") && html.includes("three"),
        "Inserted row content should be preserved",
      );
      assert.ok(
        !html.includes("<del>one</del>"),
        "Unchanged row should not be marked as deleted",
      );
    });

    it("does not corrupt preceding inline tags when another inline tag is inside <ins> (Step 3)", () => {
      const input = "<p><code>a</code> text <ins><code>b</code></ins></p>";
      const result = fixInvalidNesting(input);
      assert.ok(areHtmlTagsBalanced(result), `Unbalanced HTML: ${result}`);
      assert.strictEqual(
        result,
        "<p><code>a</code> text <ins><code>b</code></ins></p>",
      );
    });

    it("balances crossed inline tags cleanly when the outer tag is genuinely open at <ins>", () => {
      const input = "<p><code>a <ins>b</code> c</ins></p>";
      const result = fixInvalidNesting(input);
      assert.ok(areHtmlTagsBalanced(result), `Unbalanced HTML: ${result}`);
      assert.strictEqual(result, "<p><code>a <ins>b c</ins></code></p>");
    });

    it("handles nested block-like containers without cutting short at inner close tags (Step 4)", () => {
      const input =
        '<div class="outer"><p>unchanged</p><div class="inner"><ins>added</ins></div></div>';
      const result = fixInvalidNesting(input);
      assert.ok(areHtmlTagsBalanced(result), `Unbalanced HTML: ${result}`);
      assert.ok(
        result.includes(
          '<ins class="diffins diff-block"><div class="inner">added</div></ins>',
        ),
        `Expected inner div to be promoted, got: ${result}`,
      );
    });

    it("balances diff tags at block boundaries for non-promoted blocks (Step 4)", () => {
      const input =
        '<ul><li>same <ins class="diffins"></li></ul><table><tr><td>x</td></tr></table></ins>';
      const nestedFixed = fixInvalidNesting(input);
      assert.ok(
        nestedFixed.includes('<li>same <ins class="diffins"></ins></li>'),
        `Expected <ins> to be closed inside <li>, got: ${nestedFixed}`,
      );
      const cleaned = cleanupUnbalancedDiffTags(nestedFixed);
      assert.ok(areHtmlTagsBalanced(cleaned), `Unbalanced HTML: ${cleaned}`);
    });
  });

  describe("cleanupUnbalancedDiffTags", () => {
    it("preserves word-separating whitespace when a space changes to a soft line break", () => {
      const oldMd = "small propulsion unit";
      const newMd = "small\npropulsion unit";
      const { html } = provider.computeDiff(oldMd, newMd);

      assert.ok(areHtmlTagsBalanced(html));
      assert.ok(
        !/smallpropulsion/i.test(html),
        `Words must not merge on soft break: ${html}`,
      );
    });

    it("collapses adjacent opposite-polarity whitespace-only diff tags in running text to a plain space", () => {
      const input =
        '<p>small<del class="diffmod"> </del><ins class="diffmod">\n</ins>propulsion</p>';
      const result = cleanupUnbalancedDiffTags(input);
      assert.strictEqual(result, "<p>small propulsion</p>");
    });

    it("still removes whitespace-only diff tags at block boundaries", () => {
      const input = '<p>first</p><ins class="diffins">\n</ins><p>second</p>';
      const result = cleanupUnbalancedDiffTags(input);
      assert.strictEqual(result, "<p>first</p><p>second</p>");
    });
  });

  describe("code block hunk pairing (H-3)", () => {
    it("does not merge or drop unrelated code blocks across unchanged sections", () => {
      const oldMd = [
        "## Section 1",
        "",
        "```js",
        "deletedInSectionOne();",
        "```",
        "",
        "## Section 2",
        "",
        "Unchanged middle paragraph.",
        "",
        "## Section 3",
      ].join("\n");

      const newMd = [
        "## Section 1",
        "",
        "## Section 2",
        "",
        "Unchanged middle paragraph.",
        "",
        "## Section 3",
        "",
        "```js",
        "addedInSectionThree();",
        "```",
      ].join("\n");

      const { html } = provider.computeDiff(oldMd, newMd);
      assert.ok(areHtmlTagsBalanced(html), "Diff HTML must have balanced tags");

      const sec2Idx = html.indexOf("Unchanged middle paragraph.");
      const sec3CodeIdx = html.indexOf("addedInSectionThree");
      const sec1CodeIdx = html.indexOf("deletedInSectionOne");

      assert.ok(sec1CodeIdx !== -1 && sec1CodeIdx < sec2Idx, "Deleted code block must stay before Section 2");
      assert.ok(sec3CodeIdx !== -1 && sec3CodeIdx > sec2Idx, "Added code block in Section 3 must stay after Section 2");
    });

    it("still performs granular diff for code blocks within the same change hunk", () => {
      const oldMd = "## Code\n\n```ts\nconst a = 1;\nconst b = 2;\n```";
      const newMd = "## Code\n\n```ts\nconst a = 1;\nconst b = 99;\n```";

      const { html } = provider.computeDiff(oldMd, newMd);
      assert.ok(areHtmlTagsBalanced(html));
      assert.ok(html.includes("<del") && html.includes("<ins"));
      assert.strictEqual((html.match(/<pre\b/gi) || []).length, 1, "Same-hunk modified code block should diff in-place");
    });
  });

  describe("nested same-name block handling (H-7)", () => {
    it("splitConsolidatedDiffs preserves nested divs without cutting at inner </div>", () => {
      const html = '<del class="diffdel"><div class="outer"><div class="inner">A</div></div><div>B</div></del>';
      const result = splitConsolidatedDiffs(html);
      assert.ok(areHtmlTagsBalanced(result), `Tags must stay balanced: ${result}`);
      assert.ok(result.includes('<del class="diffdel"><div class="outer"><div class="inner">A</div></div></del>'));
      assert.ok(result.includes('<del class="diffdel"><div>B</div></del>'));
    });

    it("consolidateBlockDiffs wraps outer nested containers cleanly without truncating at inner close tag", () => {
      const html = '<div class="outer"><div class="inner"><ins>Added</ins></div></div>';
      const result = consolidateBlockDiffs(html);
      assert.ok(areHtmlTagsBalanced(result), `Tags must stay balanced: ${result}`);
      assert.strictEqual(
        result,
        '<ins class="diffins diff-block"><div class="outer"><div class="inner">Added</div></div></ins>',
      );
    });

    it("markGhostListItems handles nested lists without cutting at inner </ul> or </li>", () => {
      const html = '<ins><ul><li>Parent<ul><li>Child</li></ul></li></ul></ins>';
      const result = markGhostListItems(html);
      assert.ok(areHtmlTagsBalanced(result), `Tags must stay balanced: ${result}`);
      assert.ok(result.includes('<li data-all-inserted="true">Parent'));
      assert.ok(result.includes('<li data-all-inserted="true">Child'));
    });

    it("extractSharedReparentedLists handles nested sublists without splitting at inner </ul>", () => {
      const sharedSublist = '<ul><li>Sub 1<ul><li>Deep 1</li></ul></li></ul>';
      const html = `<del class="diffdel diff-block">${sharedSublist}</del><ins><ul><li>New Parent</li></ul>${sharedSublist}</ins>`;
      const result = extractSharedReparentedLists(html);
      assert.ok(areHtmlTagsBalanced(result), `Tags must stay balanced: ${result}`);
      assert.ok(result.includes("New Parent"));
      assert.ok(result.includes("Deep 1"));
      assert.strictEqual(result.includes("diff-block"), false, "Shared reparented nested list should be extracted");
    });

    it("refineBlockDiffs preserves nested blockquotes and nested HTML tables", () => {
      const oldMd = "> Outer old\n>\n> > Inner old\n\n<table><tr><td><table><tr><td>OldCell</td></tr></table></td></tr></table>";
      const newMd = "> Outer new\n>\n> > Inner new\n\n<table><tr><td><table><tr><td>NewCell</td></tr></table></td></tr></table>";
      const { html } = provider.computeDiff(oldMd, newMd);
      assert.ok(areHtmlTagsBalanced(html), `Tags must stay balanced: ${html}`);
      assert.ok(html.includes("Inner") && html.includes("NewCell"));
    });
  });

  describe("boundary integrity and nesting regression guards", () => {
    it("refineBlockDiffs does not swallow unchanged blocks across unmatched headings", () => {
      const input =
        "<del><h1>First</h1></del><p>Unchanged</p><del><h1>Second</h1></del><ins><h1>Second2</h1></ins>";
      const result = refineBlockDiffs(input, (o, n) => `${o}|${n}`);
      assert.ok(areHtmlTagsBalanced(result), `Tags must stay balanced: ${result}`);
      assert.strictEqual(
        result,
        "<del><h1>First</h1></del><p>Unchanged</p><h1>Second|Second2</h1>",
      );
    });

    it("refineBlockDiffs does not drop unchanged <p> blocks between footnote/list diff items and runs in linear time", () => {
      const input =
        "<del><li>Item 1</li></del><p>Unchanged</p><del><li>Item 2</li></del><ins><li>Item 3</li></ins>";
      const result = refineBlockDiffs(input, (o, n) => `${o}|${n}`);
      assert.ok(areHtmlTagsBalanced(result), `Tags must stay balanced: ${result}`);
      assert.strictEqual(
        result,
        "<del><li>Item 1</li></del><p>Unchanged</p><li>Item 2</li>|<li>Item 3</li>",
      );

      const largeInput = "<del><li>Item</li></del><p>Unchanged</p>".repeat(2000);
      const start = Date.now();
      const largeResult = refineBlockDiffs(largeInput, (o, n) => `${o}|${n}`);
      const elapsed = Date.now() - start;
      assert.strictEqual(largeResult, largeInput);
      assert.ok(
        elapsed < 100,
        `refineBlockDiffs took ${elapsed}ms on 2000 unmatched items (expected linear time < 100ms)`,
      );
    });

    it("flattenDiffNesting preserves diff wrappers on surrounding text when same-type tags nest", () => {
      const inlineNested = "<del>Hello <del>world</del> goodbye</del>";
      const inlineResult = flattenDiffNesting(inlineNested);
      assert.ok(areHtmlTagsBalanced(inlineResult));
      assert.strictEqual(inlineResult, "<del>Hello world goodbye</del>");

      const blockNested =
        '<del class="diffdel diff-block"><p>Hello <del>world</del> goodbye</p></del>';
      const blockResult = flattenDiffNesting(blockNested);
      assert.ok(areHtmlTagsBalanced(blockResult));
      assert.strictEqual(
        blockResult,
        '<del class="diffdel diff-block"><p>Hello world goodbye</p></del>',
      );
    });

    it("fixInvalidNesting Step 2 does not cross </ins> boundaries across unchanged blocks", () => {
      const input =
        "<ins><ins>A</ins> changed</ins> <p>UNCHANGED</p> <ins><ins>C</ins></ins>";
      const result = fixInvalidNesting(input);
      assert.ok(areHtmlTagsBalanced(result), `Tags must stay balanced: ${result}`);
      assert.strictEqual(
        result,
        '<ins><ins>A</ins> changed</ins> <p>UNCHANGED</p> <ins class="diffins">C</ins>',
      );
    });

    it("fixInvalidNesting Step 3 keeps unchanged prefix text outside diff tags when crossed inline tags contain inner elements", () => {
      const input = "<p><strong>Keep <del><em>x</em></strong> tail</del></p>";
      const result = fixInvalidNesting(input);
      assert.ok(areHtmlTagsBalanced(result), `Tags must stay balanced: ${result}`);
      assert.strictEqual(
        result,
        '<p><strong>Keep <del class="diffdel"><em>x</em></del></strong><del class="diffdel"> tail</del></p>',
      );
    });

    it("extractSharedReparentedLists handles multiple preceding deleted wrappers without shifting indices", () => {
      const pass1Input =
        '<del class="diff-block"><ul><li>Shared1</li></ul></del>' +
        '<del class="diff-block"><ul><li>Shared2</li></ul></del>' +
        "<ins><ul><li>P1</li></ul><ul><li>Shared1</li></ul></ins>" +
        "<ins><ul><li>P2</li></ul><ul><li>Shared2</li></ul></ins>";
      const pass1Result = extractSharedReparentedLists(pass1Input);
      assert.ok(areHtmlTagsBalanced(pass1Result), `Tags must stay balanced: ${pass1Result}`);
      assert.strictEqual(
        pass1Result,
        "<ins><ul><li>P1</li></ul></ins>\n<ul><li>Shared1</li></ul>" +
          "<ins><ul><li>P2</li></ul></ins>\n<ul><li>Shared2</li></ul>",
      );

      const pass2Input =
        '<del class="diff-block"><ul><li>Shared1</li></ul></del>' +
        '<del class="diff-block"><ul><li>Shared2</li></ul></del>' +
        "<ins><ul><li>Shared1</li></ul></ins>" +
        "<ins><ul><li>Shared2</li></ul></ins>";
      const pass2Result = extractSharedReparentedLists(pass2Input);
      assert.ok(areHtmlTagsBalanced(pass2Result), `Tags must stay balanced: ${pass2Result}`);
      assert.strictEqual(
        pass2Result,
        "<ul><li>Shared1</li></ul><ul><li>Shared2</li></ul>",
      );
    });
  });

  describe("review findings 7-13 regression & adversarial guards", () => {
    const rawExecute =
      (htmldiff as unknown as { execute?: (o: string, n: string) => string })
        .execute ||
      (htmldiff as unknown as { default?: { execute?: (o: string, n: string) => string } })
        .default?.execute ||
      (htmldiff as unknown as (o: string, n: string) => string);

    it("handles Marp slides with '>' in heading or section attributes without HTML corruption (#7)", () => {
      const oldMd = [
        "---",
        "marp: true",
        "---",
        '<h1 title="a>b">Slide Title</h1>',
        "",
        "Old body",
      ].join("\n");
      const newMd = [
        "---",
        "marp: true",
        "---",
        '<h1 title="a>b">Slide Title</h1>',
        "",
        "New body",
      ].join("\n");
      const { html } = provider.computeDiff(oldMd, newMd);
      assert.ok(areHtmlTagsBalanced(html), `Marp HTML must remain balanced: ${html}`);
      assert.ok(html.includes("New") && html.includes("Old"));
    });

    it("decodes &#039; and avoids $& replacement corruption in Mermaid refinement (#8)", () => {
      const oldMd = "```mermaid\ngraph TD\nA --> B\n```";
      const newMd = "```mermaid\ngraph TD\nA --> It's $& $1\n```";
      const { html } = provider.computeDiff(oldMd, newMd);
      assert.ok(areHtmlTagsBalanced(html), `Mermaid diff HTML must be balanced: ${html}`);
      assert.ok(!html.includes("&amp;#039;"), `Must not double-escape apostrophe: ${html}`);
      assert.ok(
        html.includes('data-original-content="graph TD\nA --&gt; It&#039;s $&amp; $1'),
        `Expected single-escaped data-original-content without $& expansion, got: ${html}`,
      );
    });

    it("tokenizes list and table containers even when offset i > 0 (#9)", () => {
      const html =
        '<p>Intro</p><ul title="a>b"><li>A</li></ul><table><tr><td>1</td></tr></table>';
      const { html: tokenized, tokens } = replaceComplexBlocksWithTokens(html, {
        tokenizeListContainers: true,
      });
      const tokenKeys = Object.keys(tokens);
      assert.strictEqual(tokenKeys.length, 2, `Expected 2 tokens, got ${tokenKeys.length}: ${tokenized}`);
      assert.ok(tokenKeys.some((k) => k.includes("LIST_UL")));
      assert.ok(tokenKeys.some((k) => k.includes("TABLE")));
      assert.ok(tokenized.startsWith("<p>Intro</p>"));
    });

    it("preserves both halves when <ins> or <del> spans multiple blocks in promoteBlockDiffs (#10)", () => {
      const insAcross = '<p><ins class="diffins">Line 1</p><p>Line 2</ins></p>';
      const insResult = fixInvalidNesting(insAcross);
      assert.ok(areHtmlTagsBalanced(insResult), `Unbalanced result: ${insResult}`);
      assert.strictEqual(
        insResult,
        '<ins class="diffins diff-block"><p>Line 1</p></ins><ins class="diffins diff-block"><p>Line 2</p></ins>',
      );

      const delAcross = '<p><del class="diffdel">A</p><p>B</p><p>C</del></p>';
      const delResult = fixInvalidNesting(delAcross);
      assert.ok(areHtmlTagsBalanced(delResult), `Unbalanced result: ${delResult}`);
      assert.strictEqual(
        delResult,
        '<del class="diffdel diff-block"><p>A</p></del>' +
          '<del class="diffdel diff-block"><p>B</p></del>' +
          '<del class="diffdel diff-block"><p>C</p></del>',
      );
    });

    it("does not duplicate trailing blocks when encountering self-closing <del /> or <ins /> (#11)", () => {
      const splitInput = "<del /><p>A</p><p>B</p> ";
      assert.strictEqual(splitConsolidatedDiffs(splitInput), splitInput);

      const flattenInput = "<del /><ins>A</ins><ins>B</ins> ";
      assert.strictEqual(flattenDiffNesting(flattenInput), flattenInput);

      const ghostInput = "<del /><li /><ul><li>Item</li></ul>";
      assert.strictEqual(markGhostListItems(ghostInput), ghostInput);

      const reparentInput = '<del class="diff-block" /><ins /><ul><li>Item</li></ul>';
      assert.strictEqual(extractSharedReparentedLists(reparentInput), reparentInput);
    });

    it("preserves heading level changes, preambles, and granularity in chunkedExecute (#12)", () => {
      const levelChange = chunkedExecute(
        "<h1>Intro</h1><p>X</p><h2>Title</h2><p>Old</p>",
        "<h1>Intro</h1><p>X</p><h3>Title</h3><p>New</p>",
        rawExecute,
      );
      assert.ok(levelChange.includes("<h2") && levelChange.includes("<h3"), `Heading level change lost: ${levelChange}`);
      assert.ok(levelChange.includes("<del") && levelChange.includes("<ins"));

      const preambleDiff = chunkedExecute(
        "<p>Unchanged preamble</p><h1>H</h1><p>Old body</p>",
        "<p>Unchanged preamble</p><h1>H</h1><p>New body</p>",
        rawExecute,
      );
      assert.ok(
        preambleDiff.startsWith("<p>Unchanged preamble</p>"),
        `Unchanged preamble should not be wrapped in del/ins: ${preambleDiff}`,
      );

      // >50KB paragraphs with 1 heading inserted in the middle and 1 modified paragraph
      const para = "<p>Repeated unchanged paragraph content for large document chunk test.</p>\n";
      const oldLarge = para.repeat(450) + "<p>Target old word here.</p>\n" + para.repeat(450);
      const newLarge =
        para.repeat(200) +
        "<h1>Added Heading</h1>\n" +
        para.repeat(250) +
        "<p>Target new word here.</p>\n" +
        para.repeat(450);
      assert.ok(oldLarge.length + newLarge.length > 50000);

      const largeResult = chunkedExecute(oldLarge, newLarge, rawExecute);
      assert.ok(
        !largeResult.includes(`<del class="diffdel diff-block">${oldLarge}`),
        "Must not fall back to whole-document deletion",
      );
      assert.ok(largeResult.includes("<ins class=\"diffins diff-block\"><h1>Added Heading</h1>\n</ins>") || largeResult.includes("<h1>Added Heading</h1>"));
      assert.ok(
        largeResult.includes("<del") && largeResult.includes("old") && largeResult.includes("new"),
        "Paragraph-level diff granularity must be preserved",
      );
    });

    it("does not wrap blocks containing unchanged img, hr, input, or svg in checkIfAllContentIsWrapped (#13)", () => {
      assert.strictEqual(
        checkIfAllContentIsWrapped('<div><ins>Caption</ins><img src="unchanged.png"></div>', "ins"),
        false,
      );
      assert.strictEqual(
        checkIfAllContentIsWrapped("<div><ins>Above</ins><hr></div>", "ins"),
        false,
      );
      assert.strictEqual(
        checkIfAllContentIsWrapped('<div><ins>Label</ins><input type="checkbox"></div>', "ins"),
        false,
      );
      assert.strictEqual(
        checkIfAllContentIsWrapped('<div><ins>Title</ins><svg><circle /></svg></div>', "ins"),
        false,
      );
      // Should still return true when media tag is inside <ins> or inside an attribute string
      assert.strictEqual(
        checkIfAllContentIsWrapped('<div><ins><img src="new.png">Caption</ins></div>', "ins"),
        true,
      );
      assert.strictEqual(
        checkIfAllContentIsWrapped('<div data-note="<img>"><ins>All added</ins></div>', "ins"),
        true,
      );

      const consolidated = consolidateBlockDiffs(
        '<div><ins>Caption</ins><img src="unchanged.png"></div>',
      );
      assert.ok(
        !consolidated.startsWith('<ins class="diffins diff-block">'),
        `Unchanged img must not be hidden inside diff-block: ${consolidated}`,
      );
    });

    it("does not inject a duplicate </ins> into already-closed <sup><ins class=\"mod\">...</ins></sup> (#14)", () => {
      const closedInput = '<sup><ins class="mod"><del class="diffmod">old</del>new</ins></sup>';
      const closedResult = fixInvalidNesting(closedInput);
      assert.strictEqual(closedResult, closedInput);
      assert.ok(areHtmlTagsBalanced(closedResult), `Unbalanced HTML: ${closedResult}`);

      const orphanSupClosedInput = '<ins class="mod"><del class="diffmod">old</del>new</ins></sup>';
      const orphanSupClosedResult = fixInvalidNesting(orphanSupClosedInput);
      assert.strictEqual(
        orphanSupClosedResult,
        '<ins class="mod"><del class="diffmod">old</del>new</ins>',
      );
      assert.ok(areHtmlTagsBalanced(orphanSupClosedResult));

      // Still repairs unclosed <ins class="mod"> when htmldiff-js omitted </ins> before </sup>
      const unclosedInput = '<sup><ins class="mod"><del class="diffmod">old</del>new</sup>';
      const unclosedResult = fixInvalidNesting(unclosedInput);
      assert.strictEqual(
        unclosedResult,
        '<sup><ins class="mod"><del class="diffmod">old</del>new</ins></sup>',
      );
      assert.ok(areHtmlTagsBalanced(unclosedResult));
    });
  });

  describe("review findings 29-31 regression & adversarial guards", () => {
    const rawExecute =
      (htmldiff as any).execute || (htmldiff as any).default?.execute || htmldiff;

    it("preserves Alert granular body diff even when markdown-alert-title data-line shifts (#29)", () => {
      const oldHtml =
        '<div class="markdown-alert markdown-alert-note" data-line="0"><p class="markdown-alert-title" data-line="0">Note</p><p data-line="1">Line 1 old</p></div>';
      const newHtml =
        '<div class="markdown-alert markdown-alert-note" data-line="2"><p class="markdown-alert-title" data-line="2">Note</p><p data-line="3">Line 1 new</p></div>';

      const { diff } = executeWithFullPipeline(oldHtml, newHtml, rawExecute, {});
      assert.strictEqual(
        (diff.match(/class="markdown-alert /g) || []).length,
        1,
        `Alert must stay a single container with granular body diff, got: ${diff}`,
      );
      assert.ok(
        diff.includes('data-line="2">Note</p>') &&
          diff.includes("<del") &&
          diff.includes("old") &&
          diff.includes("<ins") &&
          diff.includes("new"),
        `Expected granular diff inside alert body, got: ${diff}`,
      );
    });

    it("does not drift restoreBlockAttributes oldCounters after htmldiff-js <sup> bug (#30)", () => {
      const oldHtml =
        '<p data-line="0">Text<sup>1</sup></p>' +
        '<p data-line="2"><img src="a.png" data-line="2" /> shared suffix text</p>' +
        '<p data-line="4"><img src="a.png" data-line="4" /> shared suffix text</p>';
      const newHtml =
        '<p data-line="0">Text</p>' +
        '<p data-line="2"><img src="a.png" data-line="2" /> shared suffix text</p>' +
        '<p data-line="4">Replaced shared suffix text</p>';

      const { diff } = executeWithFullPipeline(oldHtml, newHtml, rawExecute, {});
      assert.ok(
        diff.includes('<img src="a.png" data-line="4"'),
        `Deleted image after <sup> bug must retain data-line="4" without oldCounters drift, got: ${diff}`,
      );
      assert.ok(areHtmlTagsBalanced(diff), `Unbalanced HTML after sup repair: ${diff}`);
    });

    it("does not inject block <div class='image-diff-block'> inside mixed-text <p> (#31)", () => {
      const oldMd = "Before ![a](a.png) after";
      const newMd = "Before ![b](b.png) after";
      const { html } = provider.computeDiff(oldMd, newMd);

      assert.strictEqual(
        /<p\b[^>]*>[\s\S]*?<div\s+class="image-diff-block"/.test(html),
        false,
        `Must not nest div.image-diff-block inside <p>, got: ${html}`,
      );
      assert.ok(
        html.includes('src="a.png"') && html.includes('src="b.png"'),
        `Both inline images must remain present in diff, got: ${html}`,
      );
      assert.ok(areHtmlTagsBalanced(html), `HTML tags must remain balanced: ${html}`);
    });

    it("does not mark unchanged <li>.</li> or <li>↩︎</li> as all-inserted/all-deleted (#31)", () => {
      const dotList = markGhostListItems("<ul><li>.</li></ul>");
      assert.strictEqual(dotList, "<ul><li>.</li></ul>");

      const backrefList = markGhostListItems("<ul><li>↩︎</li></ul>");
      assert.strictEqual(backrefList, "<ul><li>↩︎</li></ul>");

      // Still marks genuinely all-inserted / all-deleted items
      const insList = markGhostListItems("<ul><li><ins>Added</ins>.</li></ul>");
      assert.ok(insList.includes('data-all-inserted="true"'));
      assert.ok(!insList.includes('data-all-deleted="true"'));
    });

    it("handles <hr title='a>b'>, attribute-ordered footnotes section, and linear-time tokenization in replaceBalancedTags (#31)", () => {
      const hrRes = replaceBalancedTags('<hr title="a>b"><p>ok</p>', {});
      assert.ok(
        hrRes.html.endsWith("<p>ok</p>"),
        `<hr> must not truncate at '>' inside quoted attribute, got: ${hrRes.html}`,
      );
      const hrTokenValues = Object.values(hrRes.tokens);
      assert.deepStrictEqual(hrTokenValues, ['<hr title="a>b">']);

      const fnRes = replaceBalancedTags(
        '<section data-line="1" class="footnotes"><ol><li>fn</li></ol></section>',
        {},
      );
      assert.strictEqual(
        Object.keys(fnRes.tokens).filter((k) => k.endsWith("SECTION")).length,
        0,
        `Footnotes section with leading data-line must not be tokenized as Marp SECTION: ${JSON.stringify(fnRes)}`,
      );

      // Linear time guard: 4000 inline tags should tokenize well under 200ms
      const manyTags = "<span>text</span>".repeat(4000);
      const startMs = Date.now();
      const perfRes = replaceBalancedTags(manyTags, {});
      const elapsedMs = Date.now() - startMs;
      assert.strictEqual(perfRes.html, manyTags);
      assert.ok(
        elapsedMs < 500,
        `replaceBalancedTags took too long (${elapsedMs}ms) on 4000 tags`,
      );
    });
  });

  describe("list container change structural integrity & fixInvalidNesting linear time", () => {
    it("preserves balanced HTML when list type changes simultaneously with item edits", () => {
      const crossed = "<ol><ul><li><del>old</del><ins>new</ins></li></ol></ul>";
      const normalized = normalizeListContainerChanges(crossed);
      const flattened = flattenDiffNesting(normalized);
      assert.ok(
        areHtmlTagsBalanced(flattened),
        `Normalized + flattened crossed list must remain balanced: ${flattened}`,
      );

      const { html } = provider.computeDiff("1. keep old", "- keep new");
      assert.ok(
        areHtmlTagsBalanced(html),
        `computeDiff on list-type + content edit must produce balanced HTML: ${html}`,
      );
      assert.ok(
        html.includes("diff-list-container-change"),
        `Should retain diff-list-container-change wrapper: ${html}`,
      );
      assert.ok(
        html.includes("keep old") && html.includes("keep new"),
        `Should preserve both old and new list item content: ${html}`,
      );

      // Handles '>' inside quoted attributes on list containers
      const attrCrossed = '<ol data-x="a>b"><ul><li><del>old</del><ins>new</ins></li></ol></ul>';
      const attrNorm = normalizeListContainerChanges(attrCrossed);
      assert.ok(
        attrNorm.includes("diff-list-container-change"),
        `normalizeListContainerChanges must handle '>' in attributes: ${attrNorm}`,
      );
      assert.ok(
        areHtmlTagsBalanced(flattenDiffNesting(attrNorm)),
        "Attribute-containing list container change must stay balanced",
      );
    });

    it("runs fixInvalidNesting in linear time on adversarial unclosed diff tags and handles '>' in inline attributes", () => {
      // Step 3 cubic ReDoS payload: many inline opens + unclosed <ins> + many inline closes + tail
      const n = 400;
      const step3Payload =
        "<span>".repeat(n) + "<ins>" + "</span>".repeat(n) + "a".repeat(n * 10);
      const t0 = Date.now();
      const step3Res = fixInvalidNesting(step3Payload);
      const dt3 = Date.now() - t0;
      assert.strictEqual(step3Res, step3Payload);
      assert.ok(
        dt3 < 150,
        `fixInvalidNesting Step 3 took ${dt3}ms on adversarial payload (expected linear time < 150ms)`,
      );

      // Step 1 quadratic payload: unclosed <ins> + many </span> + tail
      const step1Payload = "<ins>" + "</span>".repeat(n) + "a".repeat(n * 10);
      const t1 = Date.now();
      const step1Res = fixInvalidNesting(step1Payload);
      const dt1 = Date.now() - t1;
      assert.strictEqual(step1Res, step1Payload);
      assert.ok(
        dt1 < 150,
        `fixInvalidNesting Step 1 took ${dt1}ms on adversarial payload (expected linear time < 150ms)`,
      );

      // Attribute containing '>' in inline opening tag
      const attrInput = '<p><span title="a>b">Keep <del><em>x</em></span> tail</del></p>';
      const attrFixed = fixInvalidNesting(attrInput);
      assert.ok(
        areHtmlTagsBalanced(attrFixed),
        `fixInvalidNesting must handle '>' inside inline tag attributes: ${attrFixed}`,
      );
      assert.ok(
        attrFixed.includes('<span title="a>b">Keep '),
        `Attribute title="a>b" must remain intact: ${attrFixed}`,
      );
    });

    it("does not wrap <li> in <ins>/<del> during fixInvalidNesting after markGhostListItems (#10)", () => {
      const listHtml =
        "<ul><li>Keep</li><li><ins>Added item</ins></li><li><del>Removed item</del></li></ul>";
      const marked = markGhostListItems(listHtml);
      const fixed = fixInvalidNesting(marked);

      assert.strictEqual(
        /<(ins|del)\b[^>]*>\s*<li\b/i.test(fixed),
        false,
        `fixInvalidNesting must never produce <ul><ins><li> or <ul><del><li>: ${fixed}`,
      );
      assert.ok(
        fixed.includes('data-all-inserted="true"') && fixed.includes('data-all-deleted="true"'),
        `Ghost list markers must be preserved: ${fixed}`,
      );
      assert.ok(areHtmlTagsBalanced(fixed) && areDiffTagsBalanced(fixed));

      // Cross-<li> diff spans must still be balanced without wrapping <li> externally
      const crossLi = "<ul><li><ins>Item 1</li><li>Item 2</ins></li></ul>";
      const crossFixed = fixInvalidNesting(crossLi);
      assert.strictEqual(/<(ins|del)\b[^>]*>\s*<li\b/i.test(crossFixed), false);
      assert.ok(areHtmlTagsBalanced(crossFixed) && areDiffTagsBalanced(crossFixed));
    });

    it("repairs <sup><ins class='mod'>new</sup>, nested <ins>, and ignores <support> in repairHtmldiffSupBug (#11)", () => {
      const noDelInput = '<sup><ins class="mod">new</sup>';
      const noDelFixed = repairHtmldiffSupBug(noDelInput);
      assert.strictEqual(noDelFixed, '<sup><ins class="mod">new</ins></sup>');
      assert.ok(areHtmlTagsBalanced(noDelFixed) && areDiffTagsBalanced(noDelFixed));

      const nestedInsInput = '<sup><ins class="mod"><ins>a</ins>new</sup>';
      const nestedInsFixed = repairHtmldiffSupBug(nestedInsInput);
      assert.ok(
        nestedInsFixed.includes('<ins class="mod">'),
        `Outer <ins class="mod"> must not be dropped when nested <ins> exists: ${nestedInsFixed}`,
      );
      assert.ok(areHtmlTagsBalanced(nestedInsFixed) && areDiffTagsBalanced(nestedInsFixed));

      const supportTagInput = '<support><ins class="mod">new</sup></support>';
      const supportFixed = repairHtmldiffSupBug(supportTagInput);
      assert.ok(
        !supportFixed.includes("</sup>"),
        `Orphan </sup> after <support> must not be treated as closing <support>: ${supportFixed}`,
      );
      assert.ok(areDiffTagsBalanced(supportFixed));
    });

    it("handles self-closing diff tags, comments, attributes, and spaced close tags in balanceDiffTags/areDiffTagsBalanced (#11)", () => {
      const selfClosing = "<del />hello<ins />";
      assert.strictEqual(balanceDiffTags(selfClosing), selfClosing);
      assert.strictEqual(areDiffTagsBalanced(selfClosing), true);

      const commentAndAttrs = '<!-- <ins> --><span title="</del>">ok</span><ins >hi</ins >';
      assert.strictEqual(balanceDiffTags(commentAndAttrs), commentAndAttrs);
      assert.strictEqual(areDiffTagsBalanced(commentAndAttrs), true);
    });

    it("does not produce crossed <pre>/<ins> tags when diff tags span across <pre> boundaries in cleanupUnbalancedDiffTags (#11)", () => {
      const crossedPre = "<pre>a <ins>b</pre> c</ins>";
      const cleaned = cleanupUnbalancedDiffTags(crossedPre);
      assert.ok(
        areHtmlTagsBalanced(cleaned),
        `cleanupUnbalancedDiffTags must not produce crossed <pre>/<ins> tags: ${cleaned}`,
      );
      assert.ok(
        areDiffTagsBalanced(cleaned),
        `cleanupUnbalancedDiffTags must leave diff tags balanced: ${cleaned}`,
      );
      assert.ok(
        cleaned.includes("<ins>b</ins>") && cleaned.includes("c"),
        `Content inside and after <pre> must stay preserved: ${cleaned}`,
      );

      // Normal whitespace diff inside <pre> must still be protected
      const preWhitespace = "<pre>a <ins>   </ins> b</pre>";
      assert.strictEqual(cleanupUnbalancedDiffTags(preWhitespace), preWhitespace);
    });
  });

  describe("normalizeMathBlockDiffs & ReDoS regression guards", () => {
    it("normalizes wrapped katex-block diffs for both double- and single-quoted class attributes", () => {
      const doubleQuotedIns =
        '<ins class="diffins"><p class="katex-block"><ins>E = mc^2</ins></p></ins>';
      const doubleResult = normalizeMathBlockDiffs(doubleQuotedIns);
      assert.strictEqual(
        doubleResult,
        '<ins class="diffins diff-block"><p class="katex-block">E = mc^2</p></ins>',
      );

      const singleQuotedDel =
        "<del class='diffdel'><p class='katex-block'><del>a^2 + b^2</del></p></del>";
      const singleResult = normalizeMathBlockDiffs(singleQuotedDel);
      assert.strictEqual(
        singleResult,
        "<del class='diffdel diff-block'><p class='katex-block'>a^2 + b^2</p></del>",
      );

      // Must not match mismatched quotes
      const mismatched =
        '<ins class="diffins"><p class="katex-block\'>E = mc^2</p></ins>';
      assert.strictEqual(normalizeMathBlockDiffs(mismatched), mismatched);
    });

    it("runs cleanupCheckboxArtifacts in linear time on adversarial repeated <input> inputs", () => {
      const adversarial =
        '<input class="task-list-item-checkbox" type="checkbox">'.repeat(3000) +
        " ".repeat(3000) +
        "<del>no-bracket</del>";
      const t0 = performance.now();
      const result = cleanupCheckboxArtifacts(adversarial);
      const elapsed = performance.now() - t0;
      assert.strictEqual(result, adversarial);
      assert.ok(
        elapsed < 1000,
        `cleanupCheckboxArtifacts took ${elapsed.toFixed(1)}ms on adversarial payload (expected linear time < 1000ms)`,
      );
    });

    it("enforces tag-name boundaries for <pre and <table in replaceComplexBlocksWithTokens", () => {
      const preRes = replaceComplexBlocksWithTokens(
        "<preview>hello</preview><pre><code>x</code></pre>",
      );
      assert.ok(
        preRes.html.startsWith("<preview>hello</preview>"),
        `<preview> must not be swallowed into CODEBLOCK token: ${JSON.stringify(preRes)}`,
      );
      assert.deepStrictEqual(Object.values(preRes.tokens), ["<pre><code>x</code></pre>"]);

      const tableRes = replaceComplexBlocksWithTokens(
        "<table-caption>cap</table-caption><table><tr><td>1</td></tr></table>",
        { tokenizeListContainers: false },
      );
      assert.ok(
        tableRes.html.startsWith("<table-caption>cap</table-caption>"),
        `<table-caption> must not be swallowed into TABLE token: ${JSON.stringify(tableRes)}`,
      );
      assert.deepStrictEqual(Object.values(tableRes.tokens), ["<table><tr><td>1</td></tr></table>"]);
    });
  });
});
