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
import * as crypto from "crypto";
import { diffTables } from "./tableDiff";
import {
  areHtmlTagsBalanced,
  extractBalancedInner,
  findClosing,
  findOpeningTagEnd,
  hasOpeningTagInSet,
  HTML_VOID_TAGS,
  stripHtmlTags,
} from "./domUtils";
import {
  computeMermaidDiffPair,
  isFlowchartMermaid,
} from "./mermaidDiff";
import { escapeHtml } from "./sanitizer";

const BLOCK_TAGS =
  "table|ul|ol|dl|blockquote|div|h1|h2|h3|h4|h5|h6|section|svg|pre";
const SELF_CLOSING_BLOCK_TAGS = "hr";

const OPEN_BLOCK_REGEX = new RegExp(`<(${BLOCK_TAGS})\\b[^>]*>`, "iy");
const SELF_CLOSING_BLOCK_REGEX = new RegExp(
  `<(?:${SELF_CLOSING_BLOCK_TAGS})\\b[^>]*\\/?>|<(?:${BLOCK_TAGS})\\b[^>]*\\/>`,
  "iy",
);
const FULL_WRAP_DIFF_REGEX = /(<(ins|del)\b[^>]*>)([\s\S]*?)(<\/\2>)/gi;

/**
 * Linear check: is `s` a run of one-or-more complete block-level elements
 * separated only by whitespace? Each paired block is consumed via depth
 * tracking (`findClosing`), so nested blocks
 * (e.g. `<blockquote><ul>...</ul></blockquote>`) are treated as a single unit
 * rather than being cut short at the first inner close tag. Used instead of the
 * catastrophic `(BLOCK(?:\s*BLOCK)*)` regex form, which backtracked
 * exponentially (O(2^n)) when an <ins>/<del> region wrapped a long block run.
 */
function isBlockLevelRun(s: string): boolean {
  let i = 0;
  let seen = false;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) {
      i++;
    }
    if (i >= s.length) {
      break;
    }

    // Self-closing block (e.g. <hr> or <svg .../>): consume in place.
    SELF_CLOSING_BLOCK_REGEX.lastIndex = i;
    const sc = SELF_CLOSING_BLOCK_REGEX.exec(s);
    if (sc && sc.index === i) {
      i = SELF_CLOSING_BLOCK_REGEX.lastIndex;
      seen = true;
      continue;
    }

    // Paired block: find its matching close via depth tracking so nested
    // same/other block tags inside it are skipped correctly.
    OPEN_BLOCK_REGEX.lastIndex = i;
    const ob = OPEN_BLOCK_REGEX.exec(s);
    if (!ob || ob.index !== i) {
      return false;
    }
    const end = findClosing(s, i, ob[1]);
    if (end === -1) {
      return false;
    }
    i = end;
    seen = true;
  }
  return seen;
}

interface BalancedTagMatch {
  full: string;
  tagName: string;
  attrs: string;
  inner: string;
  start: number;
  end: number;
}

/**
 * Extracts a whitespace-separated sequence of top-level balanced HTML elements
 * whose opening tags match `allowedTagRegex`, using `findClosing` depth tracking.
 * Returns `null` if any non-whitespace content falls outside allowed elements
 * or if any element is unclosed.
 */
function extractTopLevelTagSequence(
  content: string,
  allowedTagRegex: RegExp,
): BalancedTagMatch[] | null {
  const parts: BalancedTagMatch[] = [];
  let pos = 0;
  const len = content.length;

  while (pos < len) {
    while (pos < len && /\s/.test(content[pos])) {
      pos++;
    }
    if (pos >= len) {
      break;
    }

    const slice = content.slice(pos);
    const openMatch = slice.match(allowedTagRegex);
    if (!openMatch) {
      return null;
    }

    const tagName = openMatch[1];
    const tagEnd = findOpeningTagEnd(content, pos);
    if (tagEnd === -1) {
      return null;
    }

    const isSelfClosing = content[tagEnd - 1] === "/";
    const end = isSelfClosing ? tagEnd + 1 : findClosing(content, pos, tagName);
    if (end === -1) {
      return null;
    }

    const full = content.slice(pos, end);
    const attrs = content.slice(pos + 1 + tagName.length, isSelfClosing ? tagEnd - 1 : tagEnd);
    let inner = "";
    if (!isSelfClosing) {
      const closeStart = content.lastIndexOf("</", end - 1);
      if (closeStart < tagEnd + 1) {
        return null;
      }
      inner = content.slice(tagEnd + 1, closeStart);
    }

    parts.push({ full, tagName, attrs, inner, start: pos, end });
    pos = end;
  }

  return parts;
}

/**
 * Linear O(N) replacement for paired `<del><tag>...</tag></del>\s*<ins><tag>...</tag></ins>`
 * diff blocks using `findClosing` depth tracking so nested same-name elements
 * (e.g. nested lists, blockquotes, tables) are never cut off at the first inner close tag.
 */
function replacePairedDiffBlocks(
  html: string,
  tagRegex: RegExp,
  onPair: (info: {
    fullMatch: string;
    delBlock: string;
    delAttrs: string;
    delContent: string;
    oldTag: string;
    oldAttrs: string;
    oldInner: string;
    oldFull: string;
    oldElements: BalancedTagMatch[];
    insBlock: string;
    insAttrs: string;
    insContent: string;
    newTag: string;
    newAttrs: string;
    newInner: string;
    newFull: string;
    newElements: BalancedTagMatch[];
  }) => string,
  options: { allowMultiple?: boolean; allowReversed?: boolean } = {},
): string {
  const { allowMultiple = false, allowReversed = false } = options;
  const parts: string[] = [];
  let cursor = 0;
  const firstTagRegex = allowReversed ? /<(del|ins)(?=[\s>])/gi : /<(del)(?=[\s>])/gi;

  while (cursor < html.length) {
    firstTagRegex.lastIndex = cursor;
    const firstMatch = firstTagRegex.exec(html);
    if (!firstMatch) {
      parts.push(html.slice(cursor));
      break;
    }

    const firstIdx = firstMatch.index;
    const firstKind = firstMatch[1].toLowerCase() as "del" | "ins";
    const secondKind: "del" | "ins" = firstKind === "del" ? "ins" : "del";
    const firstTagEnd = findOpeningTagEnd(html, firstIdx);
    if (firstTagEnd === -1) {
      parts.push(html.slice(cursor));
      break;
    }

    const firstFullEnd = findClosing(html, firstIdx, firstKind);
    if (firstFullEnd === -1) {
      parts.push(html.slice(cursor, firstTagEnd + 1));
      cursor = firstTagEnd + 1;
      continue;
    }

    const firstParts = extractBalancedInner(
      html,
      firstIdx,
      firstTagEnd,
      firstFullEnd,
      firstKind.length,
    );
    if (!firstParts) {
      parts.push(html.slice(cursor, firstFullEnd));
      cursor = firstFullEnd;
      continue;
    }
    const firstAttrs = firstParts.attrs;
    const firstContent = firstParts.inner;
    const firstElements = extractTopLevelTagSequence(firstContent, tagRegex);
    if (
      !firstElements ||
      firstElements.length === 0 ||
      (!allowMultiple && firstElements.length !== 1)
    ) {
      parts.push(html.slice(cursor, firstTagEnd + 1));
      cursor = firstTagEnd + 1;
      continue;
    }

    const afterFirstClose = html.slice(firstFullEnd);
    const secondOpenMatch = afterFirstClose.match(
      new RegExp(`^(\\s*)<${secondKind}(?=[\\s>])`, "i"),
    );
    if (!secondOpenMatch) {
      parts.push(html.slice(cursor, firstFullEnd));
      cursor = firstFullEnd;
      continue;
    }

    const secondIdx = firstFullEnd + secondOpenMatch[1].length;
    const secondTagEnd = findOpeningTagEnd(html, secondIdx);
    if (secondTagEnd === -1) {
      parts.push(html.slice(cursor, firstFullEnd));
      cursor = firstFullEnd;
      continue;
    }

    const secondFullEnd = findClosing(html, secondIdx, secondKind);
    if (secondFullEnd === -1) {
      parts.push(html.slice(cursor, firstFullEnd));
      cursor = firstFullEnd;
      continue;
    }

    // If <ins> is followed by <del><tag>...</del><ins>, prefer pairing <del> with its following <ins>
    if (firstKind === "ins" && /^\s*<ins(?=[\s>])/i.test(html.slice(secondFullEnd))) {
      parts.push(html.slice(cursor, firstFullEnd));
      cursor = firstFullEnd;
      continue;
    }

    const secondParts = extractBalancedInner(
      html,
      secondIdx,
      secondTagEnd,
      secondFullEnd,
      secondKind.length,
    );
    if (!secondParts) {
      parts.push(html.slice(cursor, firstFullEnd));
      cursor = firstFullEnd;
      continue;
    }
    const secondAttrs = secondParts.attrs;
    const secondContent = secondParts.inner;
    const secondElements = extractTopLevelTagSequence(secondContent, tagRegex);
    if (
      !secondElements ||
      secondElements.length === 0 ||
      (!allowMultiple && secondElements.length !== 1)
    ) {
      parts.push(html.slice(cursor, firstFullEnd));
      cursor = firstFullEnd;
      continue;
    }

    const isDelFirst = firstKind === "del";
    const delBlock = isDelFirst ? html.slice(firstIdx, firstFullEnd) : html.slice(secondIdx, secondFullEnd);
    const delAttrs = isDelFirst ? firstAttrs : secondAttrs;
    const delContent = isDelFirst ? firstContent : secondContent;
    const oldElements = isDelFirst ? firstElements : secondElements;
    const insBlock = isDelFirst ? html.slice(secondIdx, secondFullEnd) : html.slice(firstIdx, firstFullEnd);
    const insAttrs = isDelFirst ? secondAttrs : firstAttrs;
    const insContent = isDelFirst ? secondContent : firstContent;
    const newElements = isDelFirst ? secondElements : firstElements;

    const oldEl = oldElements[0];
    const newEl = newElements[0];

    parts.push(html.slice(cursor, firstIdx));
    parts.push(
      onPair({
        fullMatch: html.slice(firstIdx, secondFullEnd),
        delBlock,
        delAttrs,
        delContent,
        oldTag: oldEl.tagName,
        oldAttrs: oldEl.attrs,
        oldInner: oldEl.inner,
        oldFull: oldEl.full,
        oldElements,
        insBlock,
        insAttrs,
        insContent,
        newTag: newEl.tagName,
        newAttrs: newEl.attrs,
        newInner: newEl.inner,
        newFull: newEl.full,
        newElements,
      }),
    );
    cursor = secondFullEnd;
  }

  return parts.join("");
}


/**
 * Main entrance for computing granular HTML diffs.
 */
export function diffHtmlFragments(
  oldHtml: string,
  newHtml: string,
  execute: (old: string, newVal: string) => string,
  options: {
    allTokens?: Record<string, string>;
    skipRefinement?: boolean;
    tokenizeCodeBlocks?: boolean;
    tokenizeListContainers?: boolean;
  } = {},
): string {
  // Use the full tokenization pipeline in fragments to prevent mangling complex blocks
  return executeWithFullPipeline(
    oldHtml,
    newHtml,
    execute,
    options.allTokens || {},
    {
      skipRefinement: options.skipRefinement,
      tokenizeCodeBlocks: options.tokenizeCodeBlocks,
      tokenizeListContainers: options.tokenizeListContainers,
    },
  ).diff;
}

/**
 * Executes a diff with the full tokenization/restoration pipeline.
 * Used by both computeDiff and internal fragment diffing.
 */
export function executeWithFullPipeline(
  oldHtml: string,
  newHtml: string,
  execute: (old: string, newVal: string) => string,
  allTokens: Record<string, string>,
  options: {
    skipRefinement?: boolean;
    tokenizeCodeBlocks?: boolean;
    tokenizeListContainers?: boolean;
  } = {},
): { diff: string; tokens: Record<string, string> } {
  // 1. Identify complex blocks FIRST to protect them from fragmentation
  const tokenizeCodeBlocks = options.tokenizeCodeBlocks !== false;
  const tokenizeListContainers = options.tokenizeListContainers ?? false;
  const { html: oldT, tokens: t1 } = replaceComplexBlocksWithTokens(oldHtml, {
    tokenizeCodeBlocks,
    tokenizeListContainers,
  });
  const { html: newT, tokens: t2 } = replaceComplexBlocksWithTokens(newHtml, {
    tokenizeCodeBlocks,
    tokenizeListContainers,
  });

  // 2. Mask block attributes to prevent noise from IDs, classes, and line numbers
  const sharedToken = `dataAttrMasked${Math.random().toString(36).substring(2, 10)}`;
  const { masked: oldMasked, attributePools: oldPools } = maskBlockAttributes(
    oldT,
    sharedToken,
  );
  const { masked: newMasked, attributePools: newPools } = maskBlockAttributes(
    newT,
    sharedToken,
  );

  // 3. Materialize checkboxes into text to ensure htmldiff detects state changes
  const { html: oldM, tokens: cbTokensOld } = materializeCheckboxes(oldMasked);
  const { html: newM, tokens: cbTokensNew } = materializeCheckboxes(newMasked);

  const localTokens = {
    ...allTokens,
    ...t1,
    ...t2,
    ...cbTokensOld,
    ...cbTokensNew,
  };

  let diff: string;
  const CHUNK_THRESHOLD = 50000;

  if (oldM.length + newM.length > CHUNK_THRESHOLD) {
    diff = chunkedExecute(oldM, newM, execute);
    // Repair upstream htmldiff-js <sup> missing </ins> bug BEFORE restoring attributes
    // so restoreBlockAttributes's tagStack does not stay stuck in inIns=true and drift oldCounters.
    diff = repairHtmldiffSupBug(diff);
    // Restore the original attributes into the diff IMMEDIATELY after chunked diffing
    // to ensure all segments (including those that bypassed the callback) are restored.
    diff = restoreBlockAttributes(diff, oldPools, newPools, sharedToken);
  } else {
    diff = execute(oldM, newM);
    diff = repairHtmldiffSupBug(diff);
    // Restore the original attributes into the diff IMMEDIATELY after htmldiff
    // to prevent structural manipulations (like nesting fixes and block consolidation)
    // from causing pointer drift.
    diff = restoreBlockAttributes(diff, oldPools, newPools, sharedToken);
  }

  // Apply pre-restoration fixes (like nesting)
  diff = applyPreRestorePipeline(diff);

  // 4. Token restoration
  // We restore all tokens (including SECTION) before the structural pipeline
  // to allow refineBlockDiffs to granularly diff slide content.
  let restored = restoreComplexTokens(diff, localTokens);

  // --- CONTENT INTEGRITY GUARD (PRE-REFINEMENT) ---
  // If the complex pipeline caused data loss (e.g. htmldiff failed to align correctly),
  // fallback to a safe raw diff. We check after restoration so we can see the words.
  if (!verifyDiffIntegrity(newHtml, restored)) {
    console.warn(
      "Structural diff failed integrity check. Falling back to raw diff.",
    );
    let fallbackDiff = execute(oldHtml, newHtml);
    // Even in fallback, we still want to apply basic cleanup to ensure valid HTML
    fallbackDiff = cleanupUnbalancedDiffTags(fixInvalidNesting(fallbackDiff));
    return { diff: fallbackDiff, tokens: {} };
  }

  // 5. Restore checkboxes
  restored = restoreCheckboxes(restored, {
    ...cbTokensOld,
    ...cbTokensNew,
  });

  // Snapshot before post-restoration refinements for Stage-1 graceful degradation
  const preRefinementSnapshot = restored;

  // Apply post-restoration refinements (like list Ghost items)
  if (!options.skipRefinement) {
    restored = applyStructuralDiffPipeline(restored, execute, localTokens);
  }

  restored = normalizeMathBlockDiffs(restored);

  // --- CLOSED-LOOP POST-CONDITION VERIFICATION & GRACEFUL DEGRADATION ---
  if (
    !verifyPipelinePostConditions(
      oldHtml,
      newHtml,
      restored,
      localTokens,
      sharedToken,
      preRefinementSnapshot,
    )
  ) {
    if (!options.skipRefinement) {
      const degradedStage1 = normalizeMathBlockDiffs(
        cleanupUnbalancedDiffTags(preRefinementSnapshot),
      );
      if (
        verifyPipelinePostConditions(
          oldHtml,
          newHtml,
          degradedStage1,
          localTokens,
          sharedToken,
        )
      ) {
        console.warn(
          "Post-refinement structural check failed. Degrading to pre-refinement diff.",
        );
        return { diff: degradedStage1, tokens: localTokens };
      }
    }

    console.warn(
      "Post-condition check failed. Falling back to safe raw diff.",
    );
    let fallbackDiff = execute(oldHtml, newHtml);
    fallbackDiff = cleanupUnbalancedDiffTags(fixInvalidNesting(fallbackDiff));
    return { diff: fallbackDiff, tokens: {} };
  }

  return { diff: restored, tokens: localTokens };
}

/**
 * Splits HTML into sections based on headers (h1-h3).
 */
export function splitBySections(
  html: string,
): { header: string; headerText: string; content: string; full: string }[] {
  const sections: {
    header: string;
    headerText: string;
    content: string;
    full: string;
  }[] = [];

  const getHeaderText = (h: string) => stripHtmlTags(h).trim();

  let i = 0;
  let lastIndex = 0;
  let nesting = 0;

  const len = html.length;

  while (i < len) {
    if (html[i] === "<") {
      // 1. Skip comments: <!-- ... -->
      if (html.startsWith("<!--", i)) {
        const endComment = html.indexOf("-->", i + 4);
        if (endComment !== -1) {
          i = endComment + 3;
          continue;
        }
      }

      // 2. Closing tag: </tag ... > (safely skipping quotes)
      if (html[i + 1] === "/") {
        let j = i + 2;
        while (j < len && html[j] !== ">") {
          if (html[j] === '"' || html[j] === "'") {
            const quote = html[j];
            j++;
            while (j < len && html[j] !== quote) {
              j++;
            }
          }
          j++;
        }
        if (j < len) {
          nesting = Math.max(0, nesting - 1);
          i = j + 1;
          continue;
        }
      } else if (html[i + 1] !== "!" && html[i + 1] !== "?") {
        const tagMatch = /^<([a-z0-9-]+)\b/i.exec(html.slice(i, i + 100));
        if (tagMatch) {
          const tagName = tagMatch[1].toLowerCase();

          // 3. Top-level section header (h1-h3) at the CURRENT (top) level only
          if (nesting === 0 && (tagName === "h1" || tagName === "h2" || tagName === "h3")) {
            const closingPos = findClosing(html, i, tagName);

            if (closingPos !== -1) {
              // Content BEFORE this header belongs to the PREVIOUS section
              if (i > lastIndex) {
                const prevContent = html.substring(lastIndex, i);
                if (sections.length === 0) {
                  sections.push({
                    header: "",
                    headerText: "",
                    content: prevContent,
                    full: prevContent,
                  });
                } else {
                  sections[sections.length - 1].content += prevContent;
                  sections[sections.length - 1].full += prevContent;
                }
              }

              // Start a new section with this header
              const headerFull = html.substring(i, closingPos);
              sections.push({
                header: headerFull,
                headerText: getHeaderText(headerFull),
                content: "",
                full: headerFull,
              });

              i = closingPos;
              lastIndex = i;
              continue;
            }
          }

          // 4. Other opening tags: scan to closing > skipping quotes to accurately check self-closing and void tags
          let j = i + 1;
          let isSelfClosing = false;
          while (j < len) {
            const c = html[j];
            if (c === ">") {
              let k = j - 1;
              while (
                k > i &&
                (html[k] === " " ||
                  html[k] === "\t" ||
                  html[k] === "\n" ||
                  html[k] === "\r")
              ) {
                k--;
              }
              if (k > i && html[k] === "/") {
                isSelfClosing = true;
              }
              break;
            }
            if (c === '"' || c === "'") {
              const quote = c;
              j++;
              while (j < len && html[j] !== quote) {
                j++;
              }
              if (j >= len) {
                break;
              }
            }
            j++;
          }
          if (j < len) {
            const isVoid = HTML_VOID_TAGS.has(tagName);
            if (!isVoid && !isSelfClosing) {
              nesting++;
            }
            i = j + 1;
            continue;
          }
        }
      }
    }
    i++;
  }

  // 4. Final trailing content
  if (lastIndex < html.length) {
    const finalContent = html.substring(lastIndex);
    if (sections.length === 0) {
      sections.push({
        header: "",
        headerText: "",
        content: finalContent,
        full: finalContent,
      });
    } else {
      sections[sections.length - 1].content += finalContent;
      sections[sections.length - 1].full += finalContent;
    }
  }

  return sections;
}

/**
 * Aligns two sequences using LCS algorithm.
 */
