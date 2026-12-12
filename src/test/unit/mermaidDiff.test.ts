import * as assert from "assert";
import {
  computeMermaidDiff,
  computeMermaidDiffPair,
  parseMermaidNodes,
  parseMermaidEdges,
  isFlowchartMermaid,
  stripMermaidComment,
  stripMermaidEdgeLabels,
  MERMAID_DIFF_PALETTES,
} from "../../markdown/mermaidDiff";
import { getWebviewContent } from "../../markdown/webviewTemplate";
import { MarkdownDiffProvider } from "../../markdownDiff";

describe("Mermaid Semantic Diff", () => {
  it("should parse nodes correctly", () => {
    const code = `
      graph TD
        A["Start"] --> B(Process)
        C((End))
    `;
    const nodes = parseMermaidNodes(code);
    assert.strictEqual(nodes.size, 3);
    assert.strictEqual(nodes.get("A")?.label, "Start");
    assert.strictEqual(nodes.get("B")?.label, "Process");
    assert.strictEqual(nodes.get("C")?.label, "End");
  });

  it("should parse edges correctly", () => {
    const code = `
      graph TD
        A --> B
        B --> C
    `;
    const edges = parseMermaidEdges(code);
    assert.strictEqual(edges.length, 2);
    assert.strictEqual(edges[0].from, "A");
    assert.strictEqual(edges[0].to, "B");
    assert.strictEqual(edges[1].from, "B");
    assert.strictEqual(edges[1].to, "C");
  });

  it("should inject inserted node styles when node is added", () => {
    const oldCode = `
      graph TD
        A --> B
    `;
    const newCode = `
      graph TD
        A --> B
        B --> C["New Node"]
    `;
    const { newMermaid } = computeMermaidDiffPair(oldCode, newCode);
    assert.ok(newMermaid.includes("style C fill:#132a1c"), "Should style node C as inserted");
    assert.ok(newMermaid.includes("linkStyle 1 stroke:#22c55e"), "Should style edge 1 as inserted link");
  });

  it("should inject ghost definition and deleted node style when node is removed", () => {
    const oldCode = `
      graph TD
        A --> B
        B --> C["Old Node"]
    `;
    const newCode = `
      graph TD
        A --> B
    `;
    const { oldMermaid } = computeMermaidDiffPair(oldCode, newCode);
    assert.ok(oldMermaid.includes("style C fill:#2c1214"), "Should style node C as deleted in oldMermaid");
    assert.ok(oldMermaid.includes("linkStyle 1 stroke:#ef4444"), "Should style deleted link in oldMermaid");
  });

  it("should highlight modified node when node label changes", () => {
    const oldCode = `
      graph TD
        A["Original Step"] --> B
    `;
    const newCode = `
      graph TD
        A["Updated Step"] --> B
    `;
    const { oldMermaid, newMermaid } = computeMermaidDiffPair(oldCode, newCode);
    assert.ok(oldMermaid.includes("style A fill:#2e2305"), "Should style node A as modified in oldMermaid");
    assert.ok(newMermaid.includes("style A fill:#2e2305"), "Should style node A as modified in newMermaid");
  });

  it("should not treat edge labels as node identifiers", () => {
    const code = `
      graph TD
        A --> B
        B -- Yes --> C
        B -- No --> D
    `;
    const nodes = parseMermaidNodes(code);
    assert.strictEqual(nodes.size, 4, "Should only detect A, B, C, D as nodes");
    assert.ok(nodes.has("A"));
    assert.ok(nodes.has("B"));
    assert.ok(nodes.has("C"));
    assert.ok(nodes.has("D"));
    assert.ok(!nodes.has("Yes"), "Yes should not be treated as a node");
    assert.ok(!nodes.has("No"), "No should not be treated as a node");
  });

  it("should skip style injection for non-flowchart diagrams (e.g. sequenceDiagram)", () => {
    const oldCode = `
      sequenceDiagram
        Alice->>Bob: Hello Bob
    `;
    const newCode = `
      sequenceDiagram
        Alice->>Bob: Hello Bob
        Bob-->>Alice: Hi Alice
    `;
    const diff = computeMermaidDiff(oldCode, newCode);
    assert.strictEqual(diff.trim(), newCode.trim(), "Should return unmodified new code for sequenceDiagram");
  });

  // --- MERMAID-01 regression tests ---

  it("[MERMAID-01] should NOT register subgraph group name as a node", () => {
    const code = `
      graph TD
        subgraph myGroup[My Group]
          A --> B
        end
    `;
    const nodes = parseMermaidNodes(code);
    assert.ok(!nodes.has("myGroup"), "subgraph group ID must not be registered as a node");
    assert.ok(nodes.has("A"), "A should be registered as a node");
    assert.ok(nodes.has("B"), "B should be registered as a node");
  });

  it("[MERMAID-01] should parse all edges in chain notation (A --> B --> C)", () => {
    const code = `
      graph LR
        A --> B --> C
    `;
    const edges = parseMermaidEdges(code);
    assert.strictEqual(edges.length, 2, "Chain A-->B-->C should produce 2 edges");
    assert.ok(
      edges.some((e) => e.from === "A" && e.to === "B"),
      "Edge A→B must be present"
    );
    assert.ok(
      edges.some((e) => e.from === "B" && e.to === "C"),
      "Edge B→C must be present"
    );
  });

  // --- MERMAID-02 regression tests ---

  it("[MERMAID-02] should style all nodes/edges as inserted when oldCode is empty", () => {
    const newCode = `
      graph TD
        A["Start"] --> B
        B --> C["End"]
    `;
    const { newMermaid } = computeMermaidDiffPair("", newCode);
    assert.ok(newMermaid.includes("style A fill:#132a1c"), "Node A should be styled as inserted");
    assert.ok(newMermaid.includes("style B fill:#132a1c"), "Node B should be styled as inserted");
    assert.ok(newMermaid.includes("style C fill:#132a1c"), "Node C should be styled as inserted");
    assert.ok(newMermaid.includes("linkStyle 0 stroke:#22c55e"), "Edge 0 should be styled as inserted");
    assert.ok(newMermaid.includes("linkStyle 1 stroke:#22c55e"), "Edge 1 should be styled as inserted");
  });

  it("[MERMAID-02] should style all nodes/edges as deleted when newCode is empty", () => {
    const oldCode = `
      graph TD
        A["Start"] --> B
        B --> C["End"]
    `;
    const { oldMermaid } = computeMermaidDiffPair(oldCode, "");
    assert.ok(oldMermaid.includes("style A fill:#2c1214"), "Node A should be styled as deleted");
    assert.ok(oldMermaid.includes("style B fill:#2c1214"), "Node B should be styled as deleted");
    assert.ok(oldMermaid.includes("style C fill:#2c1214"), "Node C should be styled as deleted");
    assert.ok(oldMermaid.includes("linkStyle 0 stroke:#ef4444"), "Edge 0 should be styled as deleted");
    assert.ok(oldMermaid.includes("linkStyle 1 stroke:#ef4444"), "Edge 1 should be styled as deleted");
  });

  // --- MERMAID-03 regression tests ---

  it("[MERMAID-03] should not consume arrow hyphens as part of node IDs (A-->B;)", () => {
    const code = `
      graph TD;
        A-->B;
        B-->C;
        C-->D;
    `;
    const nodes = parseMermaidNodes(code);
    assert.strictEqual(nodes.size, 4, "Should detect exactly 4 nodes (A, B, C, D)");
    assert.ok(nodes.has("A"), "Node A must be present");
    assert.ok(nodes.has("B"), "Node B must be present");
    assert.ok(nodes.has("C"), "Node C must be present");
    assert.ok(nodes.has("D"), "Node D must be present");
    assert.ok(!nodes.has("A--"), "A-- must NOT be recognized as a node");
    assert.ok(!nodes.has("B--"), "B-- must NOT be recognized as a node");
    assert.ok(!nodes.has("C--"), "C-- must NOT be recognized as a node");
  });

  it("[MERMAID-03] should correctly compute diff between compact arrow diagrams and modified diagrams", () => {
    const oldCode = `
      graph TD;
        A-->B;
        B-->C;
        C-->D;
    `;
    const newCode = `
      graph TD
        A[Start] --> B{Decision}
        B -- Yes --> C[Process One]
        B -- No --> D[Process Two]
        C --> E[Branch A]
        C --> F[Branch B]
        E --> H[End]
        F --> H
        G --> H
    `;
    const { oldMermaid, newMermaid } = computeMermaidDiffPair(oldCode, newCode);
    assert.ok(!newMermaid.includes("A--"), "Should not include bogus A-- node");
    assert.ok(newMermaid.includes("style E fill:#132a1c"), "Should style added node E as inserted");
    assert.ok(newMermaid.includes("style A fill:#2e2305"), "Should style modified node A as modified in newMermaid");
    assert.ok(oldMermaid.includes("style A fill:#2e2305"), "Should style modified node A as modified in oldMermaid");
  });

  it("should not hang on adversarial unclosed shapes with many quotes (ReDoS defense)", () => {
    // This input previously caused exponential backtracking because the
    // character class [^)\]}>] also matched ", overlapping with "[^"]*".
    const adversarial = `graph TD\n  A((${"\"".repeat(50)}`;
    const start = Date.now();
    const edges = parseMermaidEdges(adversarial);
    const elapsed = Date.now() - start;
    // Must complete in under 1 second; without the fix this hangs for minutes
    assert.ok(elapsed < 1000, `Took ${elapsed}ms — possible ReDoS`);
    // No valid edges should be parsed from malformed input
    assert.strictEqual(edges.length, 0);
  });

  it("should parse asymmetric flag shape nodes correctly without node explosion", () => {
    const code = "graph TD\n  A>Flag 1] --> B>Flag 2]";
    const nodes = parseMermaidNodes(code);
    assert.strictEqual(nodes.size, 2, "Should identify exactly 2 nodes");
    assert.ok(nodes.has("A"), "Should have node A");
    assert.ok(nodes.has("B"), "Should have node B");
    assert.strictEqual(nodes.get("A")?.label, "Flag 1");
    assert.strictEqual(nodes.get("B")?.label, "Flag 2");
  });

  // --- Mermaid Comment & Node Explosion Defense Tests ---

  it("should not explode into phantom nodes from inline comments", () => {
    const code = `
      graph TD
        A[Start] --> B[Process] %% This is an inline comment with words like C[Fake] --> D
        B --> E[End] %% Another comment explaining downstream synchronization
    `;
    const nodes = parseMermaidNodes(code);
    assert.strictEqual(nodes.size, 3, "Should detect only A, B, E (no comment words)");
    assert.ok(nodes.has("A"), "Node A should exist");
    assert.ok(nodes.has("B"), "Node B should exist");
    assert.ok(nodes.has("E"), "Node E should exist");
    assert.ok(!nodes.has("This"), "Comment word 'This' must not be a node");
    assert.ok(!nodes.has("Fake"), "Comment word 'Fake' must not be a node");
    assert.ok(!nodes.has("C"), "Comment ID 'C' must not be a node");
    assert.ok(!nodes.has("D"), "Comment ID 'D' must not be a node");
    assert.ok(!nodes.has("downstream"), "Comment word 'downstream' must not be a node");

    const edges = parseMermaidEdges(code);
    assert.strictEqual(edges.length, 2, "Should only detect real edges A->B and B->E");
    assert.ok(!edges.some((e) => e.from === "C" || e.to === "D"), "Fake edge C->D in comment must not exist");
  });

  it("should preserve %% inside quoted labels without false comment stripping", () => {
    const code = `
      graph TD
        A["Discount 50%% off"] --> B["100%% complete"] %% Real comment here
    `;
    const nodes = parseMermaidNodes(code);
    assert.strictEqual(nodes.size, 2, "Should detect exactly 2 nodes");
    assert.strictEqual(nodes.get("A")?.label, "Discount 50%% off");
    assert.strictEqual(nodes.get("B")?.label, "100%% complete");
    assert.ok(!nodes.has("Real"), "Comment word 'Real' must not be a node");
  });

  it("should ignore directives and comments after end or subgraph keywords", () => {
    const code = `
      graph TD
        direction TB %% comment after direction
        subgraph myGroup [My Group Title] %% comment after subgraph
          direction LR
          A --> B
        end %% comment after end
        click A "https://example.com" %% comment after click
    `;
    const nodes = parseMermaidNodes(code);
    assert.strictEqual(nodes.size, 2, "Should only detect nodes A and B");
    assert.ok(nodes.has("A"));
    assert.ok(nodes.has("B"));
    assert.ok(!nodes.has("direction"), "'direction' must not be a node");
    assert.ok(!nodes.has("click"), "'click' must not be a node");
    assert.ok(!nodes.has("end"), "'end' must not be a node");
    assert.ok(!nodes.has("after"), "'after' must not be a node");
  });

  it("should not treat words in complex edge labels or class annotations as nodes", () => {
    const code = `
      graph TD
        A:::myClass -->|"Step 1: Check, verify & confirm!"| B:::otherClass
        B -- "Important, critical step!" --> C
        C -.-> D
    `;
    const nodes = parseMermaidNodes(code);
    assert.strictEqual(nodes.size, 4, "Should detect exactly A, B, C, D");
    assert.ok(nodes.has("A"));
    assert.ok(nodes.has("B"));
    assert.ok(nodes.has("C"));
    assert.ok(nodes.has("D"));
    assert.ok(!nodes.has("myClass"), "Class 'myClass' must not be a node");
    assert.ok(!nodes.has("otherClass"), "Class 'otherClass' must not be a node");
    assert.ok(!nodes.has("Step"), "Label word 'Step' must not be a node");
    assert.ok(!nodes.has("Check"), "Label word 'Check' must not be a node");
    assert.ok(!nodes.has("Important"), "Label word 'Important' must not be a node");

    const edges = parseMermaidEdges(code);
    assert.strictEqual(edges.length, 3, "Should detect 3 edges including dotted arrow");
    assert.strictEqual(edges[0].from, "A");
    assert.strictEqual(edges[0].to, "B");
    assert.strictEqual(edges[2].from, "C");
    assert.strictEqual(edges[2].to, "D");
  });

  it("should accurately compute diff without injecting styles for comment words", () => {
    const oldCode = `
      graph TD
        A[Start] --> B[Process] %% old comment with Foo and Bar
    `;
    const newCode = `
      graph TD
        A[Start] --> B[Process] %% updated comment with Baz and Qux
    `;
    const { oldMermaid, newMermaid } = computeMermaidDiffPair(oldCode, newCode);
    assert.ok(!oldMermaid.includes("style Foo"), "Must not style comment word Foo");
    assert.ok(!oldMermaid.includes("style Bar"), "Must not style comment word Bar");
    assert.ok(!newMermaid.includes("style Baz"), "Must not style comment word Baz");
    assert.ok(!newMermaid.includes("style Qux"), "Must not style comment word Qux");
  });

  it("should recognize flowchart diagram even when preceded by YAML frontmatter", () => {
    const code = `
---
title: System Architecture
---
graph TD
  A --> B
    `;
    assert.strictEqual(isFlowchartMermaid(code), true, "Flowchart with frontmatter must be recognized");
  });

  it("should parse edges and clean labels for complex node shapes (database, stadium, hexagon)", () => {
    const code = `
      graph TD
        A[(Database Storage)] --> B([Stadium Pill])
        B --> C{{Hexagon Condition}}
    `;
    const nodes = parseMermaidNodes(code);
    assert.strictEqual(nodes.size, 3);
    assert.strictEqual(nodes.get("A")?.label, "Database Storage");
    assert.strictEqual(nodes.get("B")?.label, "Stadium Pill");
    assert.strictEqual(nodes.get("C")?.label, "Hexagon Condition");

    const edges = parseMermaidEdges(code);
    assert.strictEqual(edges.length, 2);
    assert.strictEqual(edges[0].from, "A");
    assert.strictEqual(edges[0].to, "B");
    assert.strictEqual(edges[1].from, "B");
    assert.strictEqual(edges[1].to, "C");
  });

  it("should parse dotted inline arrows without creating false node explosion", () => {
    const code = `
      graph TD
        A -. "Step label" .-> B
        B -. simple .-> C
    `;
    const nodes = parseMermaidNodes(code);
    assert.strictEqual(nodes.size, 3, "Only A, B, C should be nodes");
    assert.ok(nodes.has("A"));
    assert.ok(nodes.has("B"));
    assert.ok(nodes.has("C"));
    assert.ok(!nodes.has("simple"), "'simple' must not be a node");
    assert.ok(!nodes.has("Step"), "'Step' must not be a node");

    const edges = parseMermaidEdges(code);
    assert.strictEqual(edges.length, 2);
    assert.strictEqual(edges[0].from, "A");
    assert.strictEqual(edges[0].to, "B");
    assert.strictEqual(edges[1].from, "B");
    assert.strictEqual(edges[1].to, "C");
  });

  it("should parse lengthened multi-dash and multi-equal arrows without creating hyphen nodes", () => {
    const code = `
      graph TD
        A ---> B
        C ----> D
        E ====> F
    `;
    const edges = parseMermaidEdges(code);
    assert.strictEqual(edges.length, 3);
    assert.strictEqual(edges[0].from, "A");
    assert.strictEqual(edges[0].to, "B");
    assert.strictEqual(edges[1].from, "C");
    assert.strictEqual(edges[1].to, "D");
    assert.strictEqual(edges[2].from, "E");
    assert.strictEqual(edges[2].to, "F");
  });

  it("should support Unicode and CJK node identifiers and compute diff styles correctly", () => {
    const oldCode = `
      graph TD
        開始 --> 処理
    `;
    const newCode = `
      graph TD
        開始 --> 処理
        処理 --> 終了
    `;
    const oldNodes = parseMermaidNodes(oldCode);
    assert.strictEqual(oldNodes.size, 2);
    assert.ok(oldNodes.has("開始"));
    assert.ok(oldNodes.has("処理"));

    const { newMermaid } = computeMermaidDiffPair(oldCode, newCode);
    assert.ok(newMermaid.includes("style 終了 fill:#132a1c"), "Inserted node 終了 should have insert style");
  });

  it("should not hang on adversarial long runs of spaces in unclosed inline edge labels (ReDoS defense)", () => {
    const spaces = " ".repeat(10000);
    const adversarial = [
      "flowchart TD",
      `A -- ${spaces}!`,
      `B == ${spaces}!`,
      `C -. ${spaces}!`,
    ].join("\n");

    const start = Date.now();
    const edges = parseMermaidEdges(adversarial);
    const elapsed = Date.now() - start;

    assert.strictEqual(edges.length, 0);
    assert.ok(
      elapsed < 200,
      `parseMermaidEdges took ${elapsed}ms on 10,000 spaces (expected < 200ms, linear time)`,
    );
  });

  it("should strip dotted inline labels containing digits/punctuation without phantom nodes (M-3)", () => {
    const code = `
      graph TD
        A -. step 1 .-> B
        B -. v1.2 .-> C
    `;
    const nodes = parseMermaidNodes(code);
    assert.strictEqual(nodes.size, 3);
    assert.ok(!nodes.has("step"));
    assert.ok(!nodes.has("1"));
    assert.ok(!nodes.has("v1"));

    const edges = parseMermaidEdges(code);
    assert.strictEqual(edges.length, 2);
    assert.strictEqual(edges[0].label, "step 1");
    assert.strictEqual(edges[1].label, "v1.2");
  });

  it("should rewind chain notation accurately even when intermediate nodes have class attachments (M-3)", () => {
    const code = `
      graph LR
        A --> B:::cls --> C:::cls2 --> D
    `;
    const edges = parseMermaidEdges(code);
    assert.strictEqual(edges.length, 3);
    assert.deepStrictEqual(
      edges.map((e) => [e.from, e.to]),
      [["A", "B"], ["B", "C"], ["C", "D"]],
    );
  });

  it("should keep linkStyle indices aligned with '&' and '~~~' and detect edge label changes (M-3)", () => {
    const oldCode = `
      graph TD
        A & B --> C
        C ~~~ D
        D -->|old| E
    `;
    const newCode = `
      graph TD
        A & B --> C
        C ~~~ D
        D -->|new| E
        E --> F
    `;
    const edges = parseMermaidEdges(newCode);
    assert.strictEqual(edges.length, 5);

    const { oldMermaid, newMermaid } = computeMermaidDiffPair(oldCode, newCode);
    assert.ok(oldMermaid.includes("linkStyle 3 stroke:#f59e0b"), `Expected modified edge at linkStyle 3 in oldMermaid, got:\n${oldMermaid}`);
    assert.ok(newMermaid.includes("linkStyle 3 stroke:#f59e0b"), `Expected modified edge at linkStyle 3 in newMermaid, got:\n${newMermaid}`);
    assert.ok(newMermaid.includes("linkStyle 4 stroke:#22c55e"), `Expected added edge at linkStyle 4 in newMermaid, got:\n${newMermaid}`);
    assert.ok(!newMermaid.includes("linkStyle 2"), "Invisible link ~~~ must not be styled when unchanged");
  });

  it("should not append flowchart style lines to non-flowchart diagrams when comparing mixed diagram types (#19)", () => {
    const flowchartCode = "flowchart TD\n  A[Start] --> B[End]";
    const sequenceCode = "sequenceDiagram\n  participant Alice\n  Alice->>Bob: Hello";

    const flowToSeq = computeMermaidDiffPair(flowchartCode, sequenceCode);
    assert.strictEqual(flowToSeq.oldMermaid, flowchartCode);
    assert.strictEqual(flowToSeq.newMermaid, sequenceCode);
    assert.ok(!flowToSeq.newMermaid.includes("style "), "sequenceDiagram must not receive flowchart style statements");

    const seqToFlow = computeMermaidDiffPair(sequenceCode, flowchartCode);
    assert.strictEqual(seqToFlow.oldMermaid, sequenceCode);
    assert.strictEqual(seqToFlow.newMermaid, flowchartCode);
    assert.ok(!seqToFlow.oldMermaid.includes("style "), "sequenceDiagram must not receive flowchart style statements");
  });

  it("should detect node label changes when bare node ID appears before explicit label definition", () => {
    const oldCode = `graph TD\n  A --> B\n  A[Old Label]`;
    const newCode = `graph TD\n  A --> B\n  A[New Label]`;

    const oldNodes = parseMermaidNodes(oldCode);
    const newNodes = parseMermaidNodes(newCode);
    assert.strictEqual(oldNodes.get("A")?.label, "Old Label");
    assert.strictEqual(newNodes.get("A")?.label, "New Label");

    const { oldMermaid, newMermaid } = computeMermaidDiffPair(oldCode, newCode);
    assert.ok(oldMermaid.includes("style A "), `Original diagram should highlight modified node A: ${oldMermaid}`);
    assert.ok(newMermaid.includes("style A "), `Modified diagram should highlight modified node A: ${newMermaid}`);
  });

  it("should parse node labels containing mixed quotes and edges with single-quoted labels", () => {
    const code = [
      "flowchart TD",
      `  A["Don't stop"] --> B['Say "hi" [v1]']`,
      `  B --> C['End [done]']`,
    ].join("\n");

    const nodes = parseMermaidNodes(code);
    assert.strictEqual(nodes.get("A")?.label, "Don't stop");
    assert.strictEqual(nodes.get("B")?.label, 'Say "hi" [v1]');
    assert.strictEqual(nodes.get("C")?.label, "End [done]");

    const edges = parseMermaidEdges(code);
    assert.strictEqual(edges.length, 2);
    assert.deepStrictEqual(
      edges.map((e) => [e.from, e.to]),
      [
        ["A", "B"],
        ["B", "C"],
      ],
    );
  });

  it("should ignore YAML frontmatter in parseMermaidNodes, parseMermaidEdges, and computeMermaidDiffPair", () => {
    const oldCode = [
      "---",
      "config:",
      "  theme: dark",
      "---",
      "flowchart TD",
      "  A[Start] --> B[End]",
    ].join("\n");
    const newCode = [
      "---",
      "config:",
      "  theme: forest",
      "---",
      "flowchart TD",
      "  A[Start] --> B[End]",
    ].join("\n");

    const oldNodes = parseMermaidNodes(oldCode);
    const newNodes = parseMermaidNodes(newCode);
    assert.deepStrictEqual(Array.from(oldNodes.keys()).sort(), ["A", "B"]);
    assert.deepStrictEqual(Array.from(newNodes.keys()).sort(), ["A", "B"]);

    const oldEdges = parseMermaidEdges(oldCode);
    assert.strictEqual(oldEdges.length, 1);

    const { oldMermaid, newMermaid } = computeMermaidDiffPair(oldCode, newCode);
    assert.strictEqual(
      oldMermaid.includes("style dark"),
      false,
      `Frontmatter keys must not produce style directives: ${oldMermaid}`,
    );
    assert.strictEqual(
      newMermaid.includes("style forest"),
      false,
      `Frontmatter keys must not produce style directives: ${newMermaid}`,
    );
  });

  it("should strip trailing %% comments even when unquoted node labels contain apostrophes", () => {
    const line = "A[User's Profile] --> B %% X --> Y";
    assert.strictEqual(stripMermaidComment(line).trim(), "A[User's Profile] --> B");

    // Quoted strings containing %% should still be preserved
    const quoted = "A['50%% off'] --> B %% real comment";
    assert.strictEqual(stripMermaidComment(quoted).trim(), "A['50%% off'] --> B");

    const code = [
      "flowchart TD",
      "  A[User's Profile] --> B[Users' Settings] %% X --> Y",
    ].join("\n");
    const nodes = parseMermaidNodes(code);
    assert.deepStrictEqual(Array.from(nodes.keys()).sort(), ["A", "B"]);
    const edges = parseMermaidEdges(code);
    assert.strictEqual(edges.length, 1);
    assert.strictEqual(edges[0].from, "A");
    assert.strictEqual(edges[0].to, "B");
  });

  it("should parse semicolon-separated edges without spaces after semicolons", () => {
    const oldCode = "flowchart TD\n  A --> B;C --> D";
    const newCode = "flowchart TD\n  A --> B;C --> E";

    const oldEdges = parseMermaidEdges(oldCode);
    assert.deepStrictEqual(
      oldEdges.map((e) => [e.from, e.to]),
      [
        ["A", "B"],
        ["C", "D"],
      ],
    );

    const { oldMermaid, newMermaid } = computeMermaidDiffPair(oldCode, newCode);
    assert.ok(oldMermaid.includes("linkStyle 1 stroke:#ef4444"), oldMermaid);
    assert.ok(newMermaid.includes("linkStyle 1 stroke:#22c55e"), newMermaid);
  });

  it("should support light-theme palette in computeMermaidDiffPair and adapt colors in webviewTemplate", () => {
    const oldCode = "flowchart TD\n  A[Old] --> B";
    const newCode = "flowchart TD\n  A[New] --> B\n  B --> C";

    const { oldMermaid, newMermaid } = computeMermaidDiffPair(oldCode, newCode, {
      theme: "light",
    });
    assert.ok(
      oldMermaid.includes(`style A fill:${MERMAID_DIFF_PALETTES.light.modFill}`),
      oldMermaid,
    );
    assert.ok(
      newMermaid.includes(`style C fill:${MERMAID_DIFF_PALETTES.light.insFill}`),
      newMermaid,
    );

    const html = getWebviewContent(
      '<div class="mermaid"></div>',
      "",
      "",
      "",
      "",
    );
    assert.ok(
      html.includes("adaptMermaidDiffColorsForTheme"),
      "Webview template should adapt Mermaid diff colors for light theme",
    );
    assert.ok(
      html.includes('.node .label[style*="color"] .nodeLabel p'),
      "Webview themeCSS should allow diff-styled Mermaid nodes to inherit their explicit label color",
    );
  });

  it("should render Mermaid fences with uppercase language names or extra info parameters", async () => {
    const provider = new MarkdownDiffProvider();
    await provider.waitForReady();

    const upper = "```Mermaid\ngraph TD\n  A --> B\n```";
    const withMeta = '```mermaid title="Flow"\ngraph TD\n  A --> B\n```';

    const upperResult = provider.computeDiff(upper, upper);
    assert.ok(
      upperResult.html.includes('class="mermaid"'),
      `Uppercase Mermaid fence should render as mermaid div: ${upperResult.html}`,
    );

    const metaResult = provider.computeDiff(withMeta, withMeta);
    assert.ok(
      metaResult.html.includes('class="mermaid"'),
      `Mermaid fence with extra info parameters should render as mermaid div: ${metaResult.html}`,
    );
  });

  it("should preserve intermediate nodes in chained undirected/decorated Mermaid edges", () => {
    const cases = [
      "A --- B[Step 2] --> C",
      "A === B[Step 2] ==> C",
      "A -.- B[Step 2] -.-> C",
      "A --o B[Step 2] --> C",
      "A --x B[Step 2] --> C",
    ];

    for (const line of cases) {
      const stripped = stripMermaidEdgeLabels(line);
      assert.ok(
        stripped.includes("B[Step 2]"),
        `stripMermaidEdgeLabels must preserve intermediate node in '${line}', got: '${stripped}'`,
      );
      const nodes = parseMermaidNodes(`graph TD\n  ${line}`);
      assert.ok(nodes.has("A") && nodes.has("B") && nodes.has("C"), `Missing nodes for '${line}': ${[...nodes.keys()]}`);
      assert.strictEqual(nodes.get("B")?.label, "Step 2");
    }

    // Inline labels followed by another chained edge must still strip only the label
    assert.strictEqual(
      stripMermaidEdgeLabels("A -- label1 --- B -- label2 --> C"),
      "A --- B --> C",
    );
    assert.strictEqual(
      stripMermaidEdgeLabels("A -- step-1 --> B"),
      "A --> B",
    );

    // Diff styling must still be applied when intermediate node B is modified
    const { oldMermaid, newMermaid } = computeMermaidDiffPair(
      "graph TD\n  A --- B[Old] --> C",
      "graph TD\n  A --- B[New] --> C",
    );
    assert.ok(oldMermaid.includes("style B fill:"), oldMermaid);
    assert.ok(newMermaid.includes("style B fill:"), newMermaid);
  });

  it("should not treat circle/cross arrow endpoints (o--o, x--x, o-->, x-->) as phantom node IDs", () => {
    const arrowCases = [
      "A o--o B",
      "A x--x B",
      "A o--> B",
      "A x--> B",
      "A o==o B",
      "A o-.-o B",
    ];
    for (const line of arrowCases) {
      const nodes = parseMermaidNodes(`graph TD\n  ${line}`);
      assert.deepStrictEqual(
        [...nodes.keys()],
        ["A", "B"],
        `Arrow '${line}' must not create phantom node IDs`,
      );
    }

    const { newMermaid } = computeMermaidDiffPair(
      "graph TD\n  A --> B",
      "graph TD\n  A o--o B",
    );
    assert.strictEqual(
      newMermaid.includes("style o "),
      false,
      `Must not emit phantom 'style o' rule: ${newMermaid}`,
    );

    // Legitimate node IDs named 'o' or 'x' and labels containing 'o--o' must still be preserved
    const legitNodes = parseMermaidNodes('graph TD\n  o["o--o"] --> x');
    assert.deepStrictEqual([...legitNodes.keys()], ["o", "x"]);
    assert.strictEqual(legitNodes.get("o")?.label, "o--o");
  });
});

