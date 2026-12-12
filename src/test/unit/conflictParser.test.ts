import * as assert from "assert";
import { MarkdownDiffProvider } from "../../markdownDiff";
import {
  parseConflictBlocks,
  reconstructDocument,
  renderConflictBlocks,
  getConflictResolverShellHtml,
} from "../../markdown/conflictParser";

describe("Conflict Parser", () => {
  it("should parse normal document without conflict markers as single common block", () => {
    const text = "Hello World\nThis is normal text.";
    const blocks = parseConflictBlocks(text);
    assert.strictEqual(blocks.length, 1);
    assert.strictEqual(blocks[0].type, "common");
    if (blocks[0].type === "common") {
      assert.strictEqual(blocks[0].text, text);
    }
  });

  it("should parse document with single conflict marker into common and conflict blocks", () => {
    const text = `Line 1
<<<<<<< HEAD
Mine content
=======
Theirs content
>>>>>>> feature
Line 2`;

    const blocks = parseConflictBlocks(text);
    assert.strictEqual(blocks.length, 3);
    assert.strictEqual(blocks[0].type, "common");
    assert.strictEqual(blocks[1].type, "conflict");
    assert.strictEqual(blocks[2].type, "common");

    if (blocks[1].type === "conflict") {
      assert.strictEqual(blocks[1].mine, "Mine content");
      assert.strictEqual(blocks[1].theirs, "Theirs content");
      assert.strictEqual(blocks[1].mineLabel, "HEAD");
      assert.strictEqual(blocks[1].theirsLabel, "feature");
    }
  });

  it("should reconstruct document correctly when choices are made", () => {
    const text = `Line 1
<<<<<<< HEAD
Mine content
=======
Theirs content
>>>>>>> feature
Line 2`;

    const blocks = parseConflictBlocks(text);
    if (blocks[1].type === "conflict") {
      blocks[1].choice = "mine";
    }

    const reconstructedMine = reconstructDocument(blocks);
    assert.strictEqual(reconstructedMine, "Line 1\nMine content\nLine 2");

    if (blocks[1].type === "conflict") {
      blocks[1].choice = "theirs";
    }
    const reconstructedTheirs = reconstructDocument(blocks);
    assert.strictEqual(reconstructedTheirs, "Line 1\nTheirs content\nLine 2");
  });

  it("should reconstruct document without extraneous blank lines when choosing empty deletion side", () => {
    const text = `Line 1
<<<<<<< HEAD
=======
Incoming addition
>>>>>>> feature
Line 2`;

    const blocks = parseConflictBlocks(text);
    if (blocks[1].type === "conflict") {
      blocks[1].choice = "mine"; // mine is empty (deletion)
    }

    const reconstructed = reconstructDocument(blocks);
    assert.strictEqual(reconstructed, "Line 1\nLine 2");
  });

  it("should parse conflict markers inside code blocks", () => {
    const text = `\`\`\`typescript
<<<<<<< HEAD
const x = 1;
=======
const x = 2;
>>>>>>> main
\`\`\``;

    const blocks = parseConflictBlocks(text);
    assert.strictEqual(blocks.length, 3);
    assert.strictEqual(blocks[0].type, "common");
    assert.strictEqual(blocks[1].type, "conflict");
    assert.strictEqual(blocks[2].type, "common");
    if (blocks[1].type === "conflict") {
      assert.strictEqual(blocks[1].mine, "const x = 1;");
      assert.strictEqual(blocks[1].theirs, "const x = 2;");
    }
  });

  it("should support diff3 conflict marker format with base section", () => {
    const text = `<<<<<<< HEAD
Mine content
||||||| merged common ancestors
Base content
=======
Theirs content
>>>>>>> branch`;

    const blocks = parseConflictBlocks(text);
    assert.strictEqual(blocks.length, 1);
    assert.strictEqual(blocks[0].type, "conflict");
    if (blocks[0].type === "conflict") {
      assert.strictEqual(blocks[0].mine, "Mine content");
      assert.strictEqual(blocks[0].base, "Base content");
      assert.strictEqual(blocks[0].theirs, "Theirs content");
    }
  });

  it("should safely rescue unclosed conflict marker at EOF", () => {
    const text = `Start
<<<<<<< HEAD
Unclosed mine content`;

    const blocks = parseConflictBlocks(text);
    assert.strictEqual(blocks.length, 2);
    assert.strictEqual(blocks[0].type, "common");
    assert.strictEqual(blocks[1].type, "common");
    assert.ok(blocks[1].text.includes("Unclosed mine content"));
  });

  it("should render conflict buttons with data attributes and no inline onclick handlers", () => {
    const text = `<<<<<<< HEAD
Mine content
=======
Theirs content
>>>>>>> feature`;
    const blocks = parseConflictBlocks(text);

    const html = renderConflictBlocks(blocks);

    // Verify buttons have .btn-resolve and data attributes
    assert.strictEqual(blocks[0].type, "conflict");
    const blockId = blocks[0].type === "conflict" ? blocks[0].id : "";
    assert.ok(blockId.startsWith("conflict-"), `Expected conflict-* ID, got: ${blockId}`);
    assert.ok(html.includes('class="btn-resolve"'), "Buttons should have btn-resolve class");
    assert.ok(html.includes(`data-block-id="${blockId}"`), "Buttons should have data-block-id attribute");
    assert.ok(html.includes('data-choice="mine"'), "Accept Mine button should have data-choice='mine'");
    assert.ok(html.includes('data-choice="theirs"'), "Accept Theirs button should have data-choice='theirs'");
    assert.ok(html.includes('data-choice="both"'), "Accept Both button should have data-choice='both'");

    // Crucial: Ensure NO inline onclick attributes are generated (blocked by CSP)
    assert.strictEqual(html.includes("onclick="), false, "HTML must not contain inline onclick attributes");
  });

  it("should not lose data when encountering consecutive conflict start markers without closure", () => {
    const text = `Line A
<<<<<<< HEAD
Important Line 1
<<<<<<< SUB
Important Line 2
=======
Incoming addition
>>>>>>> branch
Line B`;

    const blocks = parseConflictBlocks(text);
    assert.strictEqual(blocks.length, 4);
    assert.strictEqual(blocks[0].type, "common");
    assert.strictEqual(blocks[0].text, "Line A");

    assert.strictEqual(blocks[1].type, "common");
    assert.ok(blocks[1].text.includes("Important Line 1"), "First unclosed block content must be preserved in rescued common block");
    assert.ok(blocks[1].text.includes("<<<<<<< HEAD"));

    assert.strictEqual(blocks[2].type, "conflict");
    if (blocks[2].type === "conflict") {
      assert.strictEqual(blocks[2].mine, "Important Line 2");
      assert.strictEqual(blocks[2].theirs, "Incoming addition");
      assert.strictEqual(blocks[2].mineLabel, "SUB");
      assert.strictEqual(blocks[2].theirsLabel, "branch");
    }

    assert.strictEqual(blocks[3].type, "common");
    assert.strictEqual(blocks[3].text, "Line B");

    // Verify reconstruction retains all text
    const reconstructed = reconstructDocument(blocks);
    assert.ok(reconstructed.includes("Important Line 1"));
    assert.ok(reconstructed.includes("Important Line 2"));
  });

  it("should treat out-of-order base markers after separator as normal content without corruption", () => {
    const text = `<<<<<<< HEAD
Mine
=======
Theirs line 1
||||||| rogue marker
Theirs line 2
>>>>>>> feature`;

    const blocks = parseConflictBlocks(text);
    assert.strictEqual(blocks.length, 1);
    assert.strictEqual(blocks[0].type, "conflict");
    if (blocks[0].type === "conflict") {
      assert.strictEqual(blocks[0].mine, "Mine");
      assert.strictEqual(
        blocks[0].theirs,
        "Theirs line 1\n||||||| rogue marker\nTheirs line 2",
      );
    }
  });

  it("should generate shell HTML with CSP nonce and event delegation for .btn-resolve", () => {
    const nonce = "test-nonce-12345";

    const shellHtml = getConflictResolverShellHtml(nonce);

    assert.ok(shellHtml.includes(`script-src 'nonce-${nonce}'`), "Shell HTML should include CSP nonce");
    assert.ok(shellHtml.includes(".btn-resolve"), "Shell HTML script should delegate clicks on .btn-resolve");
    assert.ok(shellHtml.includes("resolveConflict"), "Shell HTML should define resolveConflict function");
  });

  it("should preserve intentional blank lines when choosing conflict side", () => {
    const text = `before\n<<<<<<< HEAD\n\n=======\nfoo\n>>>>>>> incoming\nafter`;
    const blocks = parseConflictBlocks(text);
    assert.strictEqual(blocks.length, 3);
    if (blocks[1].type === "conflict") {
      blocks[1].choice = "mine";
    }
    const reconstructed = reconstructDocument(blocks);
    assert.strictEqual(reconstructed, "before\n\nafter");
  });

  it("should render async plugins when passed a ready MarkdownDiffProvider (H-4)", async () => {
    const text = `<<<<<<< HEAD\n==highlighted== :smile:\n=======\n==updated== :rocket:\n>>>>>>> branch`;
    const blocks = parseConflictBlocks(text);
    const provider = new MarkdownDiffProvider();
    await provider.waitForReady();

    const html = renderConflictBlocks(blocks, provider);
    assert.ok(html.includes("<mark>"), "Async markdown-it-mark plugin should be active");
    assert.ok(html.includes("😄") || html.includes("🚀"), "Async markdown-it-emoji plugin should be active");
  });

  it("should not split conflict when mine contains a Setext H1 heading underline ========= (H-8)", () => {
    const text = [
      "<<<<<<< HEAD",
      "Heading Title",
      "=============",
      "Mine body",
      "=======",
      "Theirs body",
      ">>>>>>> branch",
    ].join("\n");

    const blocks = parseConflictBlocks(text);
    assert.strictEqual(blocks.length, 1);
    assert.strictEqual(blocks[0].type, "conflict");
    if (blocks[0].type === "conflict") {
      assert.strictEqual(blocks[0].mine, "Heading Title\n=============\nMine body");
      assert.strictEqual(blocks[0].theirs, "Theirs body");
    }
  });

  it("should preserve empty diff3 base section and baseLabel in reconstructDocument and unclosed rescue (H-8)", () => {
    const text = [
      "<<<<<<< HEAD",
      "Mine",
      "||||||| common-base",
      "=======",
      "Theirs",
      ">>>>>>> feature",
    ].join("\n");

    const blocks = parseConflictBlocks(text);
    assert.strictEqual(blocks.length, 1);
    assert.strictEqual(blocks[0].type, "conflict");
    if (blocks[0].type === "conflict") {
      assert.strictEqual(blocks[0].base, "");
      assert.strictEqual(blocks[0].baseLabel, "common-base");
    }
    const reconstructed = reconstructDocument(blocks);
    assert.strictEqual(reconstructed, text);

    const unclosedText = [
      "<<<<<<< HEAD",
      "Mine",
      "||||||| common-base",
    ].join("\n");
    const rescuedBlocks = parseConflictBlocks(unclosedText);
    assert.strictEqual(rescuedBlocks.length, 1);
    assert.strictEqual(rescuedBlocks[0].type, "common");
    if (rescuedBlocks[0].type === "common") {
      assert.strictEqual(rescuedBlocks[0].text, unclosedText);
    }
  });

  it("should keep second conflict ID stable after resolving the first conflict", () => {
    const text = [
      "<<<<<<< HEAD",
      "First mine",
      "=======",
      "First theirs",
      ">>>>>>> branch",
      "Middle",
      "<<<<<<< HEAD",
      "Second mine",
      "=======",
      "Second theirs",
      ">>>>>>> branch",
    ].join("\n");

    const initialBlocks = parseConflictBlocks(text);
    const conflicts = initialBlocks.filter((b) => b.type === "conflict");
    assert.strictEqual(conflicts.length, 2);
    const firstId = conflicts[0].id;
    const secondId = conflicts[1].id;
    assert.notStrictEqual(firstId, secondId);

    conflicts[0].choice = "mine";
    const afterFirstResolved = reconstructDocument(initialBlocks);
    const remainingBlocks = parseConflictBlocks(afterFirstResolved);
    const remainingConflicts = remainingBlocks.filter((b) => b.type === "conflict");

    assert.strictEqual(remainingConflicts.length, 1);
    assert.strictEqual(
      remainingConflicts[0].id,
      secondId,
      "Remaining conflict must retain its original stable ID",
    );
    assert.strictEqual(
      remainingConflicts.find((b) => b.id === firstId),
      undefined,
      "Stale click on resolved conflict ID must not match the remaining conflict",
    );
  });

  it("should allow images via img-src in Conflict Resolver CSP", () => {
    const shellDefault = getConflictResolverShellHtml("nonce-abc");
    assert.ok(
      shellDefault.includes("img-src https: data:;"),
      `Expected img-src directive in CSP, got: ${shellDefault}`,
    );

    const shellWithCspSource = getConflictResolverShellHtml(
      "nonce-abc",
      "https://file+.vscode-resource.vscode-cdn.net",
    );
    assert.ok(
      shellWithCspSource.includes(
        "img-src https://file+.vscode-resource.vscode-cdn.net https: data:;",
      ),
      `Expected cspSource in img-src directive, got: ${shellWithCspSource}`,
    );
  });

  it("should rescue malformed conflict block missing ======= separator as common text", () => {
    const text = [
      "Before",
      "<<<<<<< HEAD",
      "Some content without separator",
      ">>>>>>> branch",
      "After",
    ].join("\n");

    const blocks = parseConflictBlocks(text);
    const conflicts = blocks.filter((b) => b.type === "conflict");
    assert.strictEqual(conflicts.length, 0, "Malformed block without ======= must not become a conflict");
    assert.strictEqual(reconstructDocument(blocks), text);
  });

  it("should preserve bare conflict markers without injecting synthetic labels on unresolved blocks", () => {
    const text = [
      "<<<<<<<",
      "Mine A",
      "=======",
      "Theirs A",
      ">>>>>>>",
      "Middle",
      "<<<<<<<",
      "Mine B",
      "=======",
      "Theirs B",
      ">>>>>>>",
    ].join("\n");

    const blocks = parseConflictBlocks(text);
    const conflicts = blocks.filter((b) => b.type === "conflict");
    assert.strictEqual(conflicts.length, 2);
    conflicts[0].choice = "mine";

    const reconstructed = reconstructDocument(blocks);
    assert.strictEqual(
      reconstructed,
      ["Mine A", "Middle", "<<<<<<<", "Mine B", "=======", "Theirs B", ">>>>>>>"].join("\n"),
    );

    const rendered = renderConflictBlocks(blocks);
    assert.ok(rendered.includes("Current (Mine)"), "Render should still display fallback mine label");
    assert.ok(rendered.includes("Incoming (Theirs)"), "Render should still display fallback theirs label");
  });

  it("should preserve CRLF line endings when reconstructing documents", () => {
    const text = [
      "Line 1",
      "<<<<<<< HEAD",
      "Mine",
      "=======",
      "Theirs",
      ">>>>>>> branch",
      "Line 2",
    ].join("\r\n");

    const blocks = parseConflictBlocks(text);
    assert.strictEqual(reconstructDocument(blocks), text);

    const conflict = blocks.find((b) => b.type === "conflict");
    assert.ok(conflict && conflict.type === "conflict");
    conflict.choice = "theirs";
    assert.strictEqual(reconstructDocument(blocks), "Line 1\r\nTheirs\r\nLine 2");
  });

  it("should include diff highlight CSS rules for ins and del in Conflict Resolver shell HTML", () => {
    const shellHtml = getConflictResolverShellHtml("nonce-style-check");
    assert.ok(shellHtml.includes(".conflict-diff-preview ins"), "Shell HTML should style inserted diff preview elements");
    assert.ok(shellHtml.includes(".conflict-diff-preview del"), "Shell HTML should style deleted diff preview elements");
  });

  it("should resolve relative image paths in common and conflict blocks when imageResolver is provided", async () => {
    const provider = new MarkdownDiffProvider();
    await provider.waitForReady();
    const doc = [
      "![common](./common.png)",
      "<<<<<<< HEAD",
      "![mine](./mine.png)",
      "=======",
      "![theirs](./theirs.png)",
      ">>>>>>> feature",
    ].join("\n");

    const blocks = parseConflictBlocks(doc);
    const html = renderConflictBlocks(
      blocks,
      provider,
      (src) => `https://webview.test/${src.replace(/^\.\//, "")}`,
    );

    assert.ok(html.includes('src="https://webview.test/common.png"'), html);
    assert.ok(html.includes('src="https://webview.test/mine.png"'), html);
    assert.ok(html.includes('src="https://webview.test/theirs.png"'), html);
  });

  it("should render diff3 base section with escaped label when base is present", async () => {
    const provider = new MarkdownDiffProvider();
    await provider.waitForReady();
    const doc = [
      "<<<<<<< HEAD",
      "Mine version",
      "||||||| base <v1>",
      "Original ancestor text",
      "=======",
      "Theirs version",
      ">>>>>>> feature",
    ].join("\n");

    const blocks = parseConflictBlocks(doc);
    const html = renderConflictBlocks(blocks, provider);

    assert.ok(html.includes('class="side-pane side-base"'), html);
    assert.ok(html.includes("Base (base &lt;v1&gt;)"), html);
    assert.ok(html.includes("Original ancestor text"), html);
  });

  it("should omit base pane for standard two-way conflicts", async () => {
    const provider = new MarkdownDiffProvider();
    await provider.waitForReady();
    const doc = [
      "<<<<<<< HEAD",
      "Mine version",
      "=======",
      "Theirs version",
      ">>>>>>> feature",
    ].join("\n");

    const blocks = parseConflictBlocks(doc);
    const html = renderConflictBlocks(blocks, provider);

    assert.strictEqual(html.includes('class="side-pane side-base"'), false, html);
  });
});
