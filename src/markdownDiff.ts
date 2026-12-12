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
// @ts-ignore
import * as htmldiff from "htmldiff-js";
import matter from "gray-matter";
import { sanitizeHtml, escapeHtml } from "./markdown/sanitizer";
import {
  extractBalancedInner,
  findClosing,
  findOpeningTagEnd,
  stripHtmlTags,
} from "./markdown/domUtils";
import { getWebviewContent } from "./markdown/webviewTemplate";
import {
  cleanMarpHtml,
  resolveCssUrls,
  scopeMarpCss,
  splitMarpSlides,
  wrapMarpContainer,
} from "./markdown/marpRenderer";
import {
  createMarkdownRenderer,
  loadMarkdownPlugins,
} from "./markdown/renderer";
import {
  executeWithFullPipeline,
  lcsAlignment,
} from "./markdown/structuralDiff";

export function wrapTablesForScrolling(html: string): string {
  if (!/<table\b/i.test(html)) {
    return html;
  }

  // Use findClosing() for correct nested-table boundary detection (O(N) linear).
  // The old regex [\s\S]*?<\/table> broke on nested <table> tags.
  const result: string[] = [];
  let pos = 0;
  const tableRegex = /<table\b/gi;

  while (pos < html.length) {
    // Look for optional wrapping <ins>/<del> followed by <table
    tableRegex.lastIndex = pos;
    const tableMatch = tableRegex.exec(html);
    if (!tableMatch) {
      result.push(html.slice(pos));
      break;
    }
    const nextTable = tableMatch.index;

    // Check if an <ins> or <del> immediately precedes the <table>
    let wrapperStart = nextTable;
    const precedingSlice = html.slice(pos, nextTable);
    const wrapperMatch = precedingSlice.match(
      /<(ins|del)\b((?:[^>"']|"[^"]*"|'[^']*')*)>\s*$/i,
    );
    if (wrapperMatch) {
      wrapperStart = nextTable - wrapperMatch[0].length;
    }

    // Find the matching </table> using depth tracking
    const tableEnd = findClosing(html, nextTable, "table");
    if (tableEnd === -1) {
      // Malformed HTML: no closing tag found; emit remainder as-is
      result.push(html.slice(pos));
      break;
    }

    const wrapperTag = wrapperMatch ? wrapperMatch[1].toLowerCase() : null;
    let wrapDiffTag = false;
    let matchEnd = tableEnd;

    // Only include the surrounding <ins>/<del> inside .table-scroll if its matching
    // closing tag immediately follows </table>; otherwise <ins>/<del> spans additional
    // elements and splitting across it would create crossed tags.
    if (wrapperMatch && wrapperTag) {
      const afterTable = html.slice(tableEnd);
      const closeWrapperRegex = new RegExp(`^\\s*</${wrapperTag}\\s*>`, "i");
      const closeWrapperMatch = afterTable.match(closeWrapperRegex);
      if (closeWrapperMatch) {
        wrapDiffTag = true;
        matchEnd = tableEnd + closeWrapperMatch[0].length;
      }
    }

    const effectiveStart = wrapDiffTag ? wrapperStart : nextTable;

    // Emit everything before this table (or its closed diff wrapper)
    result.push(html.slice(pos, effectiveStart));

    const tableFragment = html.slice(effectiveStart, matchEnd);

    // Check if already wrapped in .table-scroll / .table-block-wrapper
    const preceding = html.slice(0, effectiveStart).trim();
    const following = html.slice(matchEnd).trim();

    const isPrecededByScrollDiv =
      /<div\b(?:[^>"']|"[^"]*"|'[^']*')*\bclass=["'][^"']*\b(table-scroll|table-block-wrapper)\b[^"']*["'](?:[^>"']|"[^"]*"|'[^']*')*>\s*(?:<div\b(?:[^>"']|"[^"]*"|'[^']*')*\bclass=["'][^"']*\btable-scroll\b[^"']*["'](?:[^>"']|"[^"]*"|'[^']*')*>\s*)?$/i.test(
        preceding,
      );
    const isFollowedByCloseDiv = /^\s*<\/div>\s*(?:<\/div>)?/i.test(following);

    if (isPrecededByScrollDiv && isFollowedByCloseDiv) {
      result.push(tableFragment);
    } else {
      result.push(`<div class="table-block-wrapper"><div class="table-scroll">${tableFragment}</div></div>`);
    }

    pos = matchEnd;
  }

  return result.join("");
}

function safeJsonStringify(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  try {
    return JSON.stringify(value);
  } catch {
    const ancestors = new WeakSet<object>();
    const serialize = (val: unknown): unknown => {
      if (val === null || typeof val !== "object") {
        return typeof val === "bigint" ? val.toString() : val;
      }
      if (val instanceof Date) {
        return val.toISOString();
      }
      if (ancestors.has(val)) {
        return "[Circular]";
      }
      ancestors.add(val);
      try {
        if (Array.isArray(val)) {
          return val.map((item) => serialize(item));
        }
        const out: Record<string, unknown> = {};
        for (const k of Object.keys(val)) {
          out[k] = serialize((val as Record<string, unknown>)[k]);
        }
        return out;
      } finally {
        ancestors.delete(val);
      }
    };
    try {
      return JSON.stringify(serialize(value));
    } catch {
      return String(value);
    }
  }
}

function safeParseMatter(markdown: string): {
  content: string;
  data: Record<string, any>;
} {
  try {
    // Disable gray-matter's default JavaScript engine (which uses eval()) to prevent RCE
    // from untrusted ---js / ---javascript frontmatter blocks.
    const disabledJsEngine = {
      parse: () => {
        throw new Error("JavaScript frontmatter engine is disabled");
      },
    };
    const parsed = matter(markdown, {
      engines: {
        javascript: disabledJsEngine,
        js: disabledJsEngine,
      },
    });
    const data =
      parsed.data &&
      typeof parsed.data === "object" &&
      !Array.isArray(parsed.data)
        ? (parsed.data as Record<string, any>)
        : {};
    return { content: parsed.content, data };
  } catch {
    return { content: markdown, data: {} };
  }
}

function getLineOffset(original: string, content: string): number {
  if (!original || !content || original === content) {
    return 0;
  }
  // gray-matter returns the exact trailing slice after the frontmatter block,
  // so checking endsWith avoids frontmatter substring collisions and handles all
  // language specifiers (---json, ---yaml) and closing delimiter whitespace accurately.
  if (original.endsWith(content)) {
    const prefix = original.slice(0, original.length - content.length);
    return prefix.split(/\r?\n/).length - 1;
  }
  let searchStartIndex = 0;
  // Fallback: if frontmatter is present at the beginning of the file, skip past the
  // frontmatter block to prevent matching substrings inside frontmatter values.
  // Supports optional UTF-8 BOM, language tags (e.g. ---json, ---yaml), empty frontmatter,
  // and closing delimiters with or without trailing horizontal whitespace.
  const fmMatch = original.match(
    /^\uFEFF?(---|\+\+\+|;---;)[a-zA-Z0-9_-]*[ \t]*(?:\r?\n[\s\S]*?)?\r?\n\1(?:\r?\n|(?=[ \t]*(?:\r?\n|$)))/,
  );
  if (fmMatch) {
    searchStartIndex = fmMatch[0].length;
  }
  const index = original.indexOf(content, searchStartIndex);
  if (index === -1) {
    const fallbackIndex = original.indexOf(content);
    if (fallbackIndex === -1) {
      return 0;
    }
    const prefix = original.slice(0, fallbackIndex);
    return prefix.split(/\r?\n/).length - 1;
  }
  const prefix = original.slice(0, index);
  return prefix.split(/\r?\n/).length - 1;
}

/**
 * Provides functionality to compute and render differences between Markdown documents.
 * It uses `markdown-it` for rendering and `htmldiff-js` for computing HTML-level differences.
 * Supports various Markdown extensions including Mermaid diagrams, KaTeX math, and GitHub alerts.
 */
export class MarkdownDiffProvider {
  private md: MarkdownIt;
  private marp: any; // Lazy-loaded Marp instance

  private readyPromise: Promise<void>;

  /**
   * Initializes the Markdown renderer and its plugins.
   */
  constructor() {
    this.md = createMarkdownRenderer();
    this.readyPromise = this.loadPlugins();
  }

  /**
   * Waits for all asynchronously loaded plugins to be ready.
   */
  public async waitForReady() {
    await this.readyPromise;
  }

  /**
   * Asynchronously loads Markdown-it plugins that are ESM-only or heavy.
   */
  private async loadPlugins() {
    this.marp = await loadMarkdownPlugins(this.md);
  }

  /**
   * Computes the visual difference between two Markdown strings.
   * @param oldMarkdown - The original Markdown content.
   * @param newMarkdown - The modified Markdown content.
   * @param imageResolver - An optional function to resolve relative image paths.
   * @returns An object containing the HTML representation of the differences and Marp CSS if applicable.
   */
  public computeDiff(
    oldMarkdown: string,
    newMarkdown: string,
    imageResolver?: (src: string) => string,
    oldImageResolver?: (src: string) => string,
    options: { tokenizeListContainers?: boolean; newLineOffset?: number } = {},
  ): { html: string; marpCss?: string; marpJs?: string; hasDiff: boolean } {
    const oldMatter = safeParseMatter(oldMarkdown);
    const newMatter = safeParseMatter(newMarkdown);

    const isMarp = !!(oldMatter.data.marp || newMatter.data.marp);
    const useMarp = isMarp && Boolean(this.marp);

    const oldLineOffset = useMarp ? 0 : getLineOffset(oldMarkdown, oldMatter.content);
    const newLineOffset = useMarp
      ? (options.newLineOffset ?? 0)
      : (options.newLineOffset ?? 0) + getLineOffset(newMarkdown, newMatter.content);

    // 1. Render Body Diff
    const envOld = {
      imageResolver: oldImageResolver ?? imageResolver,
      docId: "old",
      lineOffset: oldLineOffset,
    };
    let marpCss: string | undefined;
    let marpJs: string | undefined;

    let bodyDiffHtml: string;
    const envNew = {
      imageResolver,
      docId: "new",
      lineOffset: newLineOffset,
    };
    if (useMarp) {
      const { html: oHtml, css: cssOld } = this.marp.render(
        oldMarkdown,
        envOld,
      );
      const { cleaned: cleanedOldRaw, scripts: scriptsOld } = cleanMarpHtml(oHtml);
      const cleanedOld = sanitizeHtml(cleanedOldRaw);
      const { html: nHtml, css: cssNew } = this.marp.render(
        newMarkdown,
        envNew,
      );
      const { cleaned: cleanedNewRaw, scripts: scriptsNew } = cleanMarpHtml(nHtml);
      const cleanedNew = sanitizeHtml(cleanedNewRaw);

      // Resolve URLs in CSS
      const resolvedCssOld = resolveCssUrls(
        cssOld,
        oldImageResolver ?? imageResolver,
      );
      const resolvedCssNew = resolveCssUrls(cssNew, imageResolver);

      // Scope CSS to respective panes to allow different themes without conflict
      const resOld = scopeMarpCss(resolvedCssOld, "#left-pane .marpit");
      const resNew = scopeMarpCss(resolvedCssNew, "#right-pane .marpit");

      marpCss = [
        ...new Set([...resOld.charsets, ...resNew.charsets]),
        ...new Set([...resOld.imports, ...resNew.imports]),
        resOld.scoped,
        resNew.scoped,
      ].join("\n");

      marpJs = [...new Set([...scriptsOld, ...scriptsNew])].join("\n");

      // @ts-ignore
      const execute =
        htmldiff.execute || (htmldiff as any).default?.execute || htmldiff;

      // Tokenize and Diff Marp Slides
      const oldSlides = splitMarpSlides(cleanedOld);
      const newSlides = splitMarpSlides(cleanedNew);

      // LCS Alignment for slides to handle insertions/deletions robustly
      const matches = lcsAlignment(oldSlides, newSlides, (a, b) => {
        // Heuristic: match by header if present
        const getHeader = (s: string) => {
          const m = s.match(
            /<(h[1-3])\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/\1>/i,
          );
          if (!m) {
            return null;
          }
          // Strip data-line and id attributes as they might shift or be unique
          return m[0].replace(/\s(data-line(?:-end)?|id)="[^"]*"/g, "");
        };
        const hA = getHeader(a);
        const hB = getHeader(b);
        if (hA && hB) {
          // Exact match
          if (hA === hB) {
            return true;
          }

          // Fuzzy match: compare stripped text content using code-point safe slicing
          const textA = stripHtmlTags(hA).trim();
          const textB = stripHtmlTags(hB).trim();
          const charsA = Array.from(textA);
          const charsB = Array.from(textB);
          const hasCjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(
            textA + textB,
          );
          const minLen = hasCjk ? 2 : 5;

          if (charsA.length >= minLen && charsB.length >= minLen) {
            // Match if one contains the other or they share a 10-code-point prefix
            if (
              textA.includes(textB) ||
              textB.includes(textA) ||
              charsA.slice(0, 10).join("") === charsB.slice(0, 10).join("")
            ) {
              return true;
            }
          }
        }
        // Fallback: match by identical content (excluding section attributes)
        const stripAttrs = (s: string) =>
          s
            .replace(/^<section\b(?:[^>"']|"[^"]*"|'[^']*')*>/i, "<section>")
            .trim();
        return stripAttrs(a) === stripAttrs(b);
      });

      let diffSlides = "";
      let lastOld = 0;
      let lastNew = 0;

      for (const match of matches) {
        // 1. Handle deleted slides
        for (let i = lastOld; i < match.oldIdx; i++) {
          diffSlides += `<del class="diffdel diff-block marp-slide-wrapper">${oldSlides[i]}</del>`;
        }

        // 2. Handle inserted slides
        for (let j = lastNew; j < match.newIdx; j++) {
          diffSlides += `<ins class="diffins diff-block marp-slide-wrapper">${newSlides[j]}</ins>`;
        }

        // 3. Diff the matched slides
        const oSlide = oldSlides[match.oldIdx];
        const nSlide = newSlides[match.newIdx];

        if (oSlide === nSlide) {
          diffSlides += `<div class="marp-slide-wrapper">${oSlide}</div>`;
        } else {
          // Extract content and attributes using quote-aware, depth-tracked boundaries
          const parseSectionSlide = (
            slide: string,
          ): { attrs: string; inner: string } | null => {
            if (!/^<section(?=[\s/>])/i.test(slide)) {
              return null;
            }
            const tagEnd = findOpeningTagEnd(slide, 0);
            if (tagEnd === -1) {
              return null;
            }
            const closeEnd = findClosing(slide, 0, "section");
            if (closeEnd !== slide.length) {
              return null;
            }
            const extracted = extractBalancedInner(
              slide,
              0,
              tagEnd,
              closeEnd,
              "section".length,
            );
            return extracted
              ? { attrs: extracted.attrs, inner: extracted.inner }
              : null;
          };

          const oMatch = parseSectionSlide(oSlide);
          const nMatch = parseSectionSlide(nSlide);

          if (oMatch && nMatch) {
            const oInner = oMatch.inner;
            const nAttrs = nMatch.attrs;
            const nInner = nMatch.inner;

            // Diff the inner content
            const { diff: diffInner } = executeWithFullPipeline(
              oInner,
              nInner,
              execute,
              {},
            );

            // Re-wrap in section using NEW attributes, and add a wrapper for diff markers
            diffSlides += `<div class="marp-slide-wrapper"><section${nAttrs}>${diffInner}</section></div>`;
          } else {
            // Fallback if regex fails
            const { diff } = executeWithFullPipeline(
              oSlide,
              nSlide,
              execute,
              {},
            );
            diffSlides += `<div class="marp-slide-wrapper">${diff}</div>`;
          }
        }

        lastOld = match.oldIdx + 1;
        lastNew = match.newIdx + 1;
      }

      // Handle remaining slides
      for (let i = lastOld; i < oldSlides.length; i++) {
        diffSlides += `<del class="diffdel diff-block marp-slide-wrapper">${oldSlides[i]}</del>`;
      }
      for (let j = lastNew; j < newSlides.length; j++) {
        diffSlides += `<ins class="diffins diff-block marp-slide-wrapper">${newSlides[j]}</ins>`;
      }

      bodyDiffHtml = wrapMarpContainer(diffSlides);
    } else {
      // @ts-ignore
      const execute =
        htmldiff.execute || (htmldiff as any).default?.execute || htmldiff;

      const renderedOld = sanitizeHtml(this.md.render(oldMatter.content, envOld));
      const renderedNew = sanitizeHtml(this.md.render(newMatter.content, envNew));
      if (renderedOld === renderedNew) {
        bodyDiffHtml = renderedNew;
      } else {
        const { diff: diffHtml } = executeWithFullPipeline(
          renderedOld,
          renderedNew,
          execute,
          {},
          {
            tokenizeListContainers: options.tokenizeListContainers,
          },
        );
        bodyDiffHtml = diffHtml;
      }
    }

    // 2. Render Frontmatter Diff
    const oldKeys = Object.keys(oldMatter.data);
    const newKeys = Object.keys(newMatter.data);
    const allKeys = [...new Set([...oldKeys, ...newKeys])];

    let fmDiffRows = "";
    let hasFmChanges = false;

    allKeys.forEach((key) => {
      const oldVal = safeJsonStringify(oldMatter.data[key]);
      const newVal = safeJsonStringify(newMatter.data[key]);

      const isChanged = oldVal !== newVal;
      if (isChanged) {
        hasFmChanges = true;
      }

      const safeOldKey = Object.prototype.hasOwnProperty.call(oldMatter.data, key)
        ? oldVal || '""'
        : "(missing)";
      const safeNewKey = Object.prototype.hasOwnProperty.call(newMatter.data, key)
        ? newVal || '""'
        : "(missing)";

      if (isChanged) {
        fmDiffRows += `<tr>
                <td>${escapeHtml(key)}</td>
                <td class="fm-old fm-changed">${escapeHtml(safeOldKey)}</td>
                <td class="fm-new fm-changed">${escapeHtml(safeNewKey)}</td>
            </tr>`;
      } else {
        fmDiffRows += `<tr>
                <td>${escapeHtml(key)}</td>
                <td class="fm-old">${escapeHtml(safeOldKey)}</td>
                <td class="fm-new">${escapeHtml(safeNewKey)}</td>
            </tr>`;
      }
    });

    let fmHtml = "";
    if (hasFmChanges) {
      fmHtml = `<div class="frontmatter-diff">
            <h3>Frontmatter Changes</h3>
            <table>
                <tbody>
                    ${fmDiffRows}
                </tbody>
            </table>
        </div>`;
    }

    const hasDiffTag = (html: string): boolean => {
      const lower = html.toLowerCase();
      let pos = 0;
      while (pos < lower.length) {
        const lt = lower.indexOf("<", pos);
        if (lt === -1) {
          break;
        }
        if (
          (lower.startsWith("<ins", lt) || lower.startsWith("<del", lt)) &&
          lt + 4 < lower.length &&
          /[\s>]/.test(lower[lt + 4])
        ) {
          const tagEnd = findOpeningTagEnd(html, lt);
          if (tagEnd === -1) {
            break;
          }
          const tagSlice = lower.slice(lt, tagEnd + 1);
          if (
            tagSlice.includes("diffins") ||
            tagSlice.includes("diffdel") ||
            tagSlice.includes("diffmod")
          ) {
            return true;
          }
          pos = tagEnd + 1;
          continue;
        }
        if (lower.startsWith("<div", lt) && lt + 4 < lower.length && /[\s>]/.test(lower[lt + 4])) {
          const tagEnd = findOpeningTagEnd(html, lt);
          if (tagEnd === -1) {
            break;
          }
          if (lower.slice(lt, tagEnd + 1).includes("image-diff-block")) {
            return true;
          }
          pos = tagEnd + 1;
          continue;
        }
        pos = lt + 1;
      }
      return false;
    };

    const hasBodyChanges = hasDiffTag(bodyDiffHtml);
    const hasDiff = hasFmChanges || hasBodyChanges;

    return { html: fmHtml + bodyDiffHtml, marpCss, marpJs, hasDiff };
  }
  /**
   * Generates the full HTML content for the webview.
   *
   * @param diffHtml - The computed HTML difference.
   * @param katexCssInline - The URI for KaTeX CSS.
   * @param mermaidJsUri - The URI for Mermaid JS.
   * @param hljsLightCssUri - The URI for Highlight.js light theme CSS.
   * @param hljsDarkCssUri - The URI for Highlight.js dark theme CSS.
   * @param leftLabel - Label for the original version (default: "Original").
   * @param rightLabel - Label for the modified version (default: "Modified").
   * @param cspSource - The CSP source for the webview.
   * @param translations - Translation map.
   * @param marpCss - Optional Marp-specific CSS to inject.
   * @param marpJs - Optional Marp-specific JavaScript to inject.
   * @returns The complete HTML document string.
   */
  public getWebviewContent(
    diffHtml: string,
    katexCssInline: string,
    mermaidJsUri: string,
    hljsLightCssUri: string,
    hljsDarkCssUri: string,
    leftLabel: string = "Original",
    rightLabel: string = "Modified",
    cspSource: string = "",
    translations: Record<string, string> = {},
    marpCss?: string,
    marpJs?: string,
    blameInfo?: {
      original?: any;
      modified?: any;
    },
    showGutterMarkers: boolean = false,
    showGitBlame: boolean = true,
    lineHoverDelay: number = 500,
    insertedColor: string = "",
    deletedColor: string = "",
    defaultViewMode: string = "side-by-side",
    defaultFoldUnchanged: boolean = false,
  ): string {
    return getWebviewContent(
      wrapTablesForScrolling(diffHtml),
      katexCssInline,
      mermaidJsUri,
      hljsLightCssUri,
      hljsDarkCssUri,
      leftLabel,
      rightLabel,
      cspSource,
      translations,
      marpCss,
      marpJs,
      blameInfo,
      showGutterMarkers,
      showGitBlame,
      lineHoverDelay,
      insertedColor,
      deletedColor,
      defaultViewMode,
      defaultFoldUnchanged,
    );
  }
}
