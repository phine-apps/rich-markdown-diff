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

import MarkdownIt = require("markdown-it");

/**
 * Parses XML/JSX tag attributes, supporting string values, single/double quotes, 
 * and React curly braces e.g. prop={value} or prop="value".
 */
/**
 * Scans from an opening `{` of a JSX expression attribute to its matching `}`,
 * respecting single/double-quoted strings with backslash escapes and template literals
 * (including `${...}` interpolations). Returns the index of the matching `}`, or -1 if unclosed.
 */
function findMatchingJsxBrace(text: string, openBraceIdx: number): number {
  let depth = 1;
  let i = openBraceIdx + 1;
  let inQuote: '"' | "'" | null = null;
  let inTemplate = false;
  const templateExprDepths: number[] = [];

  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (inQuote) {
      if (ch === "\\" && i + 1 < text.length) {
        i += 2;
        continue;
      }
      if (ch === inQuote) {
        inQuote = null;
      }
      i++;
      continue;
    }
    if (inTemplate) {
      if (ch === "\\" && i + 1 < text.length) {
        i += 2;
        continue;
      }
      if (ch === "`") {
        inTemplate = false;
        i++;
        continue;
      }
      if (ch === "$" && text[i + 1] === "{") {
        depth++;
        templateExprDepths.push(depth);
        inTemplate = false;
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
    } else if (ch === "`") {
      inTemplate = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      if (
        templateExprDepths.length > 0 &&
        templateExprDepths[templateExprDepths.length - 1] === depth
      ) {
        templateExprDepths.pop();
        depth--;
        inTemplate = true;
        i++;
        continue;
      }
      depth--;
      if (depth === 0) {
        return i;
      }
    }
    i++;
  }
  return -1;
}

function parseAttributes(attrsText: string): [string, string][] {
  const attrs: [string, string][] = [];
  let i = 0;
  const len = attrsText.length;
  while (i < len) {
    while (i < len && /\s/.test(attrsText[i])) {
      i++;
    }
    if (i >= len) {
      break;
    }
    const nameMatch = /^[a-zA-Z0-9-]+/.exec(attrsText.slice(i));
    if (!nameMatch) {
      i++;
      continue;
    }
    const name = nameMatch[0];
    i += name.length;
    while (i < len && /\s/.test(attrsText[i])) {
      i++;
    }
    if (i < len && attrsText[i] === "=") {
      i++;
      while (i < len && /\s/.test(attrsText[i])) {
        i++;
      }
      if (i < len) {
        if (attrsText[i] === '"' || attrsText[i] === "'") {
          const quote = attrsText[i];
          const startVal = ++i;
          while (i < len && attrsText[i] !== quote) {
            i++;
          }
          const val = attrsText.slice(startVal, i);
          if (i < len) {
            i++;
          }
          attrs.push([name, val]);
          continue;
        } else if (attrsText[i] === "{") {
          const startVal = i + 1;
          const closeBraceIdx = findMatchingJsxBrace(attrsText, i);
          const endVal = closeBraceIdx >= 0 ? closeBraceIdx : len;
          const val = attrsText.slice(startVal, endVal);
          i = closeBraceIdx >= 0 ? closeBraceIdx + 1 : len;
          attrs.push([name, val]);
          continue;
        }
      }
    }
    attrs.push([name, ""]);
  }
  return attrs;
}

interface MdxTagInfo {
  tagName: string;
  attrsText: string;
  isSelfClosing: boolean;
  fullTag: string;
}

/**
 * Robustly parses an opening XML/JSX tag, respecting quotes (' and ") and curly braces ({ })
 * including escaped quotes and template literals inside JSX expressions so that
 * attribute values or expressions containing `>` do not prematurely terminate tag matching.
 */