export function lcsAlignment<T>(
  oldSeq: T[],
  newSeq: T[],
  isEqual: (a: T, b: T) => boolean,
): { oldIdx: number; newIdx: number }[] {
  const n = oldSeq.length;
  const m = newSeq.length;

  if (n === 0 || m === 0) {
    return [];
  }

  // Safety guard: prevent OOM when both sequences are very large.
  // Int32Array element = 4 bytes; limit to ~64M elements (~256MB).
  const MAX_DP_ELEMENTS = 64_000_000;
  const stride = m + 1;
  if ((n + 1) * stride > MAX_DP_ELEMENTS) {
    // Fallback to a simple greedy alignment (O(N*M) worst-case but no large alloc)
    const result: { oldIdx: number; newIdx: number }[] = [];
    let j = 0;
    for (let i = 0; i < n && j < m; i++) {
      for (let k = j; k < m; k++) {
        if (isEqual(oldSeq[i], newSeq[k])) {
          result.push({ oldIdx: i, newIdx: k });
          j = k + 1;
          break;
        }
      }
    }
    return result;
  }

  const dp = new Int32Array((n + 1) * stride);

  for (let i = 1; i <= n; i++) {
    const rowOffset = i * stride;
    const prevRowOffset = (i - 1) * stride;
    for (let j = 1; j <= m; j++) {
      if (isEqual(oldSeq[i - 1], newSeq[j - 1])) {
        dp[rowOffset + j] = dp[prevRowOffset + j - 1] + 1;
      } else {
        const val1 = dp[prevRowOffset + j];
        const val2 = dp[rowOffset + j - 1];
        dp[rowOffset + j] = val1 >= val2 ? val1 : val2;
      }
    }
  }

  const alignment: { oldIdx: number; newIdx: number }[] = [];
  let i = n;
  let j = m;

  while (i > 0 && j > 0) {
    if (isEqual(oldSeq[i - 1], newSeq[j - 1])) {
      alignment.push({ oldIdx: i - 1, newIdx: j - 1 });
      i--;
      j--;
    } else {
      const val1 = dp[(i - 1) * stride + j];
      const val2 = dp[i * stride + j - 1];
      if (val1 >= val2) {
        i--;
      } else {
        j--;
      }
    }
  }

  return alignment.reverse();
}

export function splitByBlocks(
  html: string,
): { header: string; headerText: string; content: string; full: string }[] {
  const sections: {
    header: string;
    headerText: string;
    content: string;
    full: string;
  }[] = [];

  let i = 0;
  let lastIndex = 0;
  let nesting = 0;

  const CHUNK_SIZE_TARGET = 5000;

  while (i < html.length) {
    if (html[i] === "<") {
      if (html.substring(i, i + 4) === "<!--") {
        const endComment = html.indexOf("-->", i + 4);
        if (endComment !== -1) {
          i = endComment + 3;
          continue;
        }
      }

      if (html[i + 1] === "/") {
        let j = i + 2;
        while (j < html.length && html[j] !== ">") {
          if (html[j] === '"' || html[j] === "'") {
            const quote = html[j];
            j++;
            while (j < html.length && html[j] !== quote) {
              j++;
            }
          }
          j++;
        }
        if (j < html.length) {
          nesting = Math.max(0, nesting - 1);
          i = j + 1;
          continue;
        }
      } else if (html[i + 1] !== "!" && html[i + 1] !== "?") {
        const tagMatchRegex = /<([a-z0-9-]+)\b/iy;
        tagMatchRegex.lastIndex = i;
        const match = tagMatchRegex.exec(html);
        if (match) {
          const tagName = match[1].toLowerCase();
          const isVoid = HTML_VOID_TAGS.has(tagName);
          let j = i + 1;
          let isSelfClosing = false;
          while (j < html.length) {
            const c = html[j];
            if (c === ">") {
              let k = j - 1;
              while (k > i && /\s/.test(html[k])) {
                k--;
              }
              if (k > i && html[k] === "/") {
                isSelfClosing = true;
              }
              break;
            }
            if (c === '"' || c === "'") {
              const quote = c;
              j++;
              while (j < html.length && html[j] !== quote) {
                j++;
              }
              if (j >= html.length) {
                break;
              }
            }
            j++;
          }
          if (j < html.length) {
            if (!isVoid && !isSelfClosing) {
              nesting++;
            }
            i = j + 1;
            continue;
          }
        }
      }
    }

    i++;

    // Split at top-level block boundaries when we exceed target size
    if (nesting === 0 && (i - lastIndex) >= CHUNK_SIZE_TARGET) {
      const part = html.substring(lastIndex, i);
      sections.push({
        header: "",
        headerText: "",
        content: part,
        full: part,
      });
      lastIndex = i;
    }
  }

  if (lastIndex < html.length) {
    const part = html.substring(lastIndex);
    sections.push({
      header: "",
      headerText: "",
      content: part,
      full: part,
    });
  }

  return sections;
}

/**
 * Splits an HTML fragment into top-level elements and intervening text/whitespace runs
 * without cutting inside nested tags, comments, or quoted attributes.
 */
function splitTopLevelBlocks(html: string): string[] {
  const blocks: string[] = [];
  let i = 0;
  let lastIndex = 0;
  let nesting = 0;
  const len = html.length;

  while (i < len) {
    if (html[i] === "<") {
      if (nesting === 0 && i > lastIndex) {
        blocks.push(html.slice(lastIndex, i));
        lastIndex = i;
      }

      if (html.startsWith("<!--", i)) {
        const endComment = html.indexOf("-->", i + 4);
        if (endComment !== -1) {
          i = endComment + 3;
          if (nesting === 0) {
            blocks.push(html.slice(lastIndex, i));
            lastIndex = i;
          }
          continue;
        }
      }

      if (html[i + 1] === "/") {
        const closeEnd = findOpeningTagEnd(html, i + 2);
        if (closeEnd !== -1) {
          nesting = Math.max(0, nesting - 1);
          i = closeEnd + 1;
          if (nesting === 0) {
            blocks.push(html.slice(lastIndex, i));
            lastIndex = i;
          }
          continue;
        }
      } else if (html[i + 1] !== "!" && html[i + 1] !== "?") {
        const tagMatchRegex = /<([a-z0-9-]+)\b/iy;
        tagMatchRegex.lastIndex = i;
        const match = tagMatchRegex.exec(html);
        if (match) {
          const tagName = match[1].toLowerCase();
          const isVoid = HTML_VOID_TAGS.has(tagName);
          const tagEnd = findOpeningTagEnd(html, i + 1 + match[1].length);
          if (tagEnd !== -1) {
            let k = tagEnd - 1;
            while (k > i && /\s/.test(html[k])) {
              k--;
            }
            const isSelfClosing = k > i && html[k] === "/";
            if (!isVoid && !isSelfClosing) {
              nesting++;
            }
            i = tagEnd + 1;
            if (nesting === 0) {
              blocks.push(html.slice(lastIndex, i));
              lastIndex = i;
            }
            continue;
          }
        }
      }
    }
    i++;
  }

  if (lastIndex < len) {
    blocks.push(html.slice(lastIndex));
  }

  return blocks;
}

function diffBoundedChunks(
  oldHtml: string,
  newHtml: string,
  execute: (old: string, newVal: string) => string,
): string {
  const oldChunks = splitByBlocks(oldHtml);
  const newChunks = splitByBlocks(newHtml);
  const pairCount = Math.min(oldChunks.length, newChunks.length);
  let out = "";
  for (let k = 0; k < pairCount; k++) {
    out += execute(oldChunks[k].full, newChunks[k].full);
  }
  for (let k = pairCount; k < oldChunks.length; k++) {
    out += `<del class="diffdel diff-block">${oldChunks[k].full}</del>`;
  }
  for (let k = pairCount; k < newChunks.length; k++) {
    out += `<ins class="diffins diff-block">${newChunks[k].full}</ins>`;
  }
  return out;
}

function diffUnmatchedFragment(
  oldHtml: string,
  newHtml: string,
  execute: (old: string, newVal: string) => string,
): string {
  if (!oldHtml && !newHtml) {
    return "";
  }
  if (!oldHtml) {
    return /^\s+$/.test(newHtml)
      ? newHtml
      : `<ins class="diffins diff-block">${newHtml}</ins>`;
  }
  if (!newHtml) {
    return /^\s+$/.test(oldHtml)
      ? ""
      : `<del class="diffdel diff-block">${oldHtml}</del>`;
  }
  if (oldHtml === newHtml) {
    return newHtml;
  }

  const DIRECT_EXECUTE_LIMIT = 50000;
  if (oldHtml.length + newHtml.length <= DIRECT_EXECUTE_LIMIT) {
    return execute(oldHtml, newHtml);
  }

  const oldBlocks = splitTopLevelBlocks(oldHtml);
  const newBlocks = splitTopLevelBlocks(newHtml);
  const blockMatches = lcsAlignment(oldBlocks, newBlocks, (a, b) => a === b);

  if (blockMatches.length === 0) {
    return diffBoundedChunks(oldHtml, newHtml, execute);
  }

  const diffGap = (oGap: string, nGap: string) => {
    if (!oGap && !nGap) {
      return "";
    }
    if (!oGap) {
      return /^\s+$/.test(nGap)
        ? nGap
        : `<ins class="diffins diff-block">${nGap}</ins>`;
    }
    if (!nGap) {
      return /^\s+$/.test(oGap)
        ? ""
        : `<del class="diffdel diff-block">${oGap}</del>`;
    }
    if (oGap.length + nGap.length <= DIRECT_EXECUTE_LIMIT) {
      return execute(oGap, nGap);
    }
    return diffBoundedChunks(oGap, nGap, execute);
  };

  let out = "";
  let lastOld = 0;
  let lastNew = 0;

  for (const m of blockMatches) {
    const oGap = oldBlocks.slice(lastOld, m.oldIdx).join("");
    const nGap = newBlocks.slice(lastNew, m.newIdx).join("");
    out += diffGap(oGap, nGap);
    out += newBlocks[m.newIdx];
    lastOld = m.oldIdx + 1;
    lastNew = m.newIdx + 1;
  }

  const tailOld = oldBlocks.slice(lastOld).join("");
  const tailNew = newBlocks.slice(lastNew).join("");
  out += diffGap(tailOld, tailNew);

  return out;
}

/**
 * Performs a chunked diff by splitting input into sections and aligning them.
 */
export function chunkedExecute(
  oldHtml: string,
  newHtml: string,
  execute: (old: string, newVal: string) => string,
): string {
  const oldSections = splitBySections(oldHtml);
  const newSections = splitBySections(newHtml);

  const oldHasHeaders = oldSections.some((s) => s.header !== "");
  const newHasHeaders = newSections.some((s) => s.header !== "");

  // When only one side has headers (e.g. a heading was added to a headerless doc),
  // aligning by section headers would either fail completely or split the headerless side
  // against only the preamble. Delegate directly to top-level block alignment instead.
  if (oldHasHeaders !== newHasHeaders || (!oldHasHeaders && !newHasHeaders)) {
    return diffUnmatchedFragment(oldHtml, newHtml, execute);
  }

  // Align by header text, and align leading preambles (header === "" on both sides).
  const matches = lcsAlignment(
    oldSections,
    newSections,
    (a, b) => {
      if (a.header === "" && b.header === "") {
        return true;
      }
      return a.headerText !== "" && a.headerText === b.headerText;
    },
  );

  let result = "";
  let lastOld = 0;
  let lastNew = 0;

  for (const match of matches) {
    const oldGap = oldSections
      .slice(lastOld, match.oldIdx)
      .map((s) => s.full)
      .join("");
    const newGap = newSections
      .slice(lastNew, match.newIdx)
      .map((s) => s.full)
      .join("");
    result += diffUnmatchedFragment(oldGap, newGap, execute);

    // Diff the matched section (including header changes such as h2 -> h3)
    const o = oldSections[match.oldIdx];
    const n = newSections[match.newIdx];

    if (o.full === n.full) {
      result += n.full;
    } else {
      const diffHeader =
        o.header === n.header
          ? n.header
          : diffUnmatchedFragment(o.header, n.header, execute);
      const diffContent =
        o.content === n.content
          ? n.content
          : diffUnmatchedFragment(o.content, n.content, execute);
      result += diffHeader + diffContent;
    }

    lastOld = match.oldIdx + 1;
    lastNew = match.newIdx + 1;
  }

  const tailOld = oldSections
    .slice(lastOld)
    .map((s) => s.full)
    .join("");
  const tailNew = newSections
    .slice(lastNew)
    .map((s) => s.full)
    .join("");
  result += diffUnmatchedFragment(tailOld, tailNew, execute);

  return result;
}