function parseMdxTag(text: string): MdxTagInfo | null {
  const nameMatch = text.match(/^<([A-Z][a-zA-Z0-9]*|Tabs|TabItem|Steps|Card|Badge)\b/);
  if (!nameMatch) {
    return null;
  }
  const tagName = nameMatch[1];
  let inQuote: string | null = null;
  let tagEndIdx = -1;
  for (let i = nameMatch[0].length; i < text.length; i++) {
    const ch = text[i];
    if (inQuote) {
      if (ch === inQuote) {
        inQuote = null;
      }
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
    } else if (ch === "{") {
      const closeBraceIdx = findMatchingJsxBrace(text, i);
      if (closeBraceIdx === -1) {
        return null;
      }
      i = closeBraceIdx;
    } else if (ch === "," || ch === "<") {
      return null;
    } else if (ch === ">") {
      tagEndIdx = i;
      break;
    }
  }
  if (tagEndIdx === -1) {
    return null;
  }
  const fullTag = text.slice(0, tagEndIdx + 1);
  const inside = text.slice(nameMatch[0].length, tagEndIdx).trimEnd();
  const isSelfClosing = inside.endsWith("/") || fullTag.endsWith("/>");
  const attrsText = inside.replace(/\/$/, "");
  return { tagName, attrsText, isSelfClosing, fullTag };
}

interface MdxLineBalanceResult {
  closedAtZero: boolean;
  closeStart: number;
  closeEnd: number;
  endDepth: number;
  inHtmlComment: boolean;
}

/**
 * Scans a single line for case-sensitive opening and closing MDX tags matching `tagName`,
 * respecting inline backtick spans, single/multi-line HTML comments, nested tags, and identifier prefixes.
 */
function scanMdxTagBalanceOnLine(
  text: string,
  startIndex: number,
  initialDepth: number,
  tagName: string,
  initialInHtmlComment: boolean = false,
): MdxLineBalanceResult {
  const escapedTagName = tagName.replace(/[-\/\\^$*+?.()|[\]{}]/g, "\\$&");
  const closeTagRegex = new RegExp(`^<\\/\\s*${escapedTagName}(?:\\s[^>]*)?>`);

  let i = startIndex;
  let depth = initialDepth;
  let inHtmlComment = initialInHtmlComment;

  while (i < text.length) {
    if (text[i] === "\n" || text[i] === "\r") {
      break;
    }

    // Continue skipping an open multi-line HTML comment until `-->`
    if (inHtmlComment) {
      const endComment = text.indexOf("-->", i);
      if (endComment === -1) {
        break;
      }
      i = endComment + 3;
      inHtmlComment = false;
      continue;
    }

    // Skip balanced inline backtick code spans on the same line
    if (text[i] === "`") {
      let tickLen = 1;
      while (i + tickLen < text.length && text[i + tickLen] === "`") {
        tickLen++;
      }
      const closeTicks = "`".repeat(tickLen);
      let searchIdx = i + tickLen;
      let matchedClose = -1;
      while (searchIdx < text.length && text[searchIdx] !== "\n" && text[searchIdx] !== "\r") {
        const found = text.indexOf(closeTicks, searchIdx);
        if (found === -1) {
          break;
        }
        const beforeOk = found === 0 || text[found - 1] !== "`";
        const afterOk = found + tickLen >= text.length || text[found + tickLen] !== "`";
        if (beforeOk && afterOk) {
          matchedClose = found + tickLen;
          break;
        }
        searchIdx = found + 1;
      }
      i = matchedClose !== -1 ? matchedClose : i + tickLen;
      continue;
    }

    if (text[i] === "<") {
      // 1. Skip HTML comments: <!-- ... --> (including multi-line comments)
      if (text.startsWith("<!--", i)) {
        const endComment = text.indexOf("-->", i + 4);
        if (endComment === -1) {
          inHtmlComment = true;
          break;
        }
        i = endComment + 3;
        continue;
      }

      const rest = text.slice(i);

      // 2. Check for matching case-sensitive closing tag: </TagName ...>
      const closeMatch = rest.match(closeTagRegex);
      if (closeMatch) {
        depth--;
        const closeEnd = i + closeMatch[0].length;
        if (depth === 0) {
          return {
            closedAtZero: true,
            closeStart: i,
            closeEnd,
            endDepth: 0,
            inHtmlComment: false,
          };
        }
        i = closeEnd;
        continue;
      }

      // 3. Check for nested opening tag of the exact same name (ignore generics like Array<Card>)
      const hasIdentPrefix = i > 0 && /[a-zA-Z0-9_$]/.test(text[i - 1]);
      if (!hasIdentPrefix) {
        const child = parseMdxTag(rest);
        if (child && child.tagName === tagName) {
          if (!child.isSelfClosing) {
            depth++;
          }
          i += child.fullTag.length;
          continue;
        }
      }
    }
    i++;
  }

  return {
    closedAtZero: false,
    closeStart: -1,
    closeEnd: -1,
    endDepth: depth,
    inHtmlComment,
  };
}