export function replaceLineAttributesWithTokens(html: string): {
  html: string;
  tokens: Record<string, string>;
} {
  const tokens: Record<string, string> = {};
  // Regex to find data-line or data-line-end attributes (supporting both double and single quotes)
  const regex = /(\s?data-line(?:-end)?=(?:"[^"]*"|'[^']*'))/g;
  const result = html.replace(regex, (match) => {
    return createToken(match, "ATTR", tokens);
  });
  return { html: result, tokens };
}

/**
 * Orchestrates the initial structural diffing pipeline on a raw diff HTML string,
 * typically run BEFORE token restoration.
 */
export function applyPreRestorePipeline(html: string): string {
  let result = html;
  result = fixInvalidNesting(result);
  result = normalizeListContainerChanges(result);
  result = consolidateBlockDiffs(result);
  result = flattenDiffNesting(result);
  result = cleanupCheckboxArtifacts(result);
  return result;
}

/**
 * Orchestrates the full structural diffing pipeline on specialized or restored HTML.
 */
export function applyStructuralDiffPipeline(
  html: string,
  execute: (old: string, newVal: string) => string,
  allTokens: Record<string, string> = {},
): string {
  let result = html;
  result = balanceDiffTags(result);
  result = splitConsolidatedDiffs(result);

  const skipRefinementExecute = (
    old: string,
    newVal: string,
    options: { tokenizeListContainers?: boolean } = {},
  ) =>
    diffHtmlFragments(old, newVal, execute, {
      allTokens,
      skipRefinement: true,
      tokenizeListContainers: options.tokenizeListContainers,
    });

  result = refineBlockDiffs(result, skipRefinementExecute, allTokens);
  result = consolidateBlockDiffs(result);
  result = wrapHeadingPrefixes(result);
  result = extractSharedReparentedLists(result);
  result = markGhostListItems(result);
  result = consolidateWrappedItems(result);
  result = fixInvalidNesting(result);
  result = normalizeListContainerChanges(result);
  result = flattenDiffNesting(result);
  result = cleanupUnbalancedDiffTags(result);
  result = labelBlockDiffTags(result);
  return result;
}

interface DiffTagToken {
  start: number;
  end: number;
  tagName: "ins" | "del";
  isClosing: boolean;
  isSelfClosing: boolean;
}

function scanDiffTagTokens(html: string): DiffTagToken[] {
  const tokens: DiffTagToken[] = [];
  let i = 0;
  const len = html.length;

  while (i < len) {
    if (html[i] !== "<") {
      const nextLt = html.indexOf("<", i + 1);
      if (nextLt === -1) {
        break;
      }
      i = nextLt;
      continue;
    }

    if (html.startsWith("<!--", i)) {
      const commentEnd = html.indexOf("-->", i + 4);
      if (commentEnd === -1) {
        break;
      }
      i = commentEnd + 3;
      continue;
    }

    const isClosing = html[i + 1] === "/";
    const nameStart = isClosing ? i + 2 : i + 1;
    if (nameStart + 3 <= len) {
      const candidate = html.slice(nameStart, nameStart + 3).toLowerCase();
      const afterChar = html[nameStart + 3];
      if (
        (candidate === "ins" || candidate === "del") &&
        (!afterChar || /[\s/>]/.test(afterChar))
      ) {
        const tagEnd = findOpeningTagEnd(html, nameStart + 3);
        if (tagEnd === -1) {
          break;
        }
        let isSelfClosing = false;
        if (!isClosing) {
          let k = tagEnd - 1;
          while (k >= nameStart + 3 && /\s/.test(html[k])) {
            k--;
          }
          isSelfClosing = k >= nameStart + 3 && html[k] === "/";
        }
        tokens.push({
          start: i,
          end: tagEnd + 1,
          tagName: candidate,
          isClosing,
          isSelfClosing,
        });
        i = tagEnd + 1;
        continue;
      }
    }

    if (/[a-zA-Z!/]/.test(html[i + 1] || "")) {
      const tagEnd = findOpeningTagEnd(html, i + 1);
      if (tagEnd === -1) {
        break;
      }
      i = tagEnd + 1;
      continue;
    }

    i++;
  }

  return tokens;
}

/**
 * Final cleanup for unbalanced or redundant diff tags that might be
 * introduced during structural manipulation.
 */
export function balanceDiffTags(html: string): string {
  if (!/<(?:\/)?(?:ins|del)\b/i.test(html)) {
    return html;
  }

  const stack: string[] = [];
  const tokens = scanDiffTagTokens(html);
  let lastIndex = 0;
  let balanced = "";

  for (const tok of tokens) {
    if (tok.isSelfClosing) {
      continue;
    }

    if (tok.isClosing) {
      if (stack.length > 0 && stack[stack.length - 1] === tok.tagName) {
        stack.pop();
        balanced += html.substring(lastIndex, tok.end);
      } else if (stack.includes(tok.tagName)) {
        // Crossed closing tag (e.g. <ins><del>...</ins></del>):
        // Emit text before this closing tag, then close inner tags down to tok.tagName
        balanced += html.substring(lastIndex, tok.start);
        while (stack.length > 0) {
          const popped = stack.pop()!;
          balanced += `</${popped}>`;
          if (popped === tok.tagName) {
            break;
          }
        }
      } else {
        // Stray closing tag - ignore and only include the text before it
        balanced += html.substring(lastIndex, tok.start);
      }
      lastIndex = tok.end;
    } else {
      stack.push(tok.tagName);
      balanced += html.substring(lastIndex, tok.end);
      lastIndex = tok.end;
    }
  }
  balanced += html.substring(lastIndex);

  // Close any remaining open tags
  while (stack.length > 0) {
    const tag = stack.pop();
    balanced += `</${tag}>`;
  }

  return balanced;
}

const BLOCK_BOUNDARY_TAGS =
  "p|div|section|blockquote|pre|h[1-6]|li|ul|ol|dl|dt|dd|table|thead|tbody|tr|td|th|hr";

function isBlockBoundaryBefore(html: string, index: number): boolean {
  const before = html.slice(0, index).trimEnd();
  if (before.length === 0) {
    return true;
  }
  return new RegExp(`</?(?:${BLOCK_BOUNDARY_TAGS})(?:\\s[^>]*)?>$`, "i").test(
    before,
  );
}

function isBlockBoundaryAfter(html: string, index: number): boolean {
  const after = html.slice(index).trimStart();
  if (after.length === 0) {
    return true;
  }
  return new RegExp(`^</?(?:${BLOCK_BOUNDARY_TAGS})(?:\\s|/?>)`, "i").test(
    after,
  );
}

function isAtBlockBoundary(
  html: string,
  start: number,
  end: number,
): boolean {
  return isBlockBoundaryBefore(html, start) || isBlockBoundaryAfter(html, end);
}

export function cleanupUnbalancedDiffTags(html: string): string {
  // Protect pre/code blocks from having whitespace/newline diff tags stripped,
  // while splitting any diff tags that cross <pre> / </pre> boundaries so no crossed tags are emitted.
  const preBlocks: string[] = [];
  const maskPreBlocks = (input: string): string => {
    if (!/<pre\b/i.test(input)) {
      return input;
    }
    const out: string[] = [];
    let cursor = 0;
    const preOpenRe = /<pre(?=[\s/>])/gi;
    const outerStack: Array<{ tagName: "ins" | "del"; openTag: string }> = [];

    const applyDiffTokensToStack = (
      slice: string,
      stack: Array<{ tagName: "ins" | "del"; openTag: string }>,
    ) => {
      for (const tok of scanDiffTagTokens(slice)) {
        if (tok.isSelfClosing) {
          continue;
        }
        if (!tok.isClosing) {
          stack.push({
            tagName: tok.tagName,
            openTag: slice.slice(tok.start, tok.end),
          });
        } else {
          const matchIdx = stack.map((e) => e.tagName).lastIndexOf(tok.tagName);
          if (matchIdx !== -1) {
            stack.splice(matchIdx);
          }
        }
      }
    };

    while (cursor < input.length) {
      preOpenRe.lastIndex = cursor;
      const m = preOpenRe.exec(input);
      if (!m) {
        out.push(input.slice(cursor));
        break;
      }

      const preStart = m.index;
      const preTagEnd = findOpeningTagEnd(input, preStart);
      if (preTagEnd === -1) {
        out.push(input.slice(cursor));
        break;
      }

      // Skip self-closing <pre />
      let k = preTagEnd - 1;
      while (k > preStart && /\s/.test(input[k])) {
        k--;
      }
      if (input[k] === "/") {
        const chunk = input.slice(cursor, preTagEnd + 1);
        applyDiffTokensToStack(chunk, outerStack);
        out.push(chunk);
        cursor = preTagEnd + 1;
        continue;
      }

      const preCloseEnd = findClosing(input, preStart, "pre");
      if (preCloseEnd === -1) {
        out.push(input.slice(cursor));
        break;
      }

      const preCloseStart = input.lastIndexOf("</", preCloseEnd - 1);
      if (preCloseStart <= preTagEnd) {
        const chunk = input.slice(cursor, preCloseEnd);
        applyDiffTokensToStack(chunk, outerStack);
        out.push(chunk);
        cursor = preCloseEnd;
        continue;
      }

      const preGap = input.slice(cursor, preStart);
      applyDiffTokensToStack(preGap, outerStack);

      const openPreTag = input.slice(preStart, preTagEnd + 1);
      const closePreTag = input.slice(preCloseStart, preCloseEnd);
      const rawInner = input
        .slice(preTagEnd + 1, preCloseStart)
        .replace(/<(ins|del)\b[^>]*><\/\1>/gi, "");

      // Check whether inner closes an outer diff tag or leaves diff tags open at </pre>
      let innerEffective = rawInner;
      let hasStrayCloseFromOuter = false;
      const innerCheckStack: Array<"ins" | "del"> = [];
      for (const tok of scanDiffTagTokens(rawInner)) {
        if (tok.isSelfClosing) {
          continue;
        }
        if (!tok.isClosing) {
          innerCheckStack.push(tok.tagName);
        } else if (
          innerCheckStack.length > 0 &&
          innerCheckStack[innerCheckStack.length - 1] === tok.tagName
        ) {
          innerCheckStack.pop();
        } else if (innerCheckStack.includes(tok.tagName)) {
          while (innerCheckStack.length > 0) {
            if (innerCheckStack.pop() === tok.tagName) {
              break;
            }
          }
        } else {
          hasStrayCloseFromOuter = true;
        }
      }

      out.push(preGap);

      if (hasStrayCloseFromOuter && outerStack.length > 0) {
        // Split outer diff tag before <pre> and reopen inside <pre>
        for (let s = outerStack.length - 1; s >= 0; s--) {
          out.push(`</${outerStack[s].tagName}>`);
        }
        innerEffective =
          outerStack.map((e) => e.openTag).join("") + rawInner;
        outerStack.length = 0;
      }

      // Determine unclosed diff tags inside innerEffective that leave </pre>
      const leakedFromPre: Array<{ tagName: "ins" | "del"; openTag: string }> = [];
      applyDiffTokensToStack(innerEffective, leakedFromPre);

      const balancedInner = balanceDiffTags(innerEffective);
      const token = `__PRE_CLEANUP_${preBlocks.length}_TOKEN__`;
      preBlocks.push(`${openPreTag}${balancedInner}${closePreTag}`);
      out.push(token);

      // Reopen tags that crossed out of </pre> only if a matching stray close exists after </pre>
      if (leakedFromPre.length > 0) {
        const tail = input.slice(preCloseEnd);
        const tailTokens = scanDiffTagTokens(tail);
        const tailDepth: Record<"ins" | "del", number> = { ins: 0, del: 0 };
        let hasStrayInsClose = false;
        let hasStrayDelClose = false;
        for (const tt of tailTokens) {
          if (tt.isSelfClosing) {
            continue;
          }
          if (!tt.isClosing) {
            tailDepth[tt.tagName]++;
          } else if (tailDepth[tt.tagName] > 0) {
            tailDepth[tt.tagName]--;
          } else if (tt.tagName === "ins") {
            hasStrayInsClose = true;
          } else {
            hasStrayDelClose = true;
          }
          if (hasStrayInsClose && hasStrayDelClose) {
            break;
          }
        }
        for (const entry of leakedFromPre) {
          if (
            (entry.tagName === "ins" && hasStrayInsClose) ||
            (entry.tagName === "del" && hasStrayDelClose)
          ) {
            out.push(entry.openTag);
            outerStack.push(entry);
          }
        }
      }

      cursor = preCloseEnd;
    }

    return out.join("");
  };

  const maskedHtml = maskPreBlocks(html);

  // Fix cases like <section></del></ins> which happen if htmldiff gets confused by fragments
  let result = maskedHtml.replace(/<section>\s*<\/del>\s*<\/ins>/gi, "<section>");
  result = result.replace(/<section>\s*<\/ins>\s*<\/del>/gi, "<section>");

  // Balance all <ins> and <del> tags (including crossed closing tags)
  result = balanceDiffTags(result);

  // Flatten any nested <ins>/<del> pairs exposed by balancing crossed closing tags
  result = flattenDiffNesting(result);

  // Remove strictly empty diff tags everywhere
  result = result.replace(/<(ins|del)\b[^>]*><\/\1>/gi, "");

  // Collapse adjacent opposite-polarity whitespace-only diff tags in running text
  // into a single plain space (both sides have a separator there), while removing
  // them at block boundaries where whitespace separates nothing.
  result = result.replace(
    /<del\b[^>]*>\s+<\/del>\s*<ins\b[^>]*>\s+<\/ins>|<ins\b[^>]*>\s+<\/ins>\s*<del\b[^>]*>\s+<\/del>/gi,
    (match, offset: number, full: string) =>
      isAtBlockBoundary(full, offset, offset + match.length) ? "" : " ",
  );

  // Remove remaining whitespace-only diff tags only at block boundaries;
  // keep them inside running text so words separated by a changed space/newline
  // do not merge together in either pane.
  result = result.replace(
    /<(ins|del)\b[^>]*>\s+<\/\1>/gi,
    (match, _tag: string, offset: number, full: string) =>
      isAtBlockBoundary(full, offset, offset + match.length) ? "" : match,
  );

  // Final balance pass in case empty tag removal exposed an outer pair
  result = balanceDiffTags(result);

  // Restore protected pre blocks
  for (let i = 0; i < preBlocks.length; i++) {
    result = result.replace(`__PRE_CLEANUP_${i}_TOKEN__`, () => preBlocks[i]);
  }

  return result;
}

/**
 * Removes logically impossible nested diff tags (e.g., <del><ins>...</ins></del>).
 * htmldiff sometimes produces these when comparing complex block changes.
 * In split mode, the outer <del> hides the inner <ins> on the right pane,
 * causing content to disappear.
 */

/**
 * Checks in O(N) linear time whether there are any nested <del> or <ins> tags.
 * If depth never reaches 2, no flattening is needed.
 */
export function hasDiffNesting(html: string): boolean {
  const tagRegex = /<(\/)?(del|ins)\b/gi;
  let depth = 0;
  let m: RegExpExecArray | null;
  while ((m = tagRegex.exec(html)) !== null) {
    const isClose = m[1] === "/";
    if (!isClose) {
      depth++;
      if (depth >= 2) {
        return true;
      }
    } else if (depth > 0) {
      depth--;
    }
  }
  return false;
}

/**
 * Flattens nested <del> and <ins> tags to prevent UI rendering bugs where one tag hides another,
 * causing content to disappear.
 */
export function flattenDiffNesting(html: string): string {
  // Fast path: if there is no nesting, return immediately in O(N) time.
  if (!hasDiffNesting(html)) {
    return html;
  }

  const mergeDiffBlockAttr = (
    targetAttrs: string,
    sourceAttrs: string,
  ): string => {
    if (
      !sourceAttrs.includes("diff-block") ||
      targetAttrs.includes("diff-block")
    ) {
      return targetAttrs;
    }
    if (targetAttrs.includes('class="')) {
      return targetAttrs.replace('class="', 'class="diff-block ');
    }
    return targetAttrs + ' class="diff-block"';
  };

  const isPureSingleChild = (
    input: string,
    childIdx: number,
    childEnd: number,
  ): boolean =>
    !input.slice(0, childIdx).trim() && !input.slice(childEnd).trim();

  const flattenInside = (
    input: string,
    outerTag: "del" | "ins",
    outerAttrs: string,
  ): string => {
    const out: string[] = [];
    let activeAttrs = outerAttrs;
    let buffer = "";
    let cursor = 0;
    const tagRe = /<(del|ins)(?=[\s>])/gi;

    const flushBuffer = () => {
      if (!buffer) {
        return;
      }
      if (buffer.trim()) {
        out.push(`<${outerTag}${activeAttrs}>${buffer}</${outerTag}>`);
      } else {
        out.push(buffer);
      }
      buffer = "";
    };

    const appendSameType = (
      innerHtml: string,
      innerAttrs: string,
      pureWrap: boolean,
    ) => {
      if (pureWrap) {
        activeAttrs = mergeDiffBlockAttr(
          innerAttrs.trim() ? innerAttrs : activeAttrs,
          innerAttrs.trim() ? activeAttrs : innerAttrs,
        );
      } else {
        activeAttrs = mergeDiffBlockAttr(activeAttrs, innerAttrs);
      }

      if (!/<(?:del|ins)(?=[\s>])/i.test(innerHtml)) {
        buffer += innerHtml;
        return;
      }

      // Scan nested diff tags inside the unwrapped same-type child
      let subCursor = 0;
      const subRe = /<(del|ins)(?=[\s>])/gi;
      while (subCursor < innerHtml.length) {
        subRe.lastIndex = subCursor;
        const sm = subRe.exec(innerHtml);
        if (!sm) {
          buffer += innerHtml.slice(subCursor);
          break;
        }
        const sIdx = sm.index;
        const sTag = sm[1].toLowerCase() as "del" | "ins";
        const sTagEnd = findOpeningTagEnd(innerHtml, sIdx);
        if (sTagEnd === -1) {
          buffer += innerHtml.slice(subCursor);
          break;
        }
        const sCloseEnd = findClosing(innerHtml, sIdx, sTag);
        if (sCloseEnd === -1) {
          buffer += innerHtml.slice(subCursor, sTagEnd + 1);
          subCursor = sTagEnd + 1;
          continue;
        }
        const sParts = extractBalancedInner(
          innerHtml,
          sIdx,
          sTagEnd,
          sCloseEnd,
          sTag.length,
        );
        if (!sParts) {
          subCursor = sCloseEnd;
          continue;
        }
        buffer += innerHtml.slice(subCursor, sIdx);
        const sAttrs = sParts.attrs;
        const sInner = sParts.inner;
        if (sTag === outerTag) {
          appendSameType(sInner, sAttrs, false);
        } else {
          flushBuffer();
          out.push(flattenInside(sInner, sTag, sAttrs));
        }
        subCursor = sCloseEnd;
      }
    };

    while (cursor < input.length) {
      tagRe.lastIndex = cursor;
      const m = tagRe.exec(input);
      if (!m) {
        buffer += input.slice(cursor);
        break;
      }

      const idx = m.index;
      const tag = m[1].toLowerCase() as "del" | "ins";
      const tagEnd = findOpeningTagEnd(input, idx);
      if (tagEnd === -1) {
        buffer += input.slice(cursor);
        break;
      }
      const closeEnd = findClosing(input, idx, tag);
      if (closeEnd === -1) {
        buffer += input.slice(cursor, tagEnd + 1);
        cursor = tagEnd + 1;
        continue;
      }

      const innerParts = extractBalancedInner(
        input,
        idx,
        tagEnd,
        closeEnd,
        tag.length,
      );
      if (!innerParts) {
        buffer += input.slice(cursor, idx);
        if (tag !== outerTag) {
          flushBuffer();
          out.push(input.slice(idx, closeEnd));
        }
        cursor = closeEnd;
        continue;
      }
      buffer += input.slice(cursor, idx);
      const attrs = innerParts.attrs;
      const inner = innerParts.inner;
      const pureWrap = isPureSingleChild(input, idx, closeEnd);

      if (tag === outerTag) {
        appendSameType(inner, attrs, pureWrap);
      } else {
        const mergedChildAttrs = pureWrap
          ? mergeDiffBlockAttr(attrs, activeAttrs)
          : attrs;
        flushBuffer();
        out.push(flattenInside(inner, tag, mergedChildAttrs));
      }
      cursor = closeEnd;
    }

    flushBuffer();
    return out.join("");
  };

  const topOut: string[] = [];
  let cursor = 0;
  const topRe = /<(del|ins)(?=[\s>])/gi;

  while (cursor < html.length) {
    topRe.lastIndex = cursor;
    const m = topRe.exec(html);
    if (!m) {
      topOut.push(html.slice(cursor));
      break;
    }
    const idx = m.index;
    const tag = m[1].toLowerCase() as "del" | "ins";
    const tagEnd = findOpeningTagEnd(html, idx);
    if (tagEnd === -1) {
      topOut.push(html.slice(cursor));
      break;
    }
    const closeEnd = findClosing(html, idx, tag);
    if (closeEnd === -1) {
      topOut.push(html.slice(cursor, tagEnd + 1));
      cursor = tagEnd + 1;
      continue;
    }
    const topParts = extractBalancedInner(
      html,
      idx,
      tagEnd,
      closeEnd,
      tag.length,
    );
    if (!topParts) {
      topOut.push(html.slice(cursor, closeEnd));
      cursor = closeEnd;
      continue;
    }
    topOut.push(html.slice(cursor, idx));
    const attrs = topParts.attrs;
    const inner = topParts.inner;
    if (/<(?:del|ins)(?=[\s>])/i.test(inner)) {
      topOut.push(flattenInside(inner, tag, attrs));
    } else {
      topOut.push(html.slice(idx, closeEnd));
    }
    cursor = closeEnd;
  }

  return topOut.join("");
}

/**
 * Splits diff wrappers (ins/del) that contain multiple top-level blocks.
 * This ensures that refineBlockDiffs can match individual blocks correctly.
 */
export function splitConsolidatedDiffs(html: string): string {
  const blockTagRegex =
    /^<(h[1-6]|p|blockquote|pre|div|table|ul|ol|dl|section)(?=[\s/>])/i;

  // First, look for pairs of <del> and <ins> that both contain multiple top-level blocks.
  // Uses findClosing() depth tracking so nested blocks (e.g. nested <div>, <ul>, <blockquote>)
  // are never truncated at their first inner closing tag.
  let result = (() => {
    const out: string[] = [];
    let cursor = 0;
    const delOpenRegex = /<del\b/gi;

    while (cursor < html.length) {
      delOpenRegex.lastIndex = cursor;
      const dm = delOpenRegex.exec(html);
      if (!dm) {
        out.push(html.slice(cursor));
        break;
      }

      const delIdx = dm.index;
      const delTagEnd = findOpeningTagEnd(html, delIdx);
      if (delTagEnd === -1) {
        out.push(html.slice(cursor));
        break;
      }
      const delCloseEnd = findClosing(html, delIdx, "del");
      if (delCloseEnd === -1) {
        out.push(html.slice(cursor, delTagEnd + 1));
        cursor = delTagEnd + 1;
        continue;
      }

      const delInnerParts = extractBalancedInner(
        html,
        delIdx,
        delTagEnd,
        delCloseEnd,
        3,
      );
      if (!delInnerParts) {
        out.push(html.slice(cursor, delCloseEnd));
        cursor = delCloseEnd;
        continue;
      }
      const delAttrs = delInnerParts.attrs;
      const delContent = delInnerParts.inner;

      const afterDel = html.slice(delCloseEnd);
      const insMatch = afterDel.match(/^(\s*)<ins\b/i);
      if (!insMatch) {
        out.push(html.slice(cursor, delCloseEnd));
        cursor = delCloseEnd;
        continue;
      }

      const insIdx = delCloseEnd + insMatch[1].length;
      const insTagEnd = findOpeningTagEnd(html, insIdx);
      if (insTagEnd === -1) {
        out.push(html.slice(cursor, delCloseEnd));
        cursor = delCloseEnd;
        continue;
      }
      const insCloseEnd = findClosing(html, insIdx, "ins");
      if (insCloseEnd === -1) {
        out.push(html.slice(cursor, delCloseEnd));
        cursor = delCloseEnd;
        continue;
      }

      const insInnerParts = extractBalancedInner(
        html,
        insIdx,
        insTagEnd,
        insCloseEnd,
        3,
      );
      if (!insInnerParts) {
        out.push(html.slice(cursor, delCloseEnd));
        cursor = delCloseEnd;
        continue;
      }
      const insAttrs = insInnerParts.attrs;
      const insContent = insInnerParts.inner;

      const delParts = extractTopLevelTagSequence(delContent, blockTagRegex);
      const insParts = extractTopLevelTagSequence(insContent, blockTagRegex);

      if (
        delParts &&
        insParts &&
        delParts.length > 1 &&
        insParts.length > 1 &&
        delParts.length === insParts.length
      ) {
        out.push(html.slice(cursor, delIdx));
        out.push(
          delParts
            .map((p, i) => `<del${delAttrs}>${p.full}</del><ins${insAttrs}>${insParts[i].full}</ins>`)
            .join("\n"),
        );
        cursor = insCloseEnd;
      } else {
        out.push(html.slice(cursor, delCloseEnd));
        cursor = delCloseEnd;
      }
    }

    return out.join("");
  })();

  // Fallback for single tags or unbalanced tags: split them normally
  const diffTags = ["ins", "del"] as const;
  diffTags.forEach((tagName) => {
    const out: string[] = [];
    let cursor = 0;
    const openRegex = new RegExp(`<${tagName}(?=[\\s>])`, "gi");

    while (cursor < result.length) {
      openRegex.lastIndex = cursor;
      const m = openRegex.exec(result);
      if (!m) {
        out.push(result.slice(cursor));
        break;
      }

      const idx = m.index;
      const tagEnd = findOpeningTagEnd(result, idx);
      if (tagEnd === -1) {
        out.push(result.slice(cursor));
        break;
      }
      const closeEnd = findClosing(result, idx, tagName);
      if (closeEnd === -1) {
        out.push(result.slice(cursor, tagEnd + 1));
        cursor = tagEnd + 1;
        continue;
      }

      const innerParts = extractBalancedInner(
        result,
        idx,
        tagEnd,
        closeEnd,
        tagName.length,
      );
      if (!innerParts) {
        out.push(result.slice(cursor, closeEnd));
        cursor = closeEnd;
        continue;
      }
      const attrs = innerParts.attrs;
      const content = innerParts.inner;
      const parts = extractTopLevelTagSequence(content, blockTagRegex);

      out.push(result.slice(cursor, idx));
      if (parts && parts.length > 1) {
        out.push(
          parts
            .map((p) => `<${tagName}${attrs}>${p.full}</${tagName}>`)
            .join("\n"),
        );
      } else {
        out.push(result.slice(idx, closeEnd));
      }
      cursor = closeEnd;
    }

    result = out.join("");
  });

  return result;
}

export function consolidateWrappedItems(html: string): string {
  // Fix <p><ins>...</ins></p> -> <ins><p>...</p></ins>
  // Robust against whitespace and attributes
  // Note: We intentionally EXCLUDE <li> here because <ul><ins><li> is invalid HTML
  // and breaks sibling selectors like li + li. List items are handled via
  // markGhostListItems and data-all-inserted attributes instead.
  return html.replace(
    /<(h[1-6]|p|blockquote)([^>]*)>\s*<(ins|del)[^>]*>\s*([\s\S]*?)\s*<\/\3>\s*<\/\1>/gi,
    (match, tag, attrs, type, content) => {
      // Ensure we don't wrap twice
      if (match.includes("diff-block")) {
        return match;
      }
      // Safety guard: ensure content does not contain additional unclosed/nested diff tags
      // which indicates multiple diff tags inside the block rather than the entire block being wrapped
      if (/<(ins|del)\b/i.test(content) || /<\/(ins|del)>/i.test(content)) {
        return match;
      }
      const diffClass = type === "ins" ? "diffins" : "diffdel";
      return `<${type} class="${diffClass}"><${tag}${attrs}>${content}</${tag}></${type}>`;
    },
  );
}

/**
 * Masks attributes on block tags with a data-attr="MASKED" placeholder.
 */
/**
 * Masks attributes on block tags with a content-based hash placeholder.
 * This allows htmldiff to match blocks even if line numbers change,
 * while preserving the original attributes in a pool.
 */
export function maskBlockAttributes(
  html: string,
  providedToken?: string,
): {
  masked: string;
  attributes: string[];
  token: string;
  attributePools: Record<string, string[]>;
} {
  const attributePools: Record<string, string[]> = {};
  const blockTags =
    "h[1-6]|p|blockquote|pre|div|table|ul|ol|dl|section|li|tr|th|td|img";

  const token =
    providedToken ||
    `data-attr-masked-${Math.random().toString(36).substring(2, 10)}`;
  const escapedToken = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  // Exclude already masked tags (both hyphenated default and camelCase provided tokens)
  // and use quote-aware scanning so '>' inside attribute values does not corrupt tags.
  const regex = new RegExp(
    `(<(?:${blockTags}))(\\s+(?!data-attr-masked-|${escapedToken})(?:[^>"']|"[^"]*"|'[^']*')*?)(>)`,
    "gi",
  );

  const masked = html.replace(regex, (match, tag, attrs, close, _offset) => {
    // Normalize attributes for hashing by stripping volatile parts (data-line)
    const normalized = attrs.replace(/\s*data-line(-end)?=(?:"[^"]*"|'[^']*')/g, "").trim();

    // Include the tag name, normalized attributes, and a small snippet of the
    // following content in the hash. This helps htmldiff align the correct blocks
    // and prevents attribute pool drift when blocks are reordered or inserted.
    const tagName = tag.substring(1).toLowerCase();

    const snippet = html
      .substring(_offset + match.length, _offset + match.length + 20)
      .replace(/\s+/g, " ");

    const hash = crypto
      .createHash("md5")
      .update(`${tagName}|${normalized}|${snippet}`)
      .digest("hex")
      .substring(0, 8);

    const key = `${token}x${hash}`;
    if (!attributePools[key]) {
      attributePools[key] = [];
    }
    attributePools[key].push(attrs.replace(/^\s+/, ""));

    return `${tag} ${key}="true"${close}`;
  });

  return { masked, attributes: [], token, attributePools };
}

/**
 * Restores the original attributes into the diff HTML using the attribute pools.
 */
export function restoreBlockAttributes(
  diffHtml: string,
  oldPools: Record<string, string[]>,
  newPools: Record<string, string[]>,
  token: string,
): string {
  // We need to keep track of how many times each hash has been used on each side
  const oldCounters: Record<string, number> = {};
  const newCounters: Record<string, number> = {};

  // Combined regex to track state and find tokens in one pass
  // Group 1: Opening ins/del tags
  // Group 2: Closing ins/del tags
  // Group 3: The attribute token itself
  // Group 4: The hash from the token (sub-group of 3)
  const combinedRegex = new RegExp(
    `(<(?:ins|del)\\b[^>]*>)|(<\\/\\s*(?:ins|del)\\b[^>]*>)|(${token}x([a-f0-9]{8})="true")`,
    "gi",
  );

  const tagStack: ("ins" | "del")[] = [];

  return diffHtml.replace(
    combinedRegex,
    (match, openTag, closeTag, tokenMatch, hash) => {
      if (openTag) {
        const lower = openTag.toLowerCase();
        if (lower.startsWith("<ins")) {
          tagStack.push("ins");
        } else if (lower.startsWith("<del")) {
          tagStack.push("del");
        }
        return match;
      }

      if (closeTag) {
        const lower = closeTag.toLowerCase();
        if (lower.startsWith("</ins")) {
          const idx = tagStack.lastIndexOf("ins");
          if (idx !== -1) {
            tagStack.splice(idx, 1);
          }
        } else if (lower.startsWith("</del")) {
          const idx = tagStack.lastIndexOf("del");
          if (idx !== -1) {
            tagStack.splice(idx, 1);
          }
        }
        return match;
      }

      if (tokenMatch) {
        const key = `${token}x${hash}`;
        let res;
        const inDel = tagStack.includes("del");
        const inIns = tagStack.includes("ins");
        
        const isOnlyInOld = oldPools[key] && (!newPools[key] || newPools[key].length === 0);
        const isOnlyInNew = newPools[key] && (!oldPools[key] || oldPools[key].length === 0);

        if (inDel || isOnlyInOld) {
          const idx = oldCounters[key] || 0;
          const pool = oldPools[key] || [];
          res = pool[idx] || pool[pool.length - 1] || "";
          oldCounters[key] = idx + 1;
        } else {
          // For shared or inserted, we prefer New attributes
          const idx = newCounters[key] || 0;
          const pool = newPools[key] || [];
          res = pool[idx] || pool[pool.length - 1] || "";
          newCounters[key] = idx + 1;

          // Also increment old counter if shared to keep them "aligned" where possible
          if (!inIns && !isOnlyInNew) {
            oldCounters[key] = (oldCounters[key] || 0) + 1;
          }
        }
        return res;
      }

      return match;
    },
  );
}

/**
 * Tokenization logic.
 */
export function replaceComplexBlocksWithTokens(
  html: string,
  options: {
    tokenizeListContainers?: boolean;
    tokenizeCodeBlocks?: boolean;
    tokenizeMarpSections?: boolean;
  } = {},
): {
  html: string;
  tokens: Record<string, string>;
} {
  const tokens: Record<string, string> = {};
  return replaceBalancedTags(html, tokens, {
    tokenizeListContainers: options.tokenizeListContainers,
    tokenizeCodeBlocks: options.tokenizeCodeBlocks ?? true,
    tokenizeMarpSections: options.tokenizeMarpSections ?? true,
  });
}

export function materializeCheckboxes(html: string): {
  html: string;
  tokens: Record<string, string>;
} {
  const tokens: Record<string, string> = {};
  const regex = /<input[^>]+class="task-list-item-checkbox"[^>]*>/gi;

  let index = 0;
  const result = html.replace(regex, (match) => {
    const isChecked = /\bchecked\b/i.test(match);
    const state = isChecked ? "CHECKED" : "UNCHECKED";

    // Use a hash of the content to ensure consistency, but also an index to distinguish
    // identical checkboxes on different lines.
    const hash = crypto
      .createHash("md5")
      .update(match)
      .digest("hex")
      .substring(0, 8);
    const token = `TKCB${index}H${hash}S${state}`;

    tokens[token] = match;
    index++;
    return token;
  });

  return { html: result, tokens };
}

export function replaceBalancedTags(
  html: string,
  tokens: Record<string, string>,
  options: {
    tokenizeListContainers?: boolean;
    tokenizeCodeBlocks?: boolean;
    tokenizeMarpSections?: boolean;
  } = {},
): { html: string; tokens: Record<string, string> } {
  let result = "";
  let i = 0;

  // Use sticky regexes (no ^ anchor so lastIndex = i works at any offset) to stay O(N)
  const listRegex =
    /<(ol|ul|dl|table)(?=\s|>)(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?>/iy;
  const katexTagStartRegex = /<(p|div|span)(?=\s)/iy;

  while (i < html.length) {
    if (html.startsWith('<div class="mermaid"', i)) {
      const start = i;
      const end = findClosing(html, i, "div");
      if (end > -1) {
        const content = html.substring(start, end);
        const token = createToken(content, "MERMAID", tokens);
        result += token;
        i = end;
        continue;
      }
    }
    if (html.startsWith('<div class="markdown-alert', i)) {
      const start = i;
      const end = findClosing(html, i, "div");
      if (end > -1) {
        const content = html.substring(start, end);
        const token = createToken(content, "ALERT", tokens);
        result += token;
        i = end;
        continue;
      }
    }

    if (options.tokenizeCodeBlocks !== false && html.startsWith('<div class="code-block-wrapper">', i)) {
      const start = i;
      const end = findClosing(html, i, "div");
      if (end > -1) {
        const content = html.substring(start, end);
        const token = createToken(content, "CODEBLOCK", tokens);
        result += token;
        i = end;
        continue;
      }
    }

    // Fallback: also tokenize bare <pre> elements (e.g. from Marp or other renderers
    // that do not use the code-block-wrapper div).
    if (
      options.tokenizeCodeBlocks !== false &&
      html.startsWith("<pre", i) &&
      (i + 4 === html.length || /[\s/>]/.test(html[i + 4]))
    ) {
      const start = i;
      const end = findClosing(html, i, "pre");
      if (end > -1) {
        const content = html.substring(start, end);
        const token = createToken(content, "CODEBLOCK", tokens);
        result += token;
        i = end;
        continue;
      }
    }

    if (
      html.startsWith("<hr", i) &&
      (i + 3 === html.length || /[\s/>]/.test(html[i + 3]))
    ) {
      const start = i;
      const tagEnd = findOpeningTagEnd(html, i);
      if (tagEnd > -1) {
        const end = tagEnd + 1;
        const content = html.substring(start, end);
        const token = createToken(content, "HR", tokens);
        result += token;
        i = end;
        continue;
      }
    }

    // Math (KaTeX) – guard with '<' check and sticky regex + findOpeningTagEnd to stay strictly O(N)
    if (html[i] !== "<") {
      result += html[i];
      i++;
      continue;
    }

    katexTagStartRegex.lastIndex = i;
    const katexTagMatch = katexTagStartRegex.exec(html);
    if (katexTagMatch) {
      const tagName = katexTagMatch[1].toLowerCase();
      const tagEnd = findOpeningTagEnd(html, i);
      if (tagEnd > -1) {
        const openTag = html.slice(i, tagEnd + 1);
        if (
          (tagName === "p" || tagName === "div") &&
          /\bclass=["'][^"']*\bkatex-(?:block|display)\b[^"']*["']/i.test(openTag)
        ) {
          const start = i;
          const end = findClosing(html, i, tagName);
          if (end > -1) {
            const content = html.substring(start, end);
            const token = createToken(content, "MATHBLOCK", tokens);
            result += token;
            i = end;
            continue;
          }
        } else if (
          tagName === "span" &&
          /\bclass=["'][^"']*\bkatex\b[^"']*["']/i.test(openTag)
        ) {
          const start = i;
          const end = findClosing(html, i, "span");
          if (end > -1) {
            const content = html.substring(start, end);
            const token = createToken(content, "MATH", tokens);
            result += token;
            i = end;
            continue;
          }
        }
      }
    }

    // Marp Sections (but not Footnotes section — check class attribute regardless of attribute order)
    if (
      options.tokenizeMarpSections !== false &&
      html.startsWith("<section", i) &&
      (i + 8 === html.length || /[\s/>]/.test(html[i + 8]))
    ) {
      const tagEnd = findOpeningTagEnd(html, i);
      const openTag = tagEnd > -1 ? html.slice(i, tagEnd + 1) : "";
      const isFootnotesSection = /\bclass=["'][^"']*\bfootnotes\b[^"']*["']/i.test(
        openTag,
      );
      if (!isFootnotesSection) {
        const start = i;
        const end = findClosing(html, i, "section");
        if (end > -1) {
          const content = html.substring(start, end);
          const token = createToken(content, "SECTION", tokens);
          result += token;
          i = end;
          continue;
        }
      }
    }

    // List and Table containers
    if (options.tokenizeListContainers !== false && html[i] === "<") {
      listRegex.lastIndex = i;
      const listMatch = listRegex.exec(html);
      if (listMatch) {
        const tagName = listMatch[1].toLowerCase();
        const start = i;
        const end = findClosing(html, i, tagName);
        if (end > -1) {
          const content = html.substring(start, end);
          const prefix =
            tagName === "table" ? "TABLE" : `LIST_${tagName.toUpperCase()}`;
          const token = createToken(content, prefix, tokens);
          result += token;
          i = end;
          continue;
        }
      }
    }

    // Tables (fallback when list/table container tokenization is disabled)
    if (
      options.tokenizeListContainers === false &&
      html.startsWith("<table", i) &&
      (i + 6 === html.length || /[\s/>]/.test(html[i + 6]))
    ) {
      const start = i;
      const end = findClosing(html, i, "table");
      if (end > -1) {
        const content = html.substring(start, end);
        const token = createToken(content, "TABLE", tokens);
        result += token;
        i = end;
        continue;
      }
    }

    result += html[i];
    i++;
  }

  return { html: result, tokens };
}


export function createToken(
  content: string,
  prefix: string,
  tokens: Record<string, string>,
): string {
  // Strip volatile data-line attributes from the hash content so that blocks
  // with identical content but different line numbers produce the same token.
  const hashContent = content.replace(/\s?data-line(?:-end)?=(?:"[^"]*"|'[^']*')/g, "");

  const hash = crypto
    .createHash("sha256")
    .update(hashContent)
    .digest("hex")
    .substring(0, 12);
  const token = `TK${hash}${prefix}`;

  // Guard against re-tokenizing a token
  if (content === token) {
    return token;
  }

  tokens[token] = content;
  return token;
}

export function restoreComplexTokens(
  html: string,
  tokens: Record<string, string>,
): string {
  let restored = html;
  let hasMoreTokens = true;
  let iterations = 0;
  const MAX_ITERATIONS = 5;

  // Sort keys by length descending to replace longest/most-specific tokens first
  const keys = Object.keys(tokens).sort((a, b) => b.length - a.length);
  if (keys.length === 0) {
    return html;
  }

  // Create a mapping from uppercase key to original key for case-insensitive lookup
  const upperToOriginal = new Map<string, string>();
  for (const k of keys) {
    upperToOriginal.set(k.toUpperCase(), k);
  }

  // Create a single combined regex for all tokens
  const escapedKeys = keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const combinedRegex = new RegExp(escapedKeys.join("|"), "gi");

  while (hasMoreTokens && iterations < MAX_ITERATIONS) {
    hasMoreTokens = false;
    const prev = restored;

    // Use a single-pass replacement for all tokens
    restored = restored.replace(combinedRegex, (match) => {
      // Find the original token key (case-insensitive)
      const originalKey = upperToOriginal.get(match.toUpperCase());
      if (originalKey !== undefined) {
        const tokenValue = tokens[originalKey];
        if (tokenValue !== undefined) {
          hasMoreTokens = true;
          return tokenValue;
        }
      }
      return match;
    });

    if (restored === prev) {
      hasMoreTokens = false;
    }
    iterations++;
  }
  return restored;
}

/**
 * Refinement and Optimization logic.
 */
export function refineBlockDiffs(
  html: string,
  execute: (old: string, newVal: string) => string,
  _allTokens: Record<string, string> = {},
): string {
  const replacer = (
    match: string,
    delBlock: string,
    oldHtml: string,
    insBlock: string,
    newHtml: string,
  ) => {
    const alertCount = (newHtml.match(/class="markdown-alert/g) || []).length;
    if (alertCount > 1) {
      return match;
    }

    const footnoteItemRegex =
      /<li[^>]*class=["']footnote-item["'][^>]*>[\s\S]*?<\/li>/gi;
    const oldFootnotes = oldHtml.match(footnoteItemRegex) || [];
    const newFootnotes = newHtml.match(footnoteItemRegex) || [];

    if (
      oldFootnotes.length !== newFootnotes.length ||
      oldFootnotes.length > 1
    ) {
      let result = "";
      const max = Math.max(oldFootnotes.length, newFootnotes.length);
      for (let i = 0; i < max; i++) {
        const oldItem = oldFootnotes[i];
        const newItem = newFootnotes[i];
        if (oldItem && newItem) {
          result += execute(oldItem, newItem);
        } else if (oldItem) {
          result += `<del class="diffdel">${oldItem}</del>`;
        } else if (newItem) {
          result += `<ins class="diffins">${newItem}</ins>`;
        }
      }
      return result;
    }

    return execute(oldHtml, newHtml);
  };

  let resultHtml = html;

  // Use findClosing() instead of regex to correctly handle nested <div> inside
  // markdown-alert blocks. The old regex [\s\S]*?<\/div> stopped at the first
  // inner </div>, breaking alerts that contain nested elements.
  resultHtml = (() => {
    const ALERT_OPEN = '<div class="markdown-alert';
    const parts: string[] = [];
    let cursor = 0;

    while (cursor < resultHtml.length) {
      // Look for <del...><whitespace><div class="markdown-alert...
      const delIdx = resultHtml.indexOf("<del", cursor);
      if (delIdx === -1) {
        parts.push(resultHtml.slice(cursor));
        break;
      }

      // Find end of <del> opening tag
      const delTagEnd = resultHtml.indexOf(">", delIdx);
      if (delTagEnd === -1) { parts.push(resultHtml.slice(cursor)); break; }

      // Check if the content after <del...> starts with a markdown-alert div
      const afterDel = resultHtml.slice(delTagEnd + 1).trimStart();
      if (!afterDel.startsWith(ALERT_OPEN)) {
        // Not an alert pair — emit up to end of <del> tag and continue
        parts.push(resultHtml.slice(cursor, delTagEnd + 1));
        cursor = delTagEnd + 1;
        continue;
      }

      // Find the actual alert <div> start position in the original string
      const alertDivStart = resultHtml.indexOf(ALERT_OPEN, delTagEnd + 1);
      if (alertDivStart === -1) { parts.push(resultHtml.slice(cursor, delTagEnd + 1)); cursor = delTagEnd + 1; continue; }

      // Use findClosing to get the matching </div> for the alert
      const alertDivEnd = findClosing(resultHtml, alertDivStart, "div");
      if (alertDivEnd === -1) { parts.push(resultHtml.slice(cursor, delTagEnd + 1)); cursor = delTagEnd + 1; continue; }

      // After the alert div, expect whitespace then </del>
      const afterAlertDiv = resultHtml.slice(alertDivEnd).trimStart();
      if (!afterAlertDiv.startsWith("</del>")) {
        parts.push(resultHtml.slice(cursor, delTagEnd + 1));
        cursor = delTagEnd + 1;
        continue;
      }
      const delCloseEnd = resultHtml.indexOf("</del>", alertDivEnd) + 6;

      // Now look for <ins...> immediately after </del>
      const afterDelClose = resultHtml.slice(delCloseEnd).trimStart();
      if (!afterDelClose.startsWith("<ins")) {
        parts.push(resultHtml.slice(cursor, delCloseEnd));
        cursor = delCloseEnd;
        continue;
      }

      const insIdx = resultHtml.indexOf("<ins", delCloseEnd);
      const insTagEnd = resultHtml.indexOf(">", insIdx);
      if (insTagEnd === -1) { parts.push(resultHtml.slice(cursor, delCloseEnd)); cursor = delCloseEnd; continue; }

      const afterIns = resultHtml.slice(insTagEnd + 1).trimStart();
      if (!afterIns.startsWith(ALERT_OPEN)) {
        parts.push(resultHtml.slice(cursor, delCloseEnd));
        cursor = delCloseEnd;
        continue;
      }

      const newAlertDivStart = resultHtml.indexOf(ALERT_OPEN, insTagEnd + 1);
      if (newAlertDivStart === -1) { parts.push(resultHtml.slice(cursor, delCloseEnd)); cursor = delCloseEnd; continue; }

      const newAlertDivEnd = findClosing(resultHtml, newAlertDivStart, "div");
      if (newAlertDivEnd === -1) { parts.push(resultHtml.slice(cursor, delCloseEnd)); cursor = delCloseEnd; continue; }

      const afterNewAlertDiv = resultHtml.slice(newAlertDivEnd).trimStart();
      if (!afterNewAlertDiv.startsWith("</ins>")) {
        parts.push(resultHtml.slice(cursor, delCloseEnd));
        cursor = delCloseEnd;
        continue;
      }
      const insCloseEnd = resultHtml.indexOf("</ins>", newAlertDivEnd) + 6;

      // We have a valid <del>..alert..</del><ins>..alert..</ins> pair
      parts.push(resultHtml.slice(cursor, delIdx));

      const oldInner = resultHtml.slice(alertDivStart, alertDivEnd);
      const newInner = resultHtml.slice(newAlertDivStart, newAlertDivEnd);

      const delBlock = resultHtml.slice(delIdx, delCloseEnd);
      const insBlock = resultHtml.slice(insIdx, insCloseEnd);

      // Apply the same refinement logic as the original replacer
      const oldOpenEnd = findOpeningTagEnd(oldInner, 0);
      const newOpenEnd = findOpeningTagEnd(newInner, 0);

      if (
        oldOpenEnd > -1 &&
        newOpenEnd > -1 &&
        oldInner.endsWith("</div>") &&
        newInner.endsWith("</div>")
      ) {
        const oldOpen = oldInner.slice(0, oldOpenEnd + 1);
        const newOpen = newInner.slice(0, newOpenEnd + 1);
        const oldContent = oldInner.substring(oldOpen.length, oldInner.length - 6).trim();
        const newContent = newInner.substring(newOpen.length, newInner.length - 6).trim();

        const extractAlertTitle = (
          content: string,
        ): { full: string; inner: string; start: number; end: number } | null => {
          const pOpenRegex = /<p(?=[\s>])/gi;
          let pm: RegExpExecArray | null;
          while ((pm = pOpenRegex.exec(content)) !== null) {
            const start = pm.index;
            const tagEnd = findOpeningTagEnd(content, start);
            if (tagEnd === -1) {
              break;
            }
            const openTag = content.slice(start, tagEnd + 1);
            if (/\bclass=["'][^"']*\bmarkdown-alert-title\b[^"']*["']/i.test(openTag)) {
              const end = findClosing(content, start, "p");
              if (end > -1) {
                const partsInfo = extractBalancedInner(content, start, tagEnd, end, 1);
                if (partsInfo) {
                  return {
                    full: content.slice(start, end),
                    inner: partsInfo.inner,
                    start,
                    end,
                  };
                }
              }
            }
            pOpenRegex.lastIndex = tagEnd + 1;
          }
          return null;
        };

        const oldTitle = extractAlertTitle(oldContent);
        const newTitle = extractAlertTitle(newContent);

        if (oldTitle && newTitle && oldTitle.inner === newTitle.inner) {
          const oldBody = (
            oldContent.slice(0, oldTitle.start) + oldContent.slice(oldTitle.end)
          ).trim();
          const newBody = (
            newContent.slice(0, newTitle.start) + newContent.slice(newTitle.end)
          ).trim();
          const diffBody = execute(oldBody, newBody);
          parts.push(`${newOpen}${newTitle.full}\n${diffBody}</div>`);
          cursor = insCloseEnd;
          continue;
        }
      }

      // Fallback: use the generic replacer
      parts.push(replacer(
        resultHtml.slice(delIdx, insCloseEnd),
        delBlock,
        oldInner,
        insBlock,
        newInner,
      ));
      cursor = insCloseEnd;
    }

    return parts.join("");
  })();

  resultHtml = replacePairedDiffBlocks(
    resultHtml,
    /^<(ol|ul|dl)(?=[\s/>])/i,
    ({ oldTag, oldAttrs, oldInner, oldFull, newTag, newAttrs, newInner, newFull }) => {
      if (oldTag.toLowerCase() !== newTag.toLowerCase()) {
        return createStructuralListContainerDiff(
          oldTag,
          oldAttrs,
          oldInner,
          newTag,
          newAttrs,
          newInner,
        );
      }

      return (execute as any)(oldFull, newFull, {
        tokenizeListContainers: false,
      });
    },
  );

  const getFootnoteId = (itemHtml: string) => {
    const id = itemHtml.match(/\bid=["']([^"']+)["']/i)?.[1] ?? null;
    return id ? id.replace(/-(old|new)-/, "-") : id;
  };

  resultHtml = replacePairedDiffBlocks(
    resultHtml,
    /^<(li)(?=[\s/>])/i,
    ({
      fullMatch,
      delAttrs,
      delContent,
      oldElements,
      insAttrs,
      insContent,
      newElements,
    }) => {
      // Must not match list container change diffs or bundles with nested block elements
      if (
        delAttrs.includes("diff-list-container-change") ||
        insAttrs.includes("diff-list-container-change") ||
        /<(?:ul|ol|dl|table|pre|h[1-6])\b/i.test(delContent) ||
        /<(?:ul|ol|dl|table|pre|h[1-6])\b/i.test(insContent)
      ) {
        return fullMatch;
      }

      const oldFootnotes = oldElements.map((el) => el.full);
      const newFootnotes = newElements.map((el) => el.full);

      if (oldFootnotes.length === 0 || newFootnotes.length === 0) {
        return fullMatch;
      }

      const usedOldFootnotes = new Set<number>();
      const usedNewFootnotes = new Set<number>();
      const matches = new Map<number, number>();

      const stripFootnote = (html: string) => {
        const withoutBackref = html.replace(
          /<a\b[^>]*class="footnote-backref"[\s\S]*?<\/a>/gi,
          "",
        );
        return stripHtmlTags(withoutBackref).trim();
      };

      // Pass 1: Exact content match (ignoring backref)
      oldFootnotes.forEach((oldF: string, oldIdx: number) => {
        const oldBody = stripFootnote(oldF);
        if (!oldBody) {
          return;
        }
        const matchedIdx = newFootnotes.findIndex(
          (newF: string, newIdx: number) =>
            !usedNewFootnotes.has(newIdx) && stripFootnote(newF) === oldBody,
        );
        if (matchedIdx !== -1) {
          usedOldFootnotes.add(oldIdx);
          usedNewFootnotes.add(matchedIdx);
          matches.set(oldIdx, matchedIdx);
        }
      });

      // Pass 2: ID match for remaining
      oldFootnotes.forEach((oldF: string, oldIdx: number) => {
        if (usedOldFootnotes.has(oldIdx)) {
          return;
        }
        const oldId = getFootnoteId(oldF);
        if (oldId) {
          const matchedIdx = newFootnotes.findIndex(
            (newF: string, newIdx: number) =>
              !usedNewFootnotes.has(newIdx) && getFootnoteId(newF) === oldId,
          );
          if (matchedIdx !== -1) {
            usedOldFootnotes.add(oldIdx);
            usedNewFootnotes.add(matchedIdx);
            matches.set(oldIdx, matchedIdx);
          }
        }
      });

      // Pass 3: Index match if lengths are same
      if (oldFootnotes.length === newFootnotes.length) {
        oldFootnotes.forEach((_: string, oldIdx: number) => {
          if (!usedOldFootnotes.has(oldIdx)) {
            const matchedIdx = newFootnotes.findIndex(
              (_: string, newIdx: number) => !usedNewFootnotes.has(newIdx),
            );
            if (matchedIdx !== -1) {
              usedOldFootnotes.add(oldIdx);
              usedNewFootnotes.add(matchedIdx);
              matches.set(oldIdx, matchedIdx);
            }
          }
        });
      }

      let res = "";
      oldFootnotes.forEach((oldF: string, oldIdx: number) => {
        const newIdx = matches.get(oldIdx);
        if (newIdx !== undefined) {
          res += execute(oldF, newFootnotes[newIdx]);
        } else {
          res += `<del class="diffdel">${oldF}</del>`;
        }
      });

      newFootnotes.forEach((newFootnote: string, index: number) => {
        if (!usedNewFootnotes.has(index)) {
          res += `<ins class="diffins">${newFootnote}</ins>`;
        }
      });

      return res;
    },
    { allowMultiple: true },
  );

  resultHtml = replacePairedDiffBlocks(
    resultHtml,
    /^<(h[1-6])(?=[\s/>])/i,
    ({ fullMatch, oldTag, oldInner, newTag, newAttrs, newInner }) => {
      if (oldTag.toLowerCase() !== newTag.toLowerCase()) {
        return fullMatch;
      }
      const innerDiff = execute(oldInner, newInner);
      return `<${newTag}${newAttrs}>${innerDiff}</${newTag}>`;
    },
    { allowReversed: true },
  );

  // NOTE: We must pass tokenizeCodeBlocks: false here.
  // The execute function (skipRefinementExecute) calls diffHtmlFragments → executeWithFullPipeline,
  // which by default re-tokenizes <pre> blocks as opaque tokens. That would cause htmldiff to see
  // two different opaque tokens and produce no granular diff inside the code block.
  // By disabling code block tokenization for this inner call, the <pre> content is diffed directly.
  const diffCodeBlocks = (oldCode: string, newCode: string) =>
    diffHtmlFragments(oldCode, newCode, execute, {
      allTokens: _allTokens,
      skipRefinement: true,
      tokenizeCodeBlocks: false,
    });

  // NOTE: Pair deleted and inserted code blocks ONLY within the same contiguous diff hunk
  // (adjacent <del>/<ins> runs separated only by whitespace, with no unchanged content in between).
  // Global pairing across unchanged sections causes newly added code blocks in later sections
  // to disappear and merge into unrelated deleted code blocks in earlier sections.
  //
  // Code blocks may appear as:
  //   A) <del><div class="code-block-wrapper"><pre ...>...</pre></div></del>  (standard renderer)
  //   B) <del><pre ...>...</pre></del>                                        (bare, e.g. Marp)
  resultHtml = (() => {
    interface HunkPreBlock {
      start: number;
      end: number;
      wrapperAttrs: string;
      preAttrs: string;
      inner: string;
    }

    const extractCodeBlockFromDiffInner = (
      innerHtml: string,
    ): { isWrapped: boolean; wrapperAttrs: string; preAttrs: string; inner: string } | null => {
      const trimmed = innerHtml.trim();
      const wrappedMatch = trimmed.match(
        /^<div class="code-block-wrapper"([^>]*)>\s*<pre([^>]*)>([\s\S]*?)<\/pre>\s*<\/div>$/i,
      );
      if (wrappedMatch) {
        // Verify single balanced outer div so nested divs can't mis-match
        const divEnd = findClosing(trimmed, 0, "div");
        if (divEnd === trimmed.length) {
          return {
            isWrapped: true,
            wrapperAttrs: wrappedMatch[1],
            preAttrs: wrappedMatch[2],
            inner: wrappedMatch[3],
          };
        }
      }
      const bareMatch = trimmed.match(/^<pre([^>]*)>([\s\S]*?)<\/pre>$/i);
      if (bareMatch) {
        const preEnd = findClosing(trimmed, 0, "pre");
        if (preEnd === trimmed.length) {
          return {
            isWrapped: false,
            wrapperAttrs: "",
            preAttrs: bareMatch[1],
            inner: bareMatch[2],
          };
        }
      }
      return null;
    };

    const parts: string[] = [];
    let cursor = 0;
    const diffStartRegex = /<(del|ins)(?=[\s>])/gi;

    while (cursor < resultHtml.length) {
      diffStartRegex.lastIndex = cursor;
      const firstMatch = diffStartRegex.exec(resultHtml);
      if (!firstMatch) {
        parts.push(resultHtml.slice(cursor));
        break;
      }

      const hunkStart = firstMatch.index;
      parts.push(resultHtml.slice(cursor, hunkStart));

      const delWrappedBlocks: HunkPreBlock[] = [];
      const insWrappedBlocks: HunkPreBlock[] = [];
      const delBareBlocks: HunkPreBlock[] = [];
      const insBareBlocks: HunkPreBlock[] = [];

      let pos = hunkStart;
      while (pos < resultHtml.length) {
        let wsEnd = pos;
        while (wsEnd < resultHtml.length && /\s/.test(resultHtml[wsEnd])) {
          wsEnd++;
        }
        const slice = resultHtml.slice(wsEnd);
        const tagMatch = slice.match(/^<(del|ins)(?=[\s>])/i);
        if (!tagMatch) {
          break;
        }
        const tagName = tagMatch[1].toLowerCase() as "del" | "ins";
        const tagEnd = findOpeningTagEnd(resultHtml, wsEnd);
        if (tagEnd === -1) {
          break;
        }
        const closeEnd = findClosing(resultHtml, wsEnd, tagName);
        if (closeEnd === -1) {
          break;
        }
        const innerParts = extractBalancedInner(
          resultHtml,
          wsEnd,
          tagEnd,
          closeEnd,
          tagName.length,
        );
        if (!innerParts) {
          pos = closeEnd;
          continue;
        }
        const innerHtml = innerParts.inner;
        const parsed = extractCodeBlockFromDiffInner(innerHtml);
        if (parsed) {
          const entry: HunkPreBlock = {
            start: wsEnd - hunkStart,
            end: closeEnd - hunkStart,
            wrapperAttrs: parsed.wrapperAttrs,
            preAttrs: parsed.preAttrs,
            inner: parsed.inner,
          };
          if (tagName === "del") {
            (parsed.isWrapped ? delWrappedBlocks : delBareBlocks).push(entry);
          } else {
            (parsed.isWrapped ? insWrappedBlocks : insBareBlocks).push(entry);
          }
        }
        pos = closeEnd;
      }

      if (pos === hunkStart) {
        // Unclosed <del>/<ins> tag; emit opening `<` and advance safely
        parts.push(resultHtml[hunkStart]);
        cursor = hunkStart + 1;
        continue;
      }

      const hunkHtml = resultHtml.slice(hunkStart, pos);
      const replacements: Array<{ start: number; end: number; value: string }> = [];

      const pairWrappedCount = Math.min(delWrappedBlocks.length, insWrappedBlocks.length);
      for (let i = 0; i < pairWrappedCount; i++) {
        const innerDiff = diffCodeBlocks(
          delWrappedBlocks[i].inner,
          insWrappedBlocks[i].inner,
        );
        const diffedPre = `<pre${insWrappedBlocks[i].preAttrs}>${innerDiff}</pre>`;
        const diffed = `<div class="code-block-wrapper"${insWrappedBlocks[i].wrapperAttrs}>${diffedPre}</div>`;
        replacements.push({
          start: delWrappedBlocks[i].start,
          end: delWrappedBlocks[i].end,
          value: diffed,
        });
        replacements.push({
          start: insWrappedBlocks[i].start,
          end: insWrappedBlocks[i].end,
          value: "",
        });
      }

      const pairBareCount = Math.min(delBareBlocks.length, insBareBlocks.length);
      for (let i = 0; i < pairBareCount; i++) {
        const innerDiff = diffCodeBlocks(
          delBareBlocks[i].inner,
          insBareBlocks[i].inner,
        );
        const diffedPre = `<pre${insBareBlocks[i].preAttrs}>${innerDiff}</pre>`;
        replacements.push({
          start: delBareBlocks[i].start,
          end: delBareBlocks[i].end,
          value: diffedPre,
        });
        replacements.push({
          start: insBareBlocks[i].start,
          end: insBareBlocks[i].end,
          value: "",
        });
      }

      if (replacements.length === 0) {
        parts.push(hunkHtml);
      } else {
        replacements.sort((a, b) => a.start - b.start);
        let hCursor = 0;
        for (const r of replacements) {
          parts.push(hunkHtml.slice(hCursor, r.start));
          parts.push(r.value);
          hCursor = r.end;
        }
        parts.push(hunkHtml.slice(hCursor));
      }

      cursor = pos;
    }

    return parts.join("");
  })();

  resultHtml = replacePairedDiffBlocks(
    resultHtml,
    /^<(blockquote)(?=[\s/>])/i,
    ({ oldFull, newFull }) => execute(oldFull, newFull),
  );

  resultHtml = replacePairedDiffBlocks(
    resultHtml,
    /^<(table)(?=[\s/>])/i,
    ({ oldFull, newFull }) => diffTables(oldFull, newFull, execute),
  );

  // Replace genericBlockRegex with deterministic linear parsing (findClosing)
  // to prevent regex backtracking across intervening elements or multiple <del>/<ins> boundaries.
  resultHtml = (() => {
    let cursor = 0;
    const parts: string[] = [];
    const len = resultHtml.length;

    while (cursor < len) {
      const delIdx = resultHtml.indexOf("<del", cursor);
      if (delIdx === -1) {
        parts.push(resultHtml.slice(cursor));
        break;
      }

      const delTagEnd = findOpeningTagEnd(resultHtml, delIdx);
      if (delTagEnd === -1) {
        parts.push(resultHtml.slice(cursor));
        break;
      }

      const afterDel = resultHtml.slice(delTagEnd + 1);
      const tagMatch = afterDel.match(
        /^(\s*)<([a-z1-6]+)(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?>/i,
      );
      if (!tagMatch) {
        parts.push(resultHtml.slice(cursor, delTagEnd + 1));
        cursor = delTagEnd + 1;
        continue;
      }

      const tagName = tagMatch[2].toLowerCase();
      // Special handling for void tags, pre and table blocks to ensure we don't break syntax highlighting,
      // image diffing, or bypass structured table diffing.
      if (
        HTML_VOID_TAGS.has(tagName) ||
        tagName === "pre" ||
        tagName === "table"
      ) {
        parts.push(resultHtml.slice(cursor, delTagEnd + 1));
        cursor = delTagEnd + 1;
        continue;
      }

      const openTagIdx = delTagEnd + 1 + tagMatch[1].length;
      const closeTagIdx = findClosing(resultHtml, openTagIdx, tagName);
      if (closeTagIdx === -1) {
        parts.push(resultHtml.slice(cursor, delTagEnd + 1));
        cursor = delTagEnd + 1;
        continue;
      }

      const afterClose = resultHtml.slice(closeTagIdx);
      const delCloseMatch = afterClose.match(/^(\s*)<\/del>/i);
      if (!delCloseMatch) {
        parts.push(resultHtml.slice(cursor, delTagEnd + 1));
        cursor = delTagEnd + 1;
        continue;
      }

      const delFullEnd = closeTagIdx + delCloseMatch[0].length;

      const afterDelClose = resultHtml.slice(delFullEnd);
      const insMatch = afterDelClose.match(
        /^(\s*)<ins\b(?:[^>"']|"[^"]*"|'[^']*')*>(\s*)<([a-z1-6]+)(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?>/i,
      );
      if (!insMatch || insMatch[3].toLowerCase() !== tagName) {
        parts.push(resultHtml.slice(cursor, delTagEnd + 1));
        cursor = delTagEnd + 1;
        continue;
      }

      const insOpenTagIdx =
        delFullEnd +
        insMatch[1].length +
        insMatch[0].slice(insMatch[1].length).indexOf("<" + insMatch[3]);
      const insCloseTagIdx = findClosing(resultHtml, insOpenTagIdx, tagName);
      if (insCloseTagIdx === -1) {
        parts.push(resultHtml.slice(cursor, delTagEnd + 1));
        cursor = delTagEnd + 1;
        continue;
      }

      const afterInsClose = resultHtml.slice(insCloseTagIdx);
      const insCloseMatch = afterInsClose.match(/^(\s*)<\/ins>/i);
      if (!insCloseMatch) {
        parts.push(resultHtml.slice(cursor, delTagEnd + 1));
        cursor = delTagEnd + 1;
        continue;
      }

      const insFullEnd = insCloseTagIdx + insCloseMatch[0].length;

      const delOpenEnd = findOpeningTagEnd(resultHtml, openTagIdx);
      const delInnerStart = delOpenEnd === -1 ? 0 : delOpenEnd + 1;
      const delInnerEnd = resultHtml.lastIndexOf("</", closeTagIdx - 1);
      if (delOpenEnd === -1 || delInnerEnd < delInnerStart) {
        parts.push(resultHtml.slice(cursor, delTagEnd + 1));
        cursor = delTagEnd + 1;
        continue;
      }

      const insOpenEnd = findOpeningTagEnd(resultHtml, insOpenTagIdx);
      const insInnerStart = insOpenEnd === -1 ? 0 : insOpenEnd + 1;
      const insInnerEnd = resultHtml.lastIndexOf("</", insCloseTagIdx - 1);
      if (insOpenEnd === -1 || insInnerEnd < insInnerStart) {
        parts.push(resultHtml.slice(cursor, delTagEnd + 1));
        cursor = delTagEnd + 1;
        continue;
      }

      parts.push(resultHtml.slice(cursor, delIdx));

      const delWrapper = resultHtml.slice(delIdx, delFullEnd);
      const insWrapper = resultHtml.slice(
        delFullEnd + insMatch[1].length,
        insFullEnd,
      );

      const delInner = resultHtml.slice(delInnerStart, delInnerEnd);
      const insInner = resultHtml.slice(insInnerStart, insInnerEnd);

      const attributes = resultHtml.slice(
        insOpenTagIdx + 1 + tagName.length,
        insInnerStart - 1,
      );

      let replaced = "";
      if (
        /class=["'][^"']*(?:mermaid|markdown-alert|katex)[^"']*["']/i.test(
          attributes,
        )
      ) {
        if (/class=["'][^"']*mermaid[^"']*["']/i.test(attributes)) {
          const unescapeHtml = (str: string) =>
            stripHtmlTags(str)
              .replace(/&lt;/g, "<")
              .replace(/&gt;/g, ">")
              .replace(/&quot;/g, '"')
              .replace(/&#0*39;|&#x0*27;|&apos;/gi, "'")
              .replace(/&amp;/g, "&");

          const oldCode = unescapeHtml(delInner).trim();
          const newCode = unescapeHtml(insInner).trim();

          if (isFlowchartMermaid(oldCode) || isFlowchartMermaid(newCode)) {
            const { oldMermaid, newMermaid } = computeMermaidDiffPair(
              oldCode,
              newCode,
            );
            const escapedOld = escapeHtml(oldMermaid);
            const escapedNew = escapeHtml(newMermaid);

            const delAttrsMatch = delWrapper.match(
              /<del\b(?:[^>"']|"[^"]*"|'[^']*')*>\s*<[a-z1-6]+(\s+(?:[^>"']|"[^"]*"|'[^']*')*)?>/i,
            );
            const delAttrs =
              delAttrsMatch && delAttrsMatch[1] ? delAttrsMatch[1] : "";
            const updatedDelAttrs = delAttrs.replace(
              /data-original-content=(?:"[^"]*"|'[^']*'|[^\s>]+)/i,
              () => `data-original-content="${escapedOld}"`,
            );

            const updatedInsAttrs = attributes.replace(
              /data-original-content=(?:"[^"]*"|'[^']*'|[^\s>]+)/i,
              () => `data-original-content="${escapedNew}"`,
            );

            replaced = `<del class="diffdel diff-block"><${tagName}${updatedDelAttrs}>\n${escapedOld}\n</${tagName}></del><ins class="diffins diff-block"><${tagName}${updatedInsAttrs}>\n${escapedNew}\n</${tagName}></ins>`;
          }
        }
        if (!replaced) {
          replaced = delWrapper + insMatch[1] + insWrapper;
        }
      } else {
        const innerDiff = execute(delInner, insInner);
        const cleanedInnerDiff = fixInvalidNesting(innerDiff);
        replaced = `<${tagName}${attributes}>${cleanedInnerDiff}</${tagName}>`;
      }

      parts.push(replaced);
      cursor = insFullEnd;
    }

    return parts.join("");
  })();

  const boldToHeadingRe =
    /<p[^>]*>\s*<strong[^>]*>\s*<del[^>]*>([\s\S]*?)<\/del>\s*(?:<\/strong>)?\s*<\/p>\s*<ins[^>]*>\s*<(h[1-6])([^>]*)>([\s\S]*?)<\/\2>\s*<\/ins>/gi;

  resultHtml = resultHtml.replace(
    boldToHeadingRe,
    (match, delInner, newTag, newAttrs, insInner) => {
      const delText = stripHtmlTags(delInner).trim();
      const insText = stripHtmlTags(insInner).trim();
      if (delText !== insText) {
        return match;
      }
      return `<${newTag}${newAttrs}>${insInner}</${newTag}>`;
    },
  );

  const headingToBoldRe =
    /<del[^>]*>\s*<(h[1-6])([^>]*)>([\s\S]*?)<\/\1>\s*<\/del>\s*<p[^>]*>\s*<strong[^>]*>\s*<ins[^>]*>([\s\S]*?)<\/ins>\s*(?:<\/strong>)?\s*<\/p>/gi;

  resultHtml = resultHtml.replace(
    headingToBoldRe,
    (match, _oldTag, _oldAttrs, delInner, insInner) => {
      const delText = stripHtmlTags(delInner).trim();
      const insText = stripHtmlTags(insInner).trim();
      if (delText !== insText) {
        return match;
      }
      return `<p><strong>${insInner}</strong></p>`;
    },
  );

  // Image diff: match with coupled <p>...</p> wrapping to avoid orphaned tags.
  // First pass: images wrapped in <p>
  const imageInPRegex =
    /<p([^>]*)>\s*(<del[^>]*>\s*(<img[^>]*>)\s*<\/del>)\s*(<ins[^>]*>\s*(<img[^>]*>)\s*<\/ins>)\s*<\/p>/gi;

  resultHtml = resultHtml.replace(
    imageInPRegex,
    (match, pAttrs, delBlock, oldImg, insBlock, newImg) => {
      const newImgLineMatch = newImg.match(/data-line="([^"]*)"/i);
      const attrs = newImgLineMatch ? ` data-line="${newImgLineMatch[1]}"` : (pAttrs || "");

      return `<div class="image-diff-block" data-image-diff="true"${attrs}>
        <div class="image-diff-wrapper">
          <div class="diff-image-old">${oldImg}</div>
          <div class="diff-image-new">${newImg}</div>
        </div>
      </div>`;
    },
  );

  // Second pass: bare image diffs (not wrapped inside phrasing-only containers like <p>, <h1>-<h6>, <span>)
  // Collect phrasing-only container ranges first so we never inject a block <div> inside mixed-text <p>.
  const phrasingRanges: Array<{ start: number; end: number }> = [];
  const phrasingOpenRegex = /<(p|h[1-6]|span)(?=[\s>])/gi;
  let phrasingMatch: RegExpExecArray | null;
  let phrasingCursor = 0;
  while (phrasingCursor < resultHtml.length) {
    phrasingOpenRegex.lastIndex = phrasingCursor;
    phrasingMatch = phrasingOpenRegex.exec(resultHtml);
    if (!phrasingMatch) {
      break;
    }
    const start = phrasingMatch.index;
    const tagName = phrasingMatch[1].toLowerCase();
    const tagEnd = findOpeningTagEnd(resultHtml, start);
    if (tagEnd === -1) {
      break;
    }
    const closeEnd = findClosing(resultHtml, start, tagName);
    if (closeEnd > -1) {
      phrasingRanges.push({ start, end: closeEnd });
      phrasingCursor = closeEnd;
    } else {
      phrasingCursor = tagEnd + 1;
    }
  }

  const isInsidePhrasingContainer = (offset: number): boolean => {
    let lo = 0;
    let hi = phrasingRanges.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const range = phrasingRanges[mid];
      if (offset < range.start) {
        hi = mid - 1;
      } else if (offset >= range.end) {
        lo = mid + 1;
      } else {
        return true;
      }
    }
    return false;
  };

  const bareImageRegex =
    /(<del[^>]*>\s*(<img[^>]*>)\s*<\/del>)\s*(<ins[^>]*>\s*(<img[^>]*>)\s*<\/ins>)/gi;

  resultHtml = resultHtml.replace(
    bareImageRegex,
    (match, delBlock, oldImg, insBlock, newImg, offset) => {
      if (isInsidePhrasingContainer(offset)) {
        return match;
      }
      const newImgLineMatch = newImg.match(/data-line="([^"]*)"/i);
      const attrs = newImgLineMatch ? ` data-line="${newImgLineMatch[1]}"` : "";

      return `<div class="image-diff-block" data-image-diff="true"${attrs}>
        <div class="image-diff-wrapper">
          <div class="diff-image-old">${oldImg}</div>
          <div class="diff-image-new">${newImg}</div>
        </div>
      </div>`;
    },
  );

  return resultHtml;
}

export function consolidateBlockDiffs(html: string): string {
  const blocks = [
    "table",
    "ul",
    "ol",
    "dl",
    "blockquote",
    "div",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "section",
    "svg",
    "pre",
    "hr",
  ];
  let result = html;
  // Match any ins/del region with a lazy inner (linear scan), then validate in
  // the callback that its content is a run of complete block-level elements.
  // The previous `(BLOCK(?:\s*BLOCK)*)` form backtracked catastrophically
  // (O(2^n)) when an ins/del region wrapped a long run of sibling blocks,
  // freezing the extension host on documents with large multi-block edits.
  result = result.replace(
    FULL_WRAP_DIFF_REGEX,
    (match, openTag, type, inner, closeTag) => {
      if (match.includes('class="diff-block"')) {
        return match;
      }
      const content = inner.trim();
      if (!content || !isBlockLevelRun(content)) {
        return match;
      }
      const tagWithClass = openTag.includes("class=")
        ? openTag.replace(/class="([^"]*)"/i, 'class="$1 diff-block"')
        : openTag.replace(/>$/, ' class="diff-block">');

      return `${tagWithClass}${content}${closeTag}`;
    },
  );
  blocks.forEach((tag) => {
    const out: string[] = [];
    let cursor = 0;
    const openRegex = new RegExp(`<${tag}(?=[\\s/>])`, "gi");
    const isVoid = HTML_VOID_TAGS.has(tag.toLowerCase());

    while (cursor < result.length) {
      openRegex.lastIndex = cursor;
      const m = openRegex.exec(result);
      if (!m) {
        out.push(result.slice(cursor));
        break;
      }

      const idx = m.index;
      const tagEnd = findOpeningTagEnd(result, idx);
      if (tagEnd === -1) {
        out.push(result.slice(cursor));
        break;
      }

      const isSelfClosing = isVoid || result[tagEnd - 1] === "/";
      const end = isSelfClosing ? tagEnd + 1 : findClosing(result, idx, tag);
      if (end === -1) {
        out.push(result.slice(cursor, tagEnd + 1));
        cursor = tagEnd + 1;
        continue;
      }

      const match = result.slice(idx, end);
      // EXCEPTION: Don't consolidate math blocks or Marp sections into block-level diffs.
      // This keeps the diff tags internal and prevents layout breakage.
      if (
        match.includes("TOKEN_MATH") ||
        match.startsWith("<section") ||
        match.startsWith("<pre")
      ) {
        out.push(result.slice(cursor, tagEnd + 1));
        cursor = tagEnd + 1;
        continue;
      }

      const hasIns = /<ins\b[^>]*>([\s\S]*?)<\/ins>/gi.test(match);
      const hasDel = /<del\b[^>]*>([\s\S]*?)<\/del>/gi.test(match);

      if (hasIns && !hasDel && checkIfAllContentIsWrapped(match, "ins")) {
        out.push(result.slice(cursor, idx));
        const before = out.join("");
        if (
          /<(ins|del)\b[^>]*class="[^"]*diff-block[^"]*"[^>]*>[\s\n]*$/i.test(
            before,
          )
        ) {
          out.push(match);
        } else {
          out.push(
            `<ins class="diffins diff-block">${cleanInnerDiffTags(match, "ins")}</ins>`,
          );
        }
        cursor = end;
        continue;
      }

      if (hasDel && !hasIns && checkIfAllContentIsWrapped(match, "del")) {
        out.push(result.slice(cursor, idx));
        const before = out.join("");
        if (
          /<(ins|del)\b[^>]*class="[^"]*diff-block[^"]*"[^>]*>[\s\n]*$/i.test(
            before,
          )
        ) {
          out.push(match);
        } else {
          out.push(
            `<del class="diffdel diff-block">${cleanInnerDiffTags(match, "del")}</del>`,
          );
        }
        cursor = end;
        continue;
      }

      // Not fully wrapped: advance past opening tag so nested same-name containers can still be checked
      out.push(result.slice(cursor, tagEnd + 1));
      cursor = tagEnd + 1;
    }

    result = out.join("");
  });

  // Final cleanup: Deduplicate diff-block class if any doubling occurred
  result = result.replace(/class="([^"]*)"/g, (m, c) => {
    if (c.includes("diff-block diff-block")) {
      return `class="${c.replace(/\bdiff-block\s+diff-block\b/g, "diff-block")}"`;
    }
    return m;
  });

  // Specifically consolidate math blocks into diff-blocks to ensure full-width and labels
  result = result.replace(
    /<(ins|del)([^>]*)>\s*<(p|div)([^>]*class="[^"]*katex-block[^"]*"[^>]*)>([\s\S]*?)<\/\3>\s*<\/\1>/gi,
    (match, type, insAttrs, tag, tagAttrs, content) => {
      const diffClass = type === "ins" ? "diffins" : "diffdel";
      // Avoid double-wrapping if diff-block is already present
      if (insAttrs.includes("diff-block")) {
        return match;
      }
      // Strip existing class from insAttrs to avoid duplicates
      const cleanAttrs = insAttrs.replace(/\s*class=["'][^"']*["']/g, "");
      return `<${type} class="${diffClass} diff-block"${cleanAttrs}><${tag}${tagAttrs}>${content}</${tag}></${type}>`;
    },
  );

  return result;
}

function ensureDiffBlockClass(
  attrs: string,
  defaultDiffClass: "diffins" | "diffdel",
): string {
  const classAttrRegex = /\bclass=(["'])([^"']*)\1/i;
  const classMatch = attrs.match(classAttrRegex);
  if (!classMatch) {
    return `${attrs} class="${defaultDiffClass} diff-block"`;
  }

  if (/\bdiff-block\b/.test(classMatch[2])) {
    return attrs;
  }

  const updatedClasses = `${classMatch[2]} diff-block`.trim();
  return attrs.replace(
    classAttrRegex,
    `class=${classMatch[1]}${updatedClasses}${classMatch[1]}`,
  );
}

export function normalizeMathBlockDiffs(html: string): string {
  const normalizeWrappedMathBlocks = (
    source: string,
    tag: "ins" | "del",
    defaultDiffClass: "diffins" | "diffdel",
  ) =>
    source.replace(
      new RegExp(
        `<${tag}([^>]*)>\\s*(<p[^>]*class=(["'])[^"']*katex-block[^"']*\\3[^>]*>[\\s\\S]*?<\\/p>)\\s*<\\/${tag}>`,
        "gi",
      ),
      (_match, attrs: string, block: string) =>
        `<${tag}${ensureDiffBlockClass(attrs, defaultDiffClass)}>${cleanInnerDiffTags(block, tag)}</${tag}>`,
    );

  const normalizedWrappedBlocks = normalizeWrappedMathBlocks(
    normalizeWrappedMathBlocks(html, "ins", "diffins"),
    "del",
    "diffdel",
  );

  return normalizedWrappedBlocks.replace(
    /<p[^>]*class=("|')[^"']*katex-block[^"']*\1[^>]*>[\s\S]*?<\/p>/gi,
    (match) => {
      const hasIns = /<ins\b[^>]*>([\s\S]*?)<\/ins>/gi.test(match);
      const hasDel = /<del\b[^>]*>([\s\S]*?)<\/del>/gi.test(match);

      if (hasIns && !hasDel && checkIfAllContentIsWrapped(match, "ins")) {
        return `<ins class="diffins diff-block">${cleanInnerDiffTags(match, "ins")}</ins>`;
      }

      if (hasDel && !hasIns && checkIfAllContentIsWrapped(match, "del")) {
        return `<del class="diffdel diff-block">${cleanInnerDiffTags(match, "del")}</del>`;
      }

      return match;
    },
  );
}

export function cleanupCheckboxArtifacts(html: string): string {
  const lower = html.toLowerCase();
  let result = "";
  let pos = 0;

  while (pos < html.length) {
    const idx = lower.indexOf("<input", pos);
    if (idx === -1) {
      result += html.slice(pos);
      break;
    }

    const nextCh = html[idx + 6];
    if (!nextCh || !/\s/.test(nextCh)) {
      result += html.slice(pos, idx + 6);
      pos = idx + 6;
      continue;
    }

    const tagEnd = findOpeningTagEnd(html, idx);
    if (tagEnd === -1) {
      result += html.slice(pos);
      break;
    }

    const inputTag = html.slice(idx, tagEnd + 1);
    if (!lower.slice(idx, tagEnd + 1).includes('class="task-list-item-checkbox"')) {
      result += html.slice(pos, tagEnd + 1);
      pos = tagEnd + 1;
      continue;
    }

    let wsEnd = tagEnd + 1;
    while (wsEnd < html.length && /\s/.test(html[wsEnd])) {
      wsEnd++;
    }

    let wrapKind: "del" | "ins" | null = null;
    if (
      (lower.startsWith("<del", wsEnd) || lower.startsWith("<ins", wsEnd)) &&
      wsEnd + 4 < html.length &&
      /[\s>]/.test(html[wsEnd + 4])
    ) {
      const diffTagEnd = findOpeningTagEnd(html, wsEnd);
      if (diffTagEnd !== -1) {
        let contentStart = diffTagEnd + 1;
        while (contentStart < html.length && /\s/.test(html[contentStart])) {
          contentStart++;
        }
        if (html[contentStart] === "[") {
          wrapKind = lower.startsWith("<del", wsEnd) ? "del" : "ins";
        }
      }
    }

    result += html.slice(pos, idx);
    if (wrapKind === "del") {
      result += `<del class="diffdel">${inputTag}</del>${html.slice(tagEnd + 1, wsEnd)}`;
      pos = wsEnd;
    } else if (wrapKind === "ins") {
      result += `<ins class="diffins">${inputTag}</ins>${html.slice(tagEnd + 1, wsEnd)}`;
      pos = wsEnd;
    } else {
      result += inputTag;
      pos = tagEnd + 1;
    }
  }

  return result;
}

export function stripDataLineAttributes(html: string): string {
  return html.replace(/\sdata-line(?:-end)?=(?:"\d+"|'\d+')/g, "");
}

export function wrapHeadingPrefixes(html: string): string {
  return html.replace(
    /(<h[1-6][^>]*>)([\s\S]*?)(<\/h[1-6]>)/gi,
    (match, openTag, innerContent, closeTag) => {
      const prefixMatch = innerContent.match(
        /^((?:[0-9.\[\]\s]|<(?:del|ins)\b[^>]*>[0-9.\[\]\s]*<\/(?:del|ins)\b[^>]*>)+)(?=\S)/i,
      );
      if (!prefixMatch) {
        return match;
      }
      const prefix = prefixMatch[1];
      if (!/<(?:ins|del)\b/i.test(prefix)) {
        return match;
      }
      const openIns = (prefix.match(/<ins\b/gi) || []).length;
      const closeIns = (prefix.match(/<\/ins>/gi) || []).length;
      const openDel = (prefix.match(/<del\b/gi) || []).length;
      const closeDel = (prefix.match(/<\/del>/gi) || []).length;
      if (openIns !== closeIns || openDel !== closeDel) {
        return match;
      }
      const rest = innerContent.slice(prefix.length);
      return `${openTag}<span class="heading-prefix">${prefix}</span>${rest}${closeTag}`;
    },
  );
}

export function markGhostListItems(html: string): string {
  const rewriteDiffWrappedElements = (
    source: string,
    innerTagRegex: RegExp,
    transform: (type: "ins" | "del", innerElement: string) => string,
  ): string => {
    const out: string[] = [];
    let cursor = 0;
    const diffRegex = /<(ins|del)(?=[\s>])/gi;

    while (cursor < source.length) {
      diffRegex.lastIndex = cursor;
      const m = diffRegex.exec(source);
      if (!m) {
        out.push(source.slice(cursor));
        break;
      }

      const idx = m.index;
      const type = m[1].toLowerCase() as "ins" | "del";
      const tagEnd = findOpeningTagEnd(source, idx);
      if (tagEnd === -1) {
        out.push(source.slice(cursor));
        break;
      }
      const closeEnd = findClosing(source, idx, type);
      if (closeEnd === -1) {
        out.push(source.slice(cursor, tagEnd + 1));
        cursor = tagEnd + 1;
        continue;
      }

      const innerParts = extractBalancedInner(
        source,
        idx,
        tagEnd,
        closeEnd,
        type.length,
      );
      if (!innerParts) {
        out.push(source.slice(cursor, closeEnd));
        cursor = closeEnd;
        continue;
      }
      const closeStart = innerParts.closeStart;
      const innerContent = innerParts.inner;
      const seq = extractTopLevelTagSequence(innerContent, innerTagRegex);
      if (seq && seq.length === 1) {
        out.push(source.slice(cursor, idx));
        const open = source.slice(idx, tagEnd + 1);
        const close = source.slice(closeStart, closeEnd);
        out.push(`${open}${transform(type, seq[0].full)}${close}`);
        cursor = closeEnd;
      } else {
        out.push(source.slice(cursor, tagEnd + 1));
        cursor = tagEnd + 1;
      }
    }
    return out.join("");
  };

  // 1. First, handle cases where the whole list container is wrapped in <ins> or <del>
  let result = rewriteDiffWrappedElements(
    html,
    /^<(ul|ol|dl)(?=[\s>])/i,
    (type, list) => {
      const marker =
        type === "ins"
          ? ' data-all-inserted="true"'
          : ' data-all-deleted="true"';

      return list.replace(
        /<li([^>]*)>/gi,
        (liMatch: string, attrs: string) => {
          if (
            attrs.includes('data-all-inserted="true"') ||
            attrs.includes('data-all-deleted="true"')
          ) {
            return liMatch;
          }
          return `<li${attrs}${marker}>`;
        },
      );
    },
  );

  // 2. Then handle cases where the whole <li> is wrapped in <ins> or <del>
  result = rewriteDiffWrappedElements(
    result,
    /^<(li)(?=[\s>])/i,
    (type, li) =>
      type === "ins"
        ? li.replace(/^<li/i, '<li data-all-inserted="true"')
        : li.replace(/^<li/i, '<li data-all-deleted="true"'),
  );

  // 3. Then handle cases where the markers are INSIDE the <li>
  result = (() => {
    const out: string[] = [];
    let cursor = 0;
    const liOpenRegex = /<li(?=[\s>])/gi;

    const stripInsignificant = (s: string) => {
      let current = s;
      let previous: string;
      const tagRegex =
        /<\/?(strong|em|b|i|concept|code|s|span|a|p|div|br|section)\b[^>]*>/gi;
      do {
        previous = current;
        current = current.replace(tagRegex, "");
      } while (current !== previous);
      return current
        .replace(/[.\s]+/g, "")
        .replace(/\u21a9[\ufe0e\ufe0f]?/g, "") // Strip backref emoji variants (↩︎)
        .trim();
    };

    while (cursor < result.length) {
      liOpenRegex.lastIndex = cursor;
      const m = liOpenRegex.exec(result);
      if (!m) {
        out.push(result.slice(cursor));
        break;
      }

      const idx = m.index;
      const tagEnd = findOpeningTagEnd(result, idx);
      if (tagEnd === -1) {
        out.push(result.slice(cursor));
        break;
      }
      const closeEnd = findClosing(result, idx, "li");
      if (closeEnd === -1) {
        out.push(result.slice(cursor, tagEnd + 1));
        cursor = tagEnd + 1;
        continue;
      }

      const liParts = extractBalancedInner(result, idx, tagEnd, closeEnd, 2);
      if (!liParts) {
        out.push(result.slice(cursor, closeEnd));
        cursor = closeEnd;
        continue;
      }
      const attrs = liParts.attrs;
      const content = liParts.inner;

      if (
        attrs.includes('data-all-inserted="true"') ||
        attrs.includes('data-all-deleted="true"') ||
        /<li\b/i.test(content)
      ) {
        // Skip outer <li> and continue scanning inside so nested leaf <li> items are still processed
        out.push(result.slice(cursor, tagEnd + 1));
        cursor = tagEnd + 1;
        continue;
      }

      const hasIns = /<ins\b/i.test(content);
      const hasDel = /<del\b/i.test(content);
      const withoutIns = content.replace(/<ins\b[^>]*>[\s\S]*?<\/ins>/gi, "");
      const withoutDel = content.replace(/<del\b[^>]*>[\s\S]*?<\/del>/gi, "");
      let newAttrs = attrs;

      const allInserted = hasIns && stripInsignificant(withoutIns) === "";
      const allDeleted = hasDel && stripInsignificant(withoutDel) === "";
      if (allInserted && !allDeleted) {
        newAttrs += ' data-all-inserted="true"';
      } else if (allDeleted && !allInserted) {
        newAttrs += ' data-all-deleted="true"';
      }

      out.push(result.slice(cursor, idx));
      if (newAttrs === attrs) {
        out.push(result.slice(idx, closeEnd));
      } else {
        out.push(`<li${newAttrs}>${content}</li>`);
      }
      cursor = closeEnd;
    }

    return out.join("");
  })();

  return result;
}

export function extractSharedReparentedLists(html: string): string {
  const normalizeListFragment = (fragment: string) =>
    fragment
      .replace(/&nbsp;/gi, " ")
      .replace(/\s+/g, " ")
      .trim();

  const listTagRegex = /^<(ul|ol|dl)(?=[\s>])/i;

  const findMatchingDeletedNestedListWrapper = (
    sourceHtml: string,
    beforeIndex: number,
    normalizedSharedList: string,
  ): { wrapper: string; index: number } | null => {
    const prefix = sourceHtml.slice(0, beforeIndex);
    let matchedDeletedWrapper: { wrapper: string; index: number } | null = null;
    let cursor = 0;
    const delRegex = /<del\b/gi;

    while (cursor < prefix.length) {
      delRegex.lastIndex = cursor;
      const dm = delRegex.exec(prefix);
      if (!dm) {
        break;
      }
      const delIdx = dm.index;
      const delTagEnd = findOpeningTagEnd(prefix, delIdx);
      if (delTagEnd === -1) {
        break;
      }
      const delCloseEnd = findClosing(prefix, delIdx, "del");
      if (delCloseEnd === -1) {
        cursor = delTagEnd + 1;
        continue;
      }
      const delParts = extractBalancedInner(
        prefix,
        delIdx,
        delTagEnd,
        delCloseEnd,
        3,
      );
      if (!delParts) {
        cursor = delCloseEnd;
        continue;
      }
      const delAttrs = delParts.attrs;
      if (!/class="[^"]*diff-block[^"]*"/i.test(delAttrs)) {
        cursor = delTagEnd + 1;
        continue;
      }
      const delContent = delParts.inner;
      const lists = extractTopLevelTagSequence(delContent, listTagRegex);
      if (lists && lists.length === 1) {
        if (normalizeListFragment(lists[0].full) === normalizedSharedList) {
          // Include optional single preceding empty <del></del> and trailing empty <del></del> wrappers
          let wrapperStart = delIdx;
          const leadingEmptyMatch = prefix
            .slice(0, delIdx)
            .match(/<del[^>]*>\s*<\/del>\s*$/i);
          if (leadingEmptyMatch) {
            wrapperStart = delIdx - leadingEmptyMatch[0].length;
          }
          let wrapperEnd = delCloseEnd;
          const trailingEmptyMatch = prefix
            .slice(delCloseEnd)
            .match(/^(?:\s*<del[^>]*>\s*<\/del>\s*)*/i);
          if (trailingEmptyMatch) {
            wrapperEnd = delCloseEnd + trailingEmptyMatch[0].length;
          }
          matchedDeletedWrapper = {
            wrapper: prefix.slice(wrapperStart, wrapperEnd),
            index: wrapperStart,
          };
        }
      }
      cursor = delCloseEnd;
    }
    return matchedDeletedWrapper;
  };

  const applyReparentedPass = (
    input: string,
    includeTrailingEmptyIns: boolean,
    matchInsSequence: (
      seq: BalancedTagMatch[],
      insAttrs: string,
    ) => { sharedList: string; buildReplacement: () => string } | null,
  ): string => {
    let current = input;
    let cursor = 0;
    const insRegex = /<ins\b/gi;

    while (cursor < current.length) {
      insRegex.lastIndex = cursor;
      const im = insRegex.exec(current);
      if (!im) {
        break;
      }
      const insIdx = im.index;
      const insTagEnd = findOpeningTagEnd(current, insIdx);
      if (insTagEnd === -1) {
        break;
      }
      const insCloseEnd = findClosing(current, insIdx, "ins");
      if (insCloseEnd === -1) {
        cursor = insTagEnd + 1;
        continue;
      }
      const insParts = extractBalancedInner(
        current,
        insIdx,
        insTagEnd,
        insCloseEnd,
        3,
      );
      if (!insParts) {
        cursor = insCloseEnd;
        continue;
      }
      const insAttrs = insParts.attrs;
      const insContent = insParts.inner;
      const seq = extractTopLevelTagSequence(insContent, listTagRegex);
      if (!seq) {
        cursor = insTagEnd + 1;
        continue;
      }
      const parsed = matchInsSequence(seq, insAttrs);
      if (!parsed) {
        cursor = insTagEnd + 1;
        continue;
      }

      let matchEnd = insCloseEnd;
      if (includeTrailingEmptyIns) {
        const trailingEmptyMatch = current
          .slice(insCloseEnd)
          .match(/^(?:\s*<ins[^>]*>\s*<\/ins>\s*)*/i);
        if (trailingEmptyMatch) {
          matchEnd = insCloseEnd + trailingEmptyMatch[0].length;
        }
      }

      const normalizedSharedList = normalizeListFragment(parsed.sharedList);
      const matchedDeleted = findMatchingDeletedNestedListWrapper(
        current,
        insIdx,
        normalizedSharedList,
      );
      if (!matchedDeleted) {
        cursor = matchEnd;
        continue;
      }

      const beforeDeleted = current.slice(0, matchedDeleted.index);
      const betweenDeletedAndMatch = current.slice(
        matchedDeleted.index + matchedDeleted.wrapper.length,
        insIdx,
      );
      const afterMatch = current.slice(matchEnd);
      const replacement = parsed.buildReplacement();

      current =
        beforeDeleted + betweenDeletedAndMatch + replacement + afterMatch;
      cursor =
        beforeDeleted.length +
        betweenDeletedAndMatch.length +
        replacement.length;
    }

    return current;
  };

  let result = applyReparentedPass(html, true, (seq, insAttrs) => {
    if (seq.length === 2 && /^\s*<li\b/i.test(seq[0].inner)) {
      return {
        sharedList: seq[1].full,
        buildReplacement: () =>
          `<ins${insAttrs}>${seq[0].full}</ins>\n${seq[1].full}`,
      };
    }
    return null;
  });

  result = applyReparentedPass(result, false, (seq) => {
    if (seq.length === 1) {
      return {
        sharedList: seq[0].full,
        buildReplacement: () => seq[0].full,
      };
    }
    return null;
  });

  return result;
}

/**
 * Repairs the upstream htmldiff-js <sup> bug in strict O(N) linear time:
 * htmldiff-js includes <sup> in specialCaseOpeningTagRegex (injecting <ins class="mod"> and
 * shifting <sup> on delete) but omits </sup> from specialCaseClosingTags.
 * Must run before restoreBlockAttributes so tagStack does not drift permanently to inIns=true.
 */
export function repairHtmldiffSupBug(html: string): string {
  const marker = '<ins class="mod">';
  const lower = html.toLowerCase();
  if (!lower.includes(marker) || !lower.includes("</sup>")) {
    return html;
  }

  // Incremental O(N) tracker for <sup> depth ignoring comments, attributes, and tags like <support>.
  let supScanPos = 0;
  let supDepth = 0;
  const advanceSupDepthTo = (targetPos: number) => {
    while (supScanPos < targetPos) {
      if (html[supScanPos] !== "<") {
        const nextLt = html.indexOf("<", supScanPos + 1);
        if (nextLt === -1 || nextLt >= targetPos) {
          supScanPos = targetPos;
          break;
        }
        supScanPos = nextLt;
        continue;
      }
      if (html.startsWith("<!--", supScanPos)) {
        const commentEnd = html.indexOf("-->", supScanPos + 4);
        if (commentEnd === -1 || commentEnd + 3 > targetPos) {
          supScanPos = targetPos;
          break;
        }
        supScanPos = commentEnd + 3;
        continue;
      }
      const isClose = html[supScanPos + 1] === "/";
      const nameStart = isClose ? supScanPos + 2 : supScanPos + 1;
      const isSupTag =
        nameStart + 3 <= html.length &&
        lower.slice(nameStart, nameStart + 3) === "sup" &&
        (!html[nameStart + 3] || /[\s/>]/.test(html[nameStart + 3]));

      if (/[a-zA-Z!/]/.test(html[supScanPos + 1] || "")) {
        const tagEnd = findOpeningTagEnd(html, supScanPos + 1);
        if (tagEnd === -1 || tagEnd + 1 > targetPos) {
          supScanPos = targetPos;
          break;
        }
        if (isSupTag) {
          if (isClose) {
            if (supDepth > 0) {
              supDepth--;
            }
          } else {
            let k = tagEnd - 1;
            while (k > nameStart + 2 && /\s/.test(html[k])) {
              k--;
            }
            if (html[k] !== "/") {
              supDepth++;
            }
          }
        }
        supScanPos = tagEnd + 1;
        continue;
      }
      supScanPos++;
    }
  };

  const parts: string[] = [];
  let cursor = 0;
  const len = html.length;

  while (cursor < len) {
    const idx = lower.indexOf(marker, cursor);
    if (idx === -1) {
      parts.push(html.slice(cursor));
      break;
    }

    const innerStart = idx + marker.length;
    const supCloseIdx = lower.indexOf("</sup>", innerStart);
    if (supCloseIdx === -1) {
      // No more </sup> anywhere in the remaining string
      parts.push(html.slice(cursor));
      break;
    }

    const inner = html.slice(innerStart, supCloseIdx);
    const hasNestedSup = /<sup(?=[\s/>]|$)/i.test(inner);
    const innerDiffTokens = scanDiffTagTokens(inner);
    let openInsCount = 0;
    let closeInsCount = 0;
    for (const tok of innerDiffTokens) {
      if (tok.tagName === "ins" && !tok.isSelfClosing) {
        if (tok.isClosing) {
          closeInsCount++;
        } else {
          openInsCount++;
        }
      }
    }

    if (hasNestedSup || closeInsCount > 1) {
      parts.push(html.slice(cursor, innerStart));
      cursor = innerStart;
      continue;
    }

    advanceSupDepthTo(idx);
    const hasOpenSup = supDepth > 0;
    const isOuterInsAlreadyClosed = closeInsCount > openInsCount;

    parts.push(html.slice(cursor, idx));
    if (hasOpenSup) {
      if (isOuterInsAlreadyClosed) {
        // Outer <ins class="mod"> is already closed before </sup>; preserve valid nesting
        parts.push(html.slice(idx, supCloseIdx + 6));
      } else if (openInsCount > 0 && openInsCount === closeInsCount) {
        // Check if inner <ins>...</ins> spans already cover all visible non-tag text
        let outsideIns = "";
        let insPos = 0;
        let depth = 0;
        for (const tok of innerDiffTokens) {
          if (tok.tagName === "ins" && !tok.isSelfClosing) {
            if (!tok.isClosing) {
              if (depth === 0) {
                outsideIns += inner.slice(insPos, tok.start);
              }
              depth++;
            } else if (depth > 0) {
              depth--;
              if (depth === 0) {
                insPos = tok.end;
              }
            }
          }
        }
        outsideIns += inner.slice(insPos);
        if (stripHtmlTags(outsideIns).trim() === "") {
          parts.push(`${inner}</sup>`);
        } else {
          parts.push(`<ins class="mod">${inner}</ins></sup>`);
        }
      } else {
        // Outer <ins class="mod"> was left unclosed before </sup>
        parts.push(`<ins class="mod">${inner}</ins></sup>`);
      }
    } else if (isOuterInsAlreadyClosed) {
      // Outer <ins class="mod"> is already closed and </sup> has no matching <sup>
      parts.push(`<ins class="mod">${inner}`);
    } else {
      parts.push(`<ins class="mod">${inner}</ins>`);
    }
    cursor = supCloseIdx + 6;
    advanceSupDepthTo(cursor);
  }

  return parts.join("");
}

export function fixInvalidNesting(html: string): string {
  let fixed = repairHtmldiffSupBug(html);
  // 1. Fix order of closing tags for common inline elements in O(N) linear time
  const inlineTagSet = new Set([
    "strong",
    "em",
    "b",
    "i",
    "u",
    "s",
    "code",
    "span",
    "a",
    "mark",
    "sub",
    "sup",
  ]);
  const blockOrDiffStopTags = new Set([
    "p",
    "div",
    "section",
    "blockquote",
    "pre",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "li",
    "ul",
    "ol",
    "table",
    "tr",
    "td",
    "th",
    "ins",
    "del",
  ]);

  interface InlineFixTagToken {
    start: number;
    end: number;
    nameLower: string;
    rawName: string;
    attrs: string;
    isClose: boolean;
    isSelfClosing: boolean;
  }

  const tokenizeInlineAndBlockTags = (input: string): InlineFixTagToken[] => {
    const tokens: InlineFixTagToken[] = [];
    const len = input.length;
    let i = 0;

    while (i < len) {
      if (input[i] !== "<") {
        const nextLt = input.indexOf("<", i + 1);
        if (nextLt === -1) {
          break;
        }
        i = nextLt;
        continue;
      }

      if (input.startsWith("<!--", i)) {
        const endComment = input.indexOf("-->", i + 4);
        if (endComment === -1) {
          break;
        }
        i = endComment + 3;
        continue;
      }

      if (input[i + 1] === "/") {
        const m = /^<\/([a-z][a-z0-9-]*)(?=[\s/>]|$)/i.exec(
          input.slice(i, i + 64),
        );
        if (m) {
          const closeEnd = findOpeningTagEnd(input, i + 2 + m[1].length);
          if (closeEnd === -1) {
            break;
          }
          tokens.push({
            start: i,
            end: closeEnd + 1,
            nameLower: m[1].toLowerCase(),
            rawName: m[1],
            attrs: "",
            isClose: true,
            isSelfClosing: false,
          });
          i = closeEnd + 1;
          continue;
        }
        i++;
        continue;
      }

      if (/[a-zA-Z]/.test(input[i + 1] || "")) {
        const m = /^<([a-z][a-z0-9-]*)(?=[\s/>]|$)/i.exec(
          input.slice(i, i + 64),
        );
        if (m) {
          const nameEnd = i + 1 + m[1].length;
          const tagEnd = findOpeningTagEnd(input, nameEnd);
          if (tagEnd === -1) {
            break;
          }
          let k = tagEnd - 1;
          while (k >= nameEnd && /\s/.test(input[k])) {
            k--;
          }
          const isSelfClosing = k >= nameEnd && input[k] === "/";
          tokens.push({
            start: i,
            end: tagEnd + 1,
            nameLower: m[1].toLowerCase(),
            rawName: m[1],
            attrs: input.slice(nameEnd, tagEnd),
            isClose: false,
            isSelfClosing,
          });
          i = tagEnd + 1;
          continue;
        }
      }

      i++;
    }

    return tokens;
  };

  const applyStep1Linear = (input: string): string => {
    const tokens = tokenizeInlineAndBlockTags(input);
    const out: string[] = [];
    let cursor = 0;
    let ti = 0;

    while (ti < tokens.length) {
      const tok = tokens[ti];
      if (
        tok.isClose ||
        tok.isSelfClosing ||
        (tok.nameLower !== "ins" && tok.nameLower !== "del")
      ) {
        ti++;
        continue;
      }

      let tj = ti + 1;
      while (
        tj < tokens.length &&
        !blockOrDiffStopTags.has(tokens[tj].nameLower)
      ) {
        tj++;
      }

      if (tj >= tokens.length) {
        break;
      }

      const stopTok = tokens[tj];
      if (!stopTok.isClose || stopTok.nameLower !== tok.nameLower) {
        ti = stopTok.isClose ? tj + 1 : tj;
        continue;
      }

      // Span (ti .. tj) has no block or diff tags. Find the first inline closing tag </t2>.
      const inlineDepth = new Map<string, number>();
      let handled = false;
      for (let k = ti + 1; k < tj; k++) {
        const innerTok = tokens[k];
        if (!inlineTagSet.has(innerTok.nameLower)) {
          continue;
        }
        if (!innerTok.isClose) {
          if (!innerTok.isSelfClosing) {
            inlineDepth.set(
              innerTok.nameLower,
              (inlineDepth.get(innerTok.nameLower) ?? 0) + 1,
            );
          }
          continue;
        }

        // First inline closing tag encountered inside <ins>/<del>
        const depth = inlineDepth.get(innerTok.nameLower) ?? 0;
        const isKatex =
          innerTok.nameLower === "span" &&
          /\bclass=["']?[^"']*\bkatex\b/i.test(
            input.slice(tok.start, stopTok.end),
          );
        if (depth <= 0 && !isKatex) {
          const c1 = input.slice(tok.end, innerTok.start);
          const c2 = input.slice(innerTok.end, stopTok.start);
          out.push(
            input.slice(cursor, tok.start),
            `<${tok.rawName}${tok.attrs}>${c1}${c2}</${tok.rawName}></${innerTok.rawName}>`,
          );
          cursor = stopTok.end;
        }
        handled = true;
        break;
      }

      if (handled || tj > ti) {
        ti = tj + 1;
      } else {
        ti++;
      }
    }

    if (cursor === 0) {
      return input;
    }
    out.push(input.slice(cursor));
    return out.join("");
  };

  fixed = applyStep1Linear(fixed);

  // 2. Remove redundant nested diff tags (e.g., <ins><ins>...</ins></ins>) without crossing tag boundaries
  if (hasDiffNesting(fixed)) {
    const redundantDiffPattern =
      /<(ins|del)\b([^>]*)>(\s*)<\1\b([^>]*)>((?:(?!<\/?\1\b)[\s\S])*?)<\/\1>(\s*)<\/\1>/gi;
    let step2Iterations = 0;
    while (hasDiffNesting(fixed) && step2Iterations++ < 20) {
      const prev = fixed;
      fixed = fixed.replace(
        redundantDiffPattern,
        (_m, tag, a1, s1, a2, content, s2) => {
          const baseCls = tag.toLowerCase() === "ins" ? "diffins" : "diffdel";
          const hasBlock =
            /\bdiff-block\b/i.test(a1) || /\bdiff-block\b/i.test(a2);
          const cls = hasBlock ? `${baseCls} diff-block` : baseCls;
          return `<${tag} class="${cls}">${s1}${content}${s2}</${tag}>`;
        },
      );
      if (fixed === prev) {
        break;
      }
    }
  }

  // 3. Fix cases where an inline tag is opened outside and closed inside (reversed) in O(N) linear time.
  // Keep c1 (unchanged text between <itag> and <dtag>) outside the diff wrapper.
  const applyStep3Linear = (input: string): string => {
    const tokens = tokenizeInlineAndBlockTags(input);
    const out: string[] = [];
    let cursor = 0;
    let segStartTokenIdx = 0;
    let ti = 0;

    while (ti < tokens.length) {
      const tok = tokens[ti];
      if (!blockOrDiffStopTags.has(tok.nameLower)) {
        ti++;
        continue;
      }

      if (
        tok.isClose ||
        tok.isSelfClosing ||
        (tok.nameLower !== "ins" && tok.nameLower !== "del")
      ) {
        segStartTokenIdx = ti + 1;
        ti++;
        continue;
      }

      // tok is an opening <ins>/<del>. Check if it closes before any block/diff tag.
      let tj = ti + 1;
      while (
        tj < tokens.length &&
        !blockOrDiffStopTags.has(tokens[tj].nameLower)
      ) {
        tj++;
      }

      if (tj >= tokens.length) {
        break;
      }

      const stopTok = tokens[tj];
      if (!stopTok.isClose || stopTok.nameLower !== tok.nameLower) {
        segStartTokenIdx = stopTok.isClose ? tj + 1 : tj;
        ti = stopTok.isClose ? tj + 1 : tj;
        continue;
      }

      // Compute the unique candidate opening inline tag per tag name in (segStartTokenIdx .. ti)
      const openStacks = new Map<string, number[]>();
      for (let p = segStartTokenIdx; p < ti; p++) {
        const pt = tokens[p];
        if (!inlineTagSet.has(pt.nameLower)) {
          continue;
        }
        if (!pt.isClose) {
          if (!pt.isSelfClosing) {
            let st = openStacks.get(pt.nameLower);
            if (!st) {
              st = [];
              openStacks.set(pt.nameLower, st);
            }
            st.push(p);
          }
        } else {
          const st = openStacks.get(pt.nameLower);
          if (st && st.length > 0) {
            st.pop();
          }
        }
      }

      const candidateIndices: number[] = [];
      for (const [tagName, st] of openStacks.entries()) {
        if (st.length === 0) {
          continue;
        }
        const topIdx = st[st.length - 1];
        if (
          tagName === "span" &&
          /\bkatex\b/i.test(tokens[topIdx].attrs)
        ) {
          continue;
        }
        candidateIndices.push(topIdx);
      }

      if (candidateIndices.length > 0) {
        // Scan (ti + 1 .. tj - 1) once to find the first balanced matching </itag> for each tag name
        const innerDepth = new Map<string, number>();
        const firstMatchCloseIdx = new Map<string, number>();
        for (let k = ti + 1; k < tj; k++) {
          const kt = tokens[k];
          if (!inlineTagSet.has(kt.nameLower)) {
            continue;
          }
          if (!kt.isClose) {
            if (!kt.isSelfClosing) {
              innerDepth.set(
                kt.nameLower,
                (innerDepth.get(kt.nameLower) ?? 0) + 1,
              );
            }
          } else {
            const curD = innerDepth.get(kt.nameLower) ?? 0;
            if (curD === 0) {
              if (!firstMatchCloseIdx.has(kt.nameLower)) {
                firstMatchCloseIdx.set(kt.nameLower, k);
              }
            } else {
              innerDepth.set(kt.nameLower, curD - 1);
            }
          }
        }

        candidateIndices.sort((a, b) => a - b);
        for (const openIdx of candidateIndices) {
          const openTok = tokens[openIdx];
          const closeIdx = firstMatchCloseIdx.get(openTok.nameLower);
          if (closeIdx === undefined) {
            continue;
          }
          const closeTok = tokens[closeIdx];
          const c1 = input.slice(openTok.end, tok.start);
          const c2 = input.slice(tok.end, closeTok.start);
          const c3 = input.slice(closeTok.end, stopTok.start);
          const dclass = tok.nameLower === "ins" ? "diffins" : "diffdel";
          const dOpenAttrs = tok.attrs.trim()
            ? tok.attrs
            : ` class="${dclass}"`;
          const openInline = `<${openTok.rawName}${openTok.attrs}>`;
          const closeInline = `</${openTok.rawName}>`;

          let replacement: string;
          if (!c2.trim()) {
            replacement = `${openInline}${c1}${c2}${closeInline}<${tok.rawName}${dOpenAttrs}>${c3}</${tok.rawName}>`;
          } else if (!c3.trim()) {
            replacement = `${openInline}${c1}<${tok.rawName}${dOpenAttrs}>${c2}${c3}</${tok.rawName}>${closeInline}`;
          } else {
            replacement = `${openInline}${c1}<${tok.rawName}${dOpenAttrs}>${c2}</${tok.rawName}>${closeInline}<${tok.rawName}${dOpenAttrs}>${c3}</${tok.rawName}>`;
          }

          out.push(input.slice(cursor, openTok.start), replacement);
          cursor = stopTok.end;
          break;
        }
      }

      segStartTokenIdx = tj + 1;
      ti = tj + 1;
    }

    if (cursor === 0) {
      return input;
    }
    out.push(input.slice(cursor));
    return out.join("");
  };

  fixed = applyStep3Linear(fixed);

  // 4. Promote internal diffs to block level if they effectively cover the entire content of a block-like element.
  // Use depth-aware findClosing() so nested blocks (e.g. <div><div>...</div></div>) are not cut short at inner close tags.
  // Also propagate cross-block <ins>/<del> spans across contiguous sibling blocks so closing tags in later blocks are not dropped.
  const blockLikeTags = "p|li|div|h[1-6]|section|dt|dd";

  interface OpenDiffEntry {
    tag: "ins" | "del";
    openTag: string;
  }

  const scanDiffTagStack = (
    fragment: string,
    initialStack: OpenDiffEntry[] = [],
  ): OpenDiffEntry[] => {
    const stack = [...initialStack];
    const diffTagRe =
      /<(ins|del)\b(?:[^>"']|"[^"]*"|'[^']*')*>|<\/(ins|del)\b[^>]*>/gi;
    let dm: RegExpExecArray | null;
    while ((dm = diffTagRe.exec(fragment)) !== null) {
      if (dm[1]) {
        if (!/\/\s*>$/.test(dm[0])) {
          stack.push({
            tag: dm[1].toLowerCase() as "ins" | "del",
            openTag: dm[0],
          });
        }
      } else if (dm[2]) {
        const closeTag = dm[2].toLowerCase() as "ins" | "del";
        const idx = stack.map((e) => e.tag).lastIndexOf(closeTag);
        if (idx !== -1) {
          stack.splice(idx);
        }
      }
    }
    return stack;
  };

  const hasMatchingClosureInSiblingBlocks = (
    source: string,
    startPos: number,
    unclosedStack: OpenDiffEntry[],
  ): boolean => {
    if (unclosedStack.length === 0) {
      return false;
    }
    let pos = startPos;
    let stack = [...unclosedStack];
    const siblingBlockRe = new RegExp(
      `^<(${blockLikeTags})\\b(?:[^>"']|"[^"]*"|'[^']*')*>`,
      "i",
    );

    while (pos < source.length && stack.length > 0) {
      while (pos < source.length && /\s/.test(source[pos])) {
        pos++;
      }
      if (pos >= source.length) {
        break;
      }
      const m = siblingBlockRe.exec(source.slice(pos));
      if (!m || /\/\s*>$/.test(m[0])) {
        return false;
      }
      const sibEnd = findClosing(source, pos, m[1]);
      if (sibEnd === -1) {
        return false;
      }
      const sibOpenEnd = pos + m[0].length;
      const sibCloseStart = source.lastIndexOf("<", sibEnd - 1);
      if (sibCloseStart < sibOpenEnd) {
        return false;
      }
      const sibContent = source.slice(sibOpenEnd, sibCloseStart);
      stack = scanDiffTagStack(sibContent, stack);
      if (stack.length === 0) {
        return true;
      }
      pos = sibEnd;
    }

    return stack.length === 0;
  };

  const promoteBlockDiffs = (input: string): string => {
    const openBlockLikeRe = new RegExp(
      `<(${blockLikeTags})\\b(?:[^>"']|"[^"]*"|'[^']*')*>`,
      "gi",
    );
    const parts: string[] = [];
    let cursor = 0;
    let carriedStack: OpenDiffEntry[] = [];

    while (cursor < input.length) {
      openBlockLikeRe.lastIndex = cursor;
      const openMatch = openBlockLikeRe.exec(input);
      if (!openMatch) {
        parts.push(input.slice(cursor));
        break;
      }

      const openStart = openMatch.index;
      const openTag = openMatch[0];
      const openEnd = openStart + openTag.length;
      const tagName = openMatch[1];

      const gap = input.slice(cursor, openStart);
      if (/\S/.test(gap)) {
        carriedStack = [];
      }

      // Skip self-closing tags
      if (/\/\s*>$/.test(openTag)) {
        carriedStack = [];
        parts.push(gap, openTag);
        cursor = openEnd;
        continue;
      }

      const closeEnd = findClosing(input, openStart, tagName);
      if (closeEnd === -1) {
        carriedStack = [];
        parts.push(gap, openTag);
        cursor = openEnd;
        continue;
      }

      const closeStart = input.lastIndexOf("<", closeEnd - 1);
      const closeTag = input.slice(closeStart, closeEnd);
      const content = input.slice(openEnd, closeStart);

      const effectiveContent =
        carriedStack.length > 0
          ? carriedStack.map((e) => e.openTag).join("") + content
          : content;

      const unclosedStack = scanDiffTagStack(effectiveContent);
      const nextCarriedStack =
        unclosedStack.length > 0 &&
        hasMatchingClosureInSiblingBlocks(input, closeEnd, unclosedStack)
          ? unclosedStack
          : [];

      // ALWAYS balance tags within the block first to prevent leaks
      const balancedContent = balanceDiffTags(effectiveContent);

      // Only promote if the ENTIRE content is wrapped in diff tags,
      // AND they are all of the same type.
      const allIns =
        balancedContent
          .replace(/<ins\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/ins>/gi, "")
          .trim() === "";
      const allDel =
        balancedContent
          .replace(/<del\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/del>/gi, "")
          .trim() === "";

      parts.push(gap);
      const isListItem = tagName.toLowerCase() === "li";
      if (isListItem && (allIns || allDel) && !(allIns && allDel)) {
        // Never wrap <li> in <ins>/<li> or <del>/<li> (invalid HTML; breaks li + li).
        // Keep ghost-item markers on <li> and keep balanced diff tags inside <li>.
        const markerAttr = allIns
          ? 'data-all-inserted="true"'
          : 'data-all-deleted="true"';
        const nextOpenTag = openTag.includes(markerAttr)
          ? openTag
          : openTag.replace(/>$/, ` ${markerAttr}>`);
        parts.push(`${nextOpenTag}${balancedContent}${closeTag}`);
      } else if (allIns && !allDel) {
        const inner = balancedContent.replace(
          /<ins\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/ins>/gi,
          "$1",
        );
        parts.push(
          `<ins class="diffins diff-block">${openTag}${inner}${closeTag}</ins>`,
        );
      } else if (allDel && !allIns) {
        const inner = balancedContent.replace(
          /<del\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/del>/gi,
          "$1",
        );
        parts.push(
          `<del class="diffdel diff-block">${openTag}${inner}${closeTag}</del>`,
        );
      } else {
        parts.push(openTag + promoteBlockDiffs(balancedContent) + closeTag);
      }
      carriedStack = nextCarriedStack;
      cursor = closeEnd;
    }

    return parts.join("");
  };

  fixed = promoteBlockDiffs(fixed);

  return fixed;
}

const LIST_CONTAINER_TAGS = new Set(["ol", "ul", "dl"]);

function hasClosingTagInSet(html: string, tagNames: Set<string>): boolean {
  let i = 0;
  const len = html.length;
  while (i < len) {
    if (html[i] !== "<") {
      const nextLt = html.indexOf("<", i + 1);
      if (nextLt === -1) {
        break;
      }
      i = nextLt;
      continue;
    }
    if (html.startsWith("<!--", i)) {
      const commentEnd = html.indexOf("-->", i + 4);
      if (commentEnd === -1) {
        break;
      }
      i = commentEnd + 3;
      continue;
    }
    if (html[i + 1] === "/") {
      const m = /^<\/([a-z][a-z0-9-]*)(?=[\s/>]|$)/i.exec(
        html.slice(i, i + 32),
      );
      if (m && tagNames.has(m[1].toLowerCase())) {
        return true;
      }
    }
    const tagEnd = findOpeningTagEnd(html, i + 1);
    if (tagEnd === -1) {
      break;
    }
    i = tagEnd + 1;
  }
  return false;
}

export function normalizeListContainerChanges(html: string): string {
  const out: string[] = [];
  let cursor = 0;
  const openListRe = /<(ol|ul|dl)(?=[\s/>])/gi;

  while (cursor < html.length) {
    openListRe.lastIndex = cursor;
    const m = openListRe.exec(html);
    if (!m) {
      out.push(html.slice(cursor));
      break;
    }

    const oldStart = m.index;
    const oldTag = m[1];
    const oldTagLower = oldTag.toLowerCase();
    const oldTagEnd = findOpeningTagEnd(html, oldStart);
    if (oldTagEnd === -1) {
      out.push(html.slice(cursor));
      break;
    }

    if (html[oldTagEnd - 1] === "/") {
      out.push(html.slice(cursor, oldTagEnd + 1));
      cursor = oldTagEnd + 1;
      continue;
    }

    const oldCloseEnd = findClosing(html, oldStart, oldTagLower);
    if (oldCloseEnd === -1) {
      out.push(html.slice(cursor, oldTagEnd + 1));
      cursor = oldTagEnd + 1;
      continue;
    }

    const oldCloseStart = html.lastIndexOf("</", oldCloseEnd - 1);
    if (oldCloseStart <= oldTagEnd) {
      out.push(html.slice(cursor, oldCloseEnd));
      cursor = oldCloseEnd;
      continue;
    }

    const oldAttrs = html.slice(oldStart + 1 + oldTag.length, oldTagEnd);
    const oldInner = html.slice(oldTagEnd + 1, oldCloseStart);

    // Check if oldInner immediately opens a different list container tag (<ol|ul|dl>)
    let innerPos = 0;
    while (innerPos < oldInner.length && /\s/.test(oldInner[innerPos])) {
      innerPos++;
    }
    const newOpenMatch = /^<(ol|ul|dl)(?=[\s/>])/i.exec(
      oldInner.slice(innerPos, innerPos + 16),
    );
    if (!newOpenMatch) {
      out.push(html.slice(cursor, oldTagEnd + 1));
      cursor = oldTagEnd + 1;
      continue;
    }

    const newTag = newOpenMatch[1];
    const newTagLower = newTag.toLowerCase();
    if (newTagLower === oldTagLower) {
      out.push(html.slice(cursor, oldTagEnd + 1));
      cursor = oldTagEnd + 1;
      continue;
    }

    const newTagEndInInner = findOpeningTagEnd(oldInner, innerPos);
    if (newTagEndInInner === -1 || oldInner[newTagEndInInner - 1] === "/") {
      out.push(html.slice(cursor, oldTagEnd + 1));
      cursor = oldTagEnd + 1;
      continue;
    }

    // Check if </newTag> immediately follows </oldTag>
    let afterPos = oldCloseEnd;
    while (afterPos < html.length && /\s/.test(html[afterPos])) {
      afterPos++;
    }
    const newCloseMatch = new RegExp(`^<\\/${newTag}(?=[\\s>])`, "i").exec(
      html.slice(afterPos, afterPos + 16),
    );
    if (!newCloseMatch) {
      out.push(html.slice(cursor, oldTagEnd + 1));
      cursor = oldTagEnd + 1;
      continue;
    }

    const newCloseEnd = findOpeningTagEnd(html, afterPos);
    if (newCloseEnd === -1) {
      out.push(html.slice(cursor, oldTagEnd + 1));
      cursor = oldTagEnd + 1;
      continue;
    }

    const newAttrs = oldInner.slice(
      innerPos + 1 + newTag.length,
      newTagEndInInner,
    );
    const listBody = oldInner.slice(newTagEndInInner + 1);

    // Safety validation: ensure listBody contains no other list container tags
    // so normal nested lists (e.g. <ol><li><ul>...</ul></li></ol>) are never rewritten.
    if (
      hasOpeningTagInSet(listBody, LIST_CONTAINER_TAGS) ||
      hasClosingTagInSet(listBody, LIST_CONTAINER_TAGS)
    ) {
      out.push(html.slice(cursor, oldTagEnd + 1));
      cursor = oldTagEnd + 1;
      continue;
    }

    out.push(
      html.slice(cursor, oldStart),
      createStructuralListContainerDiff(
        oldTag,
        oldAttrs,
        listBody,
        newTag,
        newAttrs,
        listBody,
      ),
    );
    cursor = newCloseEnd + 1;
  }

  return out.join("");
}

export function createStructuralListContainerDiff(
  oldTag: string,
  oldAttrs: string,
  oldBody: string,
  newTag: string,
  newAttrs: string,
  newBody: string,
): string {
  // Strip opposite-polarity diff elements before wrapping so flattenDiffNesting
  // never splits the outer <del>/<ins> across <ol>/<ul>/<li> boundaries.
  const cleanOldBody = balanceDiffTags(
    cleanInnerDiffTags(stripDiffElements(oldBody, "ins"), "ins"),
  );
  const cleanNewBody = balanceDiffTags(
    cleanInnerDiffTags(stripDiffElements(newBody, "del"), "del"),
  );
  const oldList = `<${oldTag}${oldAttrs}>${cleanOldBody}</${oldTag}>`;
  const newList = `<${newTag}${newAttrs}>${cleanNewBody}</${newTag}>`;
  return `<del class="diffdel diff-block diff-list-container-change diff-list-container-change-old">${oldList}</del><ins class="diffins diff-block diff-list-container-change diff-list-container-change-new">${newList}</ins>`;
}

const NON_TEXT_SEMANTIC_TAGS = new Set([
  "img",
  "hr",
  "input",
  "svg",
  "video",
  "audio",
  "iframe",
  "canvas",
  "embed",
  "object",
  "picture",
]);

function stripDiffElements(html: string, type: "ins" | "del"): string {
  const openRe = new RegExp(`<${type}(?=[\\s/>])`, "gi");
  const parts: string[] = [];
  let cursor = 0;

  while (cursor < html.length) {
    openRe.lastIndex = cursor;
    const m = openRe.exec(html);
    if (!m) {
      parts.push(html.slice(cursor));
      break;
    }
    const idx = m.index;
    const tagEnd = findOpeningTagEnd(html, idx);
    if (tagEnd === -1) {
      parts.push(html.slice(cursor));
      break;
    }
    const closeEnd = findClosing(html, idx, type);
    if (closeEnd === -1) {
      parts.push(html.slice(cursor, tagEnd + 1));
      cursor = tagEnd + 1;
      continue;
    }
    parts.push(html.slice(cursor, idx));
    cursor = closeEnd;
  }

  return parts.join("");
}

export function checkIfAllContentIsWrapped(
  html: string,
  type: "ins" | "del",
): boolean {
  if (!areHtmlTagsBalanced(html)) {
    return false;
  }
  const totalText = stripHtmlTags(html).replace(/\s/g, "");
  const stripped = stripDiffElements(html, type);
  if (hasOpeningTagInSet(stripped, NON_TEXT_SEMANTIC_TAGS)) {
    return false;
  }
  const remaining = stripHtmlTags(stripped).replace(/\s/g, "");
  return remaining.length === 0 && totalText.length > 0;
}

export function cleanInnerDiffTags(html: string, type: "ins" | "del"): string {
  const diffTagRegex = new RegExp(`<\\/?${type}\\b[^>]*>`, "gi");
  let current = html;
  let previous: string;
  do {
    previous = current;
    current = current.replace(diffTagRegex, "");
  } while (current !== previous);
  return current;
}

/**
 * Labels block-level diff tags with human-readable descriptions based on their immediate child element.
 */
export function labelBlockDiffTags(html: string): string {
  return html.replace(
    /(<(?:ins|del)\b[^>]*class="[^"]*diff-block[^"]*"[^>]*>)(\s*<[a-z0-9-]+\b(?:[^>"']|"[^"]*"|'[^']*')*>)/gi,
    (match, openDiffTag: string, childOpenTag: string) => {
      if (openDiffTag.includes("data-diff-label")) {
        return match;
      }
      let label = "";
      if (/\bclass=["'][^"']*\bmermaid\b[^"']*["']/i.test(childOpenTag)) {
        label = "Mermaid Diagram";
      } else if (
        /\bclass=["'][^"']*\bkatex-(?:block|display)\b[^"']*["']/i.test(childOpenTag)
      ) {
        label = "Block math";
      } else if (/\bclass=["'][^"']*\bmarkdown-alert\b[^"']*["']/i.test(childOpenTag)) {
        label = "Alert";
      }

      if (label) {
        return openDiffTag.replace(/>$/, ` data-diff-label="${label}">`) + childOpenTag;
      }
      return match;
    },
  );
}

function stripDiffTagSide(html: string, tagToExclude: "del" | "ins"): string {
  const openMarker = `<${tagToExclude}`;
  if (!html.toLowerCase().includes(openMarker)) {
    return html;
  }
  const pattern = new RegExp(
    `<${tagToExclude}\\b[^>]*>((?:(?!<${tagToExclude}\\b)[\\s\\S])*?)<\\/${tagToExclude}>`,
    "gi",
  );
  let current = html;
  let previous: string;
  let iterations = 0;
  do {
    previous = current;
    current = current.replace(pattern, (match, inner) => {
      // htmldiff-js injects <ins class="mod"> around shared (equal) words when inline formatting
      // tags (strong, em, s, sub, sup, etc.) change. Unwrap <ins class="mod"> so shared words
      // and any nested <del> tags are retained when verifying the "old" side.
      if (
        tagToExclude === "ins" &&
        /^<ins\b[^>]*\bclass=["']mod["']/i.test(match)
      ) {
        return inner;
      }
      return " ";
    });
    iterations++;
  } while (
    current !== previous &&
    iterations < 10 &&
    current.toLowerCase().includes(openMarker)
  );
  return current;
}

/**
 * Checks whether any internal pipeline placeholder or token leaked into the final HTML output
 * without having been present in the original input HTML strings.
 */
export function hasUnrestoredPipelineTokens(
  finalHtml: string,
  tokens: Record<string, string> = {},
  sharedAttrToken?: string,
  oldHtml: string = "",
  newHtml: string = "",
): boolean {
  const lowerFinal = finalHtml.toLowerCase();
  const lowerOld = oldHtml.toLowerCase();
  const lowerNew = newHtml.toLowerCase();

  if (sharedAttrToken) {
    const lowerShared = sharedAttrToken.toLowerCase();
    if (
      lowerFinal.includes(lowerShared) &&
      !lowerOld.includes(lowerShared) &&
      !lowerNew.includes(lowerShared)
    ) {
      return true;
    }
  }

  for (const key of Object.keys(tokens)) {
    const lowerKey = key.toLowerCase();
    if (
      lowerFinal.includes(lowerKey) &&
      !lowerOld.includes(lowerKey) &&
      !lowerNew.includes(lowerKey)
    ) {
      return true;
    }
  }

  const internalPlaceholderMatch = finalHtml.match(
    /__PRE_CLEANUP_\d+_TOKEN__|PREDIFF_\d+_[a-z0-9]+_PLACEHOLDER|data(?:-attr-masked-|AttrMasked)[a-z0-9]+x[a-f0-9]{8}="true"|TK[0-9a-f]{12}(?:MERMAID|ALERT|CODEBLOCK|HR|MATHBLOCK|MATH|SECTION|TABLE|LIST_UL|LIST_OL|LIST_DL|ATTR)|TKCB\d+H[0-9a-f]{8}S(?:CHECKED|UNCHECKED)/i,
  );
  if (internalPlaceholderMatch) {
    const leaked = internalPlaceholderMatch[0].toLowerCase();
    if (!lowerOld.includes(leaked) && !lowerNew.includes(leaked)) {
      return true;
    }
  }

  return false;
}

/**
 * Verifies in O(N) linear time that all <ins> and <del> tags in the HTML string
 * are strictly balanced in LIFO order with no unclosed or stray closing diff tags.
 */
export function areDiffTagsBalanced(html: string): boolean {
  if (!/<(?:\/)?(?:ins|del)\b/i.test(html)) {
    return true;
  }
  const stack: string[] = [];
  for (const tok of scanDiffTagTokens(html)) {
    if (tok.isSelfClosing) {
      continue;
    }
    if (tok.isClosing) {
      if (stack.length === 0 || stack[stack.length - 1] !== tok.tagName) {
        return false;
      }
      stack.pop();
    } else {
      stack.push(tok.tagName);
    }
  }
  return stack.length === 0;
}

/**
 * Closed-loop post-condition sensor for the structural diff pipeline.
 * Verifies:
 * 1. No internal placeholder or attribute mask tokens leaked into the output.
 * 2. Both the "new" side (Shared + Inserted) and "old" side (Shared + Deleted) preserve content integrity.
 * 3. All <ins> and <del> diff tags are strictly balanced, and full HTML tag balance does not regress
 *    relative to the pre-refinement baseline (or balanced inputs when no baseline is provided).
 */
export function verifyPipelinePostConditions(
  oldHtml: string,
  newHtml: string,
  finalHtml: string,
  tokens: Record<string, string> = {},
  sharedAttrToken?: string,
  baselineHtml?: string,
): boolean {
  if (
    hasUnrestoredPipelineTokens(
      finalHtml,
      tokens,
      sharedAttrToken,
      oldHtml,
      newHtml,
    )
  ) {
    return false;
  }

  if (!areDiffTagsBalanced(finalHtml)) {
    return false;
  }

  if (!verifyDiffIntegrity(newHtml, finalHtml, "new")) {
    return false;
  }

  if (!verifyDiffIntegrity(oldHtml, finalHtml, "old")) {
    return false;
  }

  const shouldCheckFullBalance =
    baselineHtml !== undefined
      ? areHtmlTagsBalanced(baselineHtml)
      : areHtmlTagsBalanced(oldHtml) && areHtmlTagsBalanced(newHtml);

  if (shouldCheckFullBalance && !areHtmlTagsBalanced(finalHtml)) {
    return false;
  }

  return true;
}

/**
 * Verifies that the diff HTML contains all the significant content from the target version ("new" or "old").
 * If significant content is missing, it indicates a failure in htmldiff alignment or post-processing.
 */
export function verifyDiffIntegrity(
  targetHtml: string,
  diffHtml: string,
  side: "new" | "old" = "new",
): boolean {
  const strip = (html: string) => {
    return stripHtmlTags(html, " ")
      .replace(/\s+/g, " ")
      .trim();
  };

  const targetText = strip(targetHtml);

  // When verifying the "new" side (Shared + Inserted), exclude <del> blocks.
  // When verifying the "old" side (Shared + Deleted), exclude <ins> blocks.
  const excludedTag = side === "old" ? "ins" : "del";
  const diffSideHtml = stripDiffTagSide(diffHtml, excludedTag);
  const diffText = strip(diffSideHtml);
  const diffTextLower = diffText.toLowerCase();

  // We check for all alphanumeric words to ensure total integrity.
  // CJK characters (Han, Hiragana, Katakana, Hangul) are matched individually
  // because CJK text does not use whitespace delimiters and tag stripping
  // inserts spaces between previously contiguous CJK characters.
  const getWords = (text: string) => {
    const cjk = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}";
    const regex = new RegExp(`[${cjk}]|[^\\s\\p{P}\\p{S}${cjk}]+`, "gu");
    return text.toLowerCase().match(regex) || [];
  };

  const targetWords = getWords(targetText);
  if (targetWords.length === 0) {
    return true; // Nothing to check
  }

  const diffWordsMap = new Map<string, number>();
  for (const word of getWords(diffText)) {
    diffWordsMap.set(word, (diffWordsMap.get(word) || 0) + 1);
  }

  const targetWordsMap = new Map<string, number>();
  for (const word of targetWords) {
    targetWordsMap.set(word, (targetWordsMap.get(word) || 0) + 1);
  }

  const countSubstringOccurrences = (haystack: string, needle: string): number => {
    if (!needle) {
      return 0;
    }
    let count = 0;
    let pos = 0;
    while ((pos = haystack.indexOf(needle, pos)) !== -1) {
      count++;
      pos += needle.length;
    }
    return count;
  };

  let missingCount = 0;
  let totalChecked = 0;
  const missingWords: string[] = [];

  for (const [word, targetCount] of targetWordsMap.entries()) {
    let diffCount = diffWordsMap.get(word) || 0;
    if (diffCount < targetCount && word.length >= 2) {
      // htmldiff-js + cleanInnerDiffTags may strip inline tags (e.g. <sub>/<sup>) inside a deleted
      // block, concatenating adjacent tokens (e.g. "sensor<sub>sub</sub>" -> "sensorsub").
      diffCount = Math.max(
        diffCount,
        Math.min(targetCount, countSubstringOccurrences(diffTextLower, word)),
      );
    }
    if (diffCount < targetCount) {
      missingCount += (targetCount - diffCount);
      if (missingWords.length < 10) {
        missingWords.push(word);
      }
    }
    totalChecked += targetCount;
  }

  const failureThreshold = 0.02; // 2.0% margin of error
  const missingRatio = totalChecked > 0 ? missingCount / totalChecked : 0;
  const isBroken = missingRatio > failureThreshold;

  if (isBroken) {
    console.warn(
      `Integrity check (${side}) failed: missing ${missingCount}/${totalChecked} words (${(missingRatio * 100).toFixed(1)}%). Missing: ${missingWords.join(", ")}`,
    );
    return false;
  }

  return true;
}

export function restoreCheckboxes(
  html: string,
  tokens: Record<string, string>,
): string {
  const keys = Object.keys(tokens);
  if (keys.length === 0) {
    return html;
  }

  // Escape keys for regex
  const escapedKeys = keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const combinedRegex = new RegExp(escapedKeys.join("|"), "gi");

  return html.replace(combinedRegex, (match) => {
    // Find the original token key (case-insensitive)
    const originalKey = keys.find((k) => k.toUpperCase() === match.toUpperCase());
    if (originalKey !== undefined) {
      return tokens[originalKey];
    }
    return match;
  });
}