/**
 * Finds the matching closing tag </tagName> on the same line, respecting
 * nested child tags of the same name, inline backtick spans, and HTML comments.
 * Returns null if no matching closing tag exists on the same line.
 */
function findSameLineClosing(
  text: string,
  startIndex: number,
  tagName: string,
): { closeStart: number; closeEnd: number; innerContent: string } | null {
  const result = scanMdxTagBalanceOnLine(text, startIndex, 1, tagName);
  if (!result.closedAtZero) {
    return null;
  }
  return {
    closeStart: result.closeStart,
    closeEnd: result.closeEnd,
    innerContent: text.slice(startIndex, result.closeStart),
  };
}

interface FenceState {
  char: string;
  len: number;
}

function updateFenceState(
  current: FenceState | null,
  rawLine: string,
): { fence: FenceState | null; isFenceBoundary: boolean } {
  const trimmed = rawLine.trim();
  if (!current) {
    const openMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
    if (openMatch) {
      const marker = openMatch[1];
      const info = openMatch[2];
      // CommonMark: backtick info strings cannot contain backticks
      if (marker[0] === "`" && info.includes("`")) {
        return { fence: null, isFenceBoundary: false };
      }
      return {
        fence: { char: marker[0], len: marker.length },
        isFenceBoundary: true,
      };
    }
    return { fence: null, isFenceBoundary: false };
  }

  const closeRegex = new RegExp(`^${current.char}{${current.len},}$`);
  if (closeRegex.test(trimmed)) {
    return { fence: null, isFenceBoundary: true };
  }
  return { fence: current, isFenceBoundary: false };
}

/**
 * Custom Markdown-It plugin that adds support for MDX elements (like Tabs, Badges, Cards, Steps)
 * and Docusaurus Admonitions (:::note etc.).
 */
export default function mdxPlugin(md: MarkdownIt) {
  
  // 1. Block Tag Parser (<Tabs>, <Card>, <Steps>, etc.)
  md.block.ruler.before("html_block", "mdx_block", (state, startLine, endLine, silent) => {
    const pos = state.bMarks[startLine] + state.tShift[startLine];
    const max = state.eMarks[startLine];
    const lineText = state.src.slice(pos, max).trim();

    const tagInfo = parseMdxTag(lineText);
    if (!tagInfo) {
      return false;
    }

    const { tagName, attrsText, isSelfClosing, fullTag } = tagInfo;
    const attrs = parseAttributes(attrsText);
    const isBadge = tagName.toLowerCase() === "badge";

    if (isSelfClosing) {
      const restOfLine = lineText.slice(fullTag.length).trim();
      if (restOfLine.length === 0) {
        if (silent) {
          return true;
        }
        const token = state.push("mdx_self_closing", "div", 0);
        token.markup = fullTag;
        token.map = [startLine, startLine + 1];
        token.meta = { tagName, attrs };
        state.line = startLine + 1;
        return true;
      }
      // Followed by inline content on the same line; delegate to paragraph/inline parser
      return false;
    }

    // Check if the tag is closed on the SAME line
    const openLineScan = scanMdxTagBalanceOnLine(
      lineText,
      fullTag.length,
      1,
      tagName,
    );
    if (openLineScan.closedAtZero) {
      const sameLineClose = {
        closeStart: openLineScan.closeStart,
        closeEnd: openLineScan.closeEnd,
        innerContent: lineText.slice(fullTag.length, openLineScan.closeStart),
      };
      const afterClose = lineText.slice(sameLineClose.closeEnd).trim();
      if (afterClose.length > 0) {
        // Tag is followed by other content on the same line; delegate to inline parser
        return false;
      }

      if (silent) {
        return true;
      }

      if (isBadge) {
        const hasText = attrs.some(([k]) => k.toLowerCase() === "text");
        if (!hasText) {
          attrs.push(["text", sameLineClose.innerContent.trim()]);
        }
        const token = state.push("mdx_self_closing", "div", 0);
        token.markup = lineText;
        token.map = [startLine, startLine + 1];
        token.meta = { tagName, attrs };
        state.line = startLine + 1;
        return true;
      }

      const tokenOpen = state.push("mdx_open", "div", 1);
      tokenOpen.markup = fullTag;
      tokenOpen.map = [startLine, startLine + 1];
      tokenOpen.meta = { tagName, attrs };

      if (sameLineClose.innerContent.trim().length > 0) {
        const tokenInline = state.push("inline", "", 0);
        tokenInline.content = sameLineClose.innerContent.trim();
        tokenInline.children = [];
        tokenInline.map = [startLine, startLine + 1];
      }

      const tokenClose = state.push("mdx_close", "div", -1);
      tokenClose.markup = `</${tagName}>`;
      tokenClose.map = [startLine, startLine + 1];
      tokenClose.meta = { tagName };

      state.line = startLine + 1;
      return true;
    }

    // Multi-line block tags containing nested content (requires searching for matching closing tag </Tag>)
    const openLineAfter = lineText.slice(fullTag.length).trim();
    let nextLine = startLine + 1;
    let depth = openLineScan.endDepth;
    let inHtmlComment = openLineScan.inHtmlComment;
    let fence: FenceState | null =
      !inHtmlComment && openLineAfter.length > 0
        ? updateFenceState(null, openLineAfter).fence
        : null;
    const closeTag = `</${tagName}>`;
    let closeLineBefore = "";
    let closeLineAfter = "";
    let closeRawStart = -1;
    let closeRawEnd = -1;
    let foundClose = false;

    while (nextLine < endLine) {
      const nextPos = state.bMarks[nextLine] + state.tShift[nextLine];
      const nextMax = state.eMarks[nextLine];
      const rawNextSlice = state.src.slice(nextPos, nextMax);
      const leadingWs = rawNextSlice.length - rawNextSlice.trimStart().length;
      const nextLineText = rawNextSlice.trim();

      if (!inHtmlComment) {
        const fenceRes = updateFenceState(fence, nextLineText);
        fence = fenceRes.fence;
        if (fenceRes.isFenceBoundary || fence !== null) {
          nextLine++;
          continue;
        }
      }

      const scan = scanMdxTagBalanceOnLine(
        nextLineText,
        0,
        depth,
        tagName,
        inHtmlComment,
      );
      depth = scan.endDepth;
      inHtmlComment = scan.inHtmlComment;
      if (scan.closedAtZero) {
        closeLineBefore = nextLineText.slice(0, scan.closeStart).trimEnd();
        closeLineAfter = nextLineText.slice(scan.closeEnd).trim();
        closeRawStart = nextPos + leadingWs + scan.closeStart;
        closeRawEnd = nextPos + leadingWs + scan.closeEnd;
        foundClose = true;
        break;
      }
      nextLine++;
    }

    if (!foundClose) {
      // No matching closing tag exists before EOF; fall back to standard Markdown parsing
      // instead of swallowing the rest of the document into a custom component card.
      return false;
    }

    if (silent) {
      return true;
    }

    const tokenOpen = state.push("mdx_open", "div", 1);
    tokenOpen.markup = fullTag;
    tokenOpen.map = [startLine, startLine + 1];
    tokenOpen.meta = { tagName, attrs };

    // Recursively parse inner lines as Markdown block tokens.
    // When content follows the opening tag on startLine (e.g. `<Card>Hello` or `<Card><Card>`),
    // temporarily advance startLine's bMark past the opening tag so markdown-it tokenizes it
    // seamlessly alongside lines [startLine + 1 .. nextLine) with accurate line mappings.
    const oldParentType = state.parentType;
    state.parentType = "block" as any;
    if (openLineAfter.length > 0) {
      const oldBMark = state.bMarks[startLine];
      const oldTShift = state.tShift[startLine];
      const oldSCount = state.sCount[startLine];
      const rawOpenSlice = state.src.slice(pos, max);
      const tagIdx = rawOpenSlice.indexOf(fullTag);
      let afterPos = pos + (tagIdx >= 0 ? tagIdx : 0) + fullTag.length;
      while (
        afterPos < max &&
        (state.src[afterPos] === " " || state.src[afterPos] === "\t")
      ) {
        afterPos++;
      }
      state.bMarks[startLine] = afterPos;
      state.tShift[startLine] = 0;
      state.sCount[startLine] = state.blkIndent;
      try {
        state.md.block.tokenize(state, startLine, nextLine);
      } finally {
        state.bMarks[startLine] = oldBMark;
        state.tShift[startLine] = oldTShift;
        state.sCount[startLine] = oldSCount;
      }
    } else {
      state.md.block.tokenize(state, startLine + 1, nextLine);
    }

    if (closeLineBefore.length > 0 && closeRawStart >= 0) {
      const oldEMark = state.eMarks[nextLine];
      state.eMarks[nextLine] = closeRawStart;
      try {
        state.md.block.tokenize(state, nextLine, nextLine + 1);
      } finally {
        state.eMarks[nextLine] = oldEMark;
      }
    }
    state.parentType = oldParentType;

    const tokenClose = state.push("mdx_close", "div", -1);
    tokenClose.markup = closeTag;
    tokenClose.map = [nextLine, nextLine + 1];
    tokenClose.meta = { tagName };

    if (closeLineAfter.length > 0 && closeRawEnd >= 0) {
      const oldBMark = state.bMarks[nextLine];
      const oldTShift = state.tShift[nextLine];
      const oldSCount = state.sCount[nextLine];
      const nextMax = state.eMarks[nextLine];
      let afterPos = closeRawEnd;
      while (
        afterPos < nextMax &&
        (state.src[afterPos] === " " || state.src[afterPos] === "\t")
      ) {
        afterPos++;
      }
      state.bMarks[nextLine] = afterPos;
      state.tShift[nextLine] = 0;
      state.sCount[nextLine] = state.blkIndent;
      try {
        state.md.block.tokenize(state, nextLine, nextLine + 1);
      } finally {
        state.bMarks[nextLine] = oldBMark;
        state.tShift[nextLine] = oldTShift;
        state.sCount[nextLine] = oldSCount;
      }
    }

    state.line = Math.min(nextLine + 1, endLine);
    return true;
  });

  // 2. Docusaurus Admonition Parser (:::note, :::danger, etc.)
  md.block.ruler.before("html_block", "mdx_admonition", (state, startLine, endLine, silent) => {
    const pos = state.bMarks[startLine] + state.tShift[startLine];
    const max = state.eMarks[startLine];
    const lineText = state.src.slice(pos, max).trim();

    // Match admonition open trigger: starts with 3+ colons (::: or ::::)
    const match = lineText.match(/^(:{3,})\s*([a-zA-Z0-9-]+)(?:\s+(.*))?$/);
    if (!match) {
      return false;
    }

    const openColons = match[1].length;
    const type = match[2].toLowerCase();
    const title = match[3] ? match[3].trim() : "";

    let nextLine = startLine + 1;
    const colonStack: number[] = [openColons];
    let fence: FenceState | null = null;
    while (nextLine < endLine) {
      const nextPos = state.bMarks[nextLine] + state.tShift[nextLine];
      const nextMax = state.eMarks[nextLine];
      const nextLineText = state.src.slice(nextPos, nextMax).trim();

      const fenceRes = updateFenceState(fence, nextLineText);
      fence = fenceRes.fence;
      if (fenceRes.isFenceBoundary || fence !== null) {
        nextLine++;
        continue;
      }

      const nestedOpen = nextLineText.match(/^(:{3,})\s*[a-zA-Z0-9-]+(?:\s+.*)?$/);
      if (nestedOpen) {
        colonStack.push(nestedOpen[1].length);
        nextLine++;
        continue;
      }

      const closeMatch = nextLineText.match(/^(:{3,})$/);
      if (closeMatch && closeMatch[1].length >= colonStack[colonStack.length - 1]) {
        colonStack.pop();
        if (colonStack.length === 0) {
          break;
        }
      }
      nextLine++;
    }

    if (colonStack.length > 0) {
      // Unclosed admonition; fall back to standard Markdown parsing
      return false;
    }

    if (silent) {
      return true;
    }

    const tokenOpen = state.push("admonition_open", "div", 1);
    tokenOpen.markup = lineText;
    tokenOpen.map = [startLine, startLine + 1];
    tokenOpen.meta = { type, title };

    // Recursively parse inner content as standard Markdown
    const oldParentType = state.parentType;
    state.parentType = "block" as any;
    state.md.block.tokenize(state, startLine + 1, nextLine);
    state.parentType = oldParentType;

    const tokenClose = state.push("admonition_close", "div", -1);
    tokenClose.markup = ":".repeat(openColons);
    tokenClose.map = [nextLine, nextLine + 1];

    state.line = Math.min(nextLine + 1, endLine);
    return true;
  });

  // 3. Inline Tag Parser (<Badge />, <Card /> inside paragraphs)
  md.inline.ruler.before("html_inline", "mdx_inline", (state, silent) => {
    const max = state.posMax;
    const src = state.src;
    if (src.charCodeAt(state.pos) !== 0x3C /* < */) {
      return false;
    }

    // Do not treat generic type arguments attached to an identifier (e.g. Array<Foo>, Promise<Response>)
    // as inline MDX components.
    if (state.pos > 0 && /[a-zA-Z0-9_$]/.test(src[state.pos - 1])) {
      return false;
    }

    const tail = src.slice(state.pos, max);
    const tagInfo = parseMdxTag(tail);
    if (!tagInfo) {
      return false;
    }

    const { tagName, attrsText, isSelfClosing, fullTag } = tagInfo;
    const attrs = parseAttributes(attrsText);
    const isBadge = tagName.toLowerCase() === "badge";

    if (isSelfClosing) {
      if (!silent) {
        const token = state.push("mdx_inline", "span", 0);
        token.markup = fullTag;
        token.meta = { tagName, attrs, isSelfClosing: true };
      }
      state.pos += fullTag.length;
      return true;
    }

    const sameLineClose = findSameLineClosing(tail, fullTag.length, tagName);
    if (!sameLineClose) {
      return false;
    }

    if (!silent) {
      if (isBadge) {
        const hasText = attrs.some(([k]) => k.toLowerCase() === "text");
        if (!hasText) {
          attrs.push(["text", sameLineClose.innerContent.trim()]);
        }
      }
      const token = state.push("mdx_inline", "span", 0);
      token.markup = tail.slice(0, sameLineClose.closeEnd);
      token.meta = {
        tagName,
        attrs,
        isSelfClosing: false,
        content: sameLineClose.innerContent,
      };
    }

    state.pos += sameLineClose.closeEnd;
    return true;
  });

  // 4. Token Renderers (HTML Generator)
  
  // Helper to extract a property value from a key-value attribute array
  const getAttr = (attrs: [string, string][], key: string): string => {
    const pair = attrs.find(([k]) => k.toLowerCase() === key.toLowerCase());
    return pair ? pair[1] : "";
  };

  md.renderer.rules.mdx_open = (tokens, idx) => {
    const token = tokens[idx];
    const { tagName, attrs }: { tagName: string; attrs: [string, string][] } = token.meta;
    const lowerTag = tagName.toLowerCase();

    if (lowerTag === "tabs") {
      return `<div class="mdx-tabs-container">`;
    }

    if (lowerTag === "tabitem") {
      const value = getAttr(attrs, "value");
      const label = getAttr(attrs, "label") || value;
      const isDefault = attrs.some(([k]) => k.toLowerCase() === "default");
      return `<div class="mdx-tab-content" data-value="${escapeHtml(value)}" data-label="${escapeHtml(label)}"${isDefault ? ' data-default="true"' : ""}>`;
    }

    if (lowerTag === "steps") {
      return `<div class="mdx-steps">`;
    }

    if (lowerTag === "card") {
      const title = getAttr(attrs, "title");
      const icon = getAttr(attrs, "icon");
      return `<div class="mdx-card">
        <div class="mdx-card-header">
          ${icon ? `<span class="mdx-card-icon mdx-codicon mdx-icon-${escapeHtml(icon)}"></span>` : ""}
          <span class="mdx-card-title">${escapeHtml(title)}</span>
        </div>
        <div class="mdx-card-body">`;
    }

    // Generic Custom Component Placeholder (Fallback)
    const attrList = attrs.map(([k, v]) => `<li><code>${escapeHtml(k)}</code>: <code>${escapeHtml(v)}</code></li>`).join("");
    return `<div class="mdx-fallback-card">
      <div class="mdx-fallback-header">
        <span class="mdx-fallback-badge">Custom Component: &lt;${escapeHtml(tagName)}&gt;</span>
      </div>
      <div class="mdx-fallback-body">
        ${attrs.length > 0 ? `<ul class="mdx-fallback-props">${attrList}</ul>` : ""}
        <div class="mdx-fallback-content">`;
  };

  md.renderer.rules.mdx_close = (tokens, idx) => {
    const token = tokens[idx];
    const { tagName }: { tagName: string } = token.meta;
    const lowerTag = tagName.toLowerCase();

    if (lowerTag === "tabs" || lowerTag === "tabitem" || lowerTag === "steps") {
      return `</div>`;
    }

    if (lowerTag === "card") {
      return `</div></div>`; // Close mdx-card-body and mdx-card
    }

    return `</div></div></div>`; // Close mdx-fallback-content, mdx-fallback-body, and mdx-fallback-card
  };

  md.renderer.rules.mdx_self_closing = (tokens, idx) => {
    const token = tokens[idx];
    const { tagName, attrs }: { tagName: string; attrs: [string, string][] } = token.meta;
    const lowerTag = tagName.toLowerCase();

    if (lowerTag === "badge") {
      const text = getAttr(attrs, "text");
      const variant = getAttr(attrs, "variant") || "default";
      return `<span class="mdx-badge mdx-badge-${escapeHtml(variant)}">${escapeHtml(text)}</span>`;
    }

    // Generic fallback for self-closing components
    const attrList = attrs.map(([k, v]) => `<li><code>${escapeHtml(k)}</code>: <code>${escapeHtml(v)}</code></li>`).join("");
    return `<div class="mdx-fallback-card mdx-self-closing">
      <div class="mdx-fallback-header">
        <span class="mdx-fallback-badge">Custom Component: &lt;${escapeHtml(tagName)} /&gt;</span>
      </div>
      <div class="mdx-fallback-body">
        ${attrs.length > 0 ? `<ul class="mdx-fallback-props">${attrList}</ul>` : `<p class="mdx-fallback-no-props">No properties specified</p>`}
      </div>
    </div>`;
  };

  md.renderer.rules.mdx_inline = (tokens, idx) => {
    const token = tokens[idx];
    const { tagName, attrs }: { tagName: string; attrs: [string, string][] } = token.meta;
    const lowerTag = tagName.toLowerCase();

    if (lowerTag === "badge") {
      const text = getAttr(attrs, "text");
      const variant = getAttr(attrs, "variant") || "default";
      return `<span class="mdx-badge mdx-badge-${escapeHtml(variant)}">${escapeHtml(text)}</span>`;
    }

    // Generic inline placeholder
    const attrSnippet = attrs.map(([k, v]) => `${escapeHtml(k)}="${escapeHtml(v)}"`).join(" ");
    if (token.meta.content !== undefined && !token.meta.isSelfClosing) {
      return `<span class="mdx-inline-fallback">&lt;${escapeHtml(tagName)}${attrSnippet ? " " + attrSnippet : ""}&gt;${escapeHtml(token.meta.content)}&lt;/${escapeHtml(tagName)}&gt;</span>`;
    }
    return `<span class="mdx-inline-fallback">&lt;${escapeHtml(tagName)}${attrSnippet ? " " + attrSnippet : ""} /&gt;</span>`;
  };

  // 5. Admonition Token Renderers
  md.renderer.rules.admonition_open = (tokens, idx) => {
    const token = tokens[idx];
    const { type, title }: { type: string; title: string } = token.meta;
    const displayTitle = title || type.charAt(0).toUpperCase() + type.slice(1);
    
    // Choose appropriate icon representation
    let iconClass = "mdx-icon-info";
    if (type === "warning" || type === "caution") {
      iconClass = "mdx-icon-warning";
    } else if (type === "danger") {
      iconClass = "mdx-icon-danger";
    } else if (type === "tip") {
      iconClass = "mdx-icon-tip";
    }

    return `<div class="mdx-admonition mdx-admonition-${escapeHtml(type)}">
      <div class="mdx-admonition-header">
        <span class="mdx-admonition-icon mdx-codicon ${iconClass}"></span>
        <span class="mdx-admonition-title">${escapeHtml(displayTitle)}</span>
      </div>
      <div class="mdx-admonition-body">`;
  };

  md.renderer.rules.admonition_close = () => {
    return `</div></div>`;
  };
}

/**
 * Escapes special HTML characters to prevent visual markup injections.
 */
function escapeHtml(str: string): string {
  if (!str) {
    return "";
  }
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
