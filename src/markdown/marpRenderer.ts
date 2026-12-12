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

import { findClosing, findOpeningTagEnd } from "./domUtils";

/**
 * Handles Marp-specific rendering, HTML cleaning, and CSS scoping.
 */

/**
 * Exact set of trusted internal scripts emitted by `@marp-team/marp-core`
 * (captured from rendering an empty document with zero user input).
 * Prevents user-supplied `<script>` tags from spoofing Marp internal scripts.
 */
const trustedMarpScripts = new Set<string>();

/**
 * Neutralizes any `</style` sequence inside CSS so it cannot break out of a
 * `<style>` element in either the VS Code Webview or standalone exported HTML.
 */
export function sanitizeCssForStyleTag(css: string): string {
  return css.replace(/<\s*\/\s*style/gi, "\\3c /style");
}

/**
 * Dynamically loads the Marp Core library and initializes an instance.
 */
export async function loadMarp() {
  const marpMod = await import("@marp-team/marp-core");
  const MarpClass = (marpMod as any).Marp || marpMod;
  const instance = new MarpClass({
    container: false,
    html: MarpClass.html || true,
    inlineSVG: false,
    math: "katex",
  });

  // Capture the exact internal browser script(s) emitted by Marp Core on empty input
  try {
    const baseline = instance.render("");
    const baselineHtml = typeof baseline?.html === "string" ? baseline.html : "";
    const scriptRegex = /<\s*script\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/\s*script\b[^>]*>/gi;
    let m: RegExpExecArray | null;
    while ((m = scriptRegex.exec(baselineHtml)) !== null) {
      const content = m[1].trim();
      if (content) {
        trustedMarpScripts.add(content);
      }
    }
  } catch {
    // Ignore baseline capture errors; no scripts will be trusted if capture fails
  }

  return instance;
}

/**
 * Cleans Marp-rendered HTML by removing noisy elements and extracting scripts.
 */
export function cleanMarpHtml(html: string): { cleaned: string; scripts: string[] } {
  const scripts: string[] = [];
  const scriptRegex = /<\s*script\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/\s*script\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = scriptRegex.exec(html)) !== null) {
    const content = m[1].trim();
    // Only allow scripts that exactly match Marp Core's baseline internal script(s).
    // Substring checks are bypassable by user-supplied <script> tags containing comments.
    if (content && trustedMarpScripts.has(content)) {
      scripts.push(content);
    }
  }

  let fullyCleaned = html;
  let prevCleaned: string;
  const tagRemoveRegex =
    /<\s*(script|style)\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/\s*\1\b[^>]*>/gi;
  do {
    prevCleaned = fullyCleaned;
    fullyCleaned = fullyCleaned.replace(tagRemoveRegex, "");
  } while (fullyCleaned !== prevCleaned);

  // Strip data-line from SVGs and Sections to fix Marp slide offsets and Quick Edit targeting
  // Uses a quote-aware pattern (?:[^>"']|"[^"]*"|'[^']*')* to safely skip over
  // attribute values that contain '>' characters (e.g. data-foo=">").
  fullyCleaned = fullyCleaned.replace(/<(svg|section)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi, (match) => {
    return match.replace(/\sdata-line(?:-end)?=(?:"[^"]*"|'[^']*')/gi, "");
  });

  return { cleaned: fullyCleaned, scripts };
}

/**
 * Splits a Marp HTML string into individual slide strings (each containing the <section> tag).
 * Uses a linear scanner that skips HTML comments and other tags' quoted attributes, paired with
 * depth-tracking `findClosing` so nested `<section>` elements inside slides are not truncated.
 */
export function splitMarpSlides(html: string): string[] {
  const slides: string[] = [];
  let i = 0;
  const len = html.length;

  while (i < len) {
    if (html[i] !== "<") {
      i++;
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

    if (i + 8 <= len && html.slice(i, i + 8).toLowerCase() === "<section") {
      const nextChar = html[i + 8];
      if (!nextChar || /[\s/>]/.test(nextChar)) {
        const end = findClosing(html, i, "section");
        if (end === -1) {
          break;
        }
        slides.push(html.slice(i, end));
        i = end;
        continue;
      }
    }

    if (i + 1 < len && /[a-zA-Z!/]/.test(html[i + 1])) {
      const tagEnd = findOpeningTagEnd(html, i + 1);
      if (tagEnd === -1) {
        break;
      }
      i = tagEnd + 1;
      continue;
    }

    i++;
  }

  return slides;
}

/**
 * Wraps slide contents in the required Marp container structure.
 */
export function wrapMarpContainer(content: string): string {
  return `<div class="marp"><div class="marpit">${content}</div></div>`;
}


/**
 * Resolves relative URLs in CSS using the provided imageResolver.
 */
export function resolveCssUrls(
  css: string,
  imageResolver?: (src: string) => string,
): string {
  if (!imageResolver) {
    return css;
  }

  return css.replace(
    /url\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|((?:\\.|[^\\)'"\s])+))\s*\)/gi,
    (match, dqSrc, sqSrc, unquotedSrc) => {
      const src = dqSrc ?? sqSrc ?? unquotedSrc ?? "";
      const trimmed = typeof src === "string" ? src.trim() : "";
      if (trimmed && !/^(?:data:|https?:|\/\/|#)/i.test(trimmed)) {
        const resolved = imageResolver(trimmed);
        const escaped = resolved
          .replace(/\\/g, "\\\\")
          .replace(/'/g, "\\'")
          .replace(/\r/g, "\\d ")
          .replace(/\n/g, "\\a ");
        return `url('${escaped}')`;
      }
      return match;
    },
  );
}

function scanQuotedCssString(css: string, start: number): number {
  const quote = css[start];
  let i = start + 1;
  while (i < css.length) {
    if (css[i] === "\\") {
      i += 2;
      continue;
    }
    if (css[i] === quote) {
      return i + 1;
    }
    i++;
  }
  return css.length;
}

function scanCssComment(css: string, start: number): number {
  const end = css.indexOf("*/", start + 2);
  return end === -1 ? css.length : end + 2;
}

/**
 * Splits a CSS selector list on top-level commas only, ignoring commas inside
 * functional pseudo-classes (`:is(...)`, `:where(...)`, `:not(...)`), attribute
 * selectors (`[attr="a,b"]`), quoted strings, escapes, and comments.
 */
function splitCssSelectorList(selector: string): string[] {
  const parts: string[] = [];
  let current = "";
  let parenDepth = 0;
  let bracketDepth = 0;
  let i = 0;

  while (i < selector.length) {
    const ch = selector[i];
    if (ch === "/" && selector[i + 1] === "*") {
      const end = scanCssComment(selector, i);
      current += selector.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = scanQuotedCssString(selector, i);
      current += selector.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "\\" && i + 1 < selector.length) {
      current += selector.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === "(") {
      parenDepth++;
    } else if (ch === ")") {
      if (parenDepth > 0) {
        parenDepth--;
      }
    } else if (ch === "[") {
      bracketDepth++;
    } else if (ch === "]") {
      if (bracketDepth > 0) {
        bracketDepth--;
      }
    } else if (ch === "," && parenDepth === 0 && bracketDepth === 0) {
      parts.push(current);
      current = "";
      i++;
      continue;
    }
    current += ch;
    i++;
  }

  parts.push(current);
  return parts;
}

function extractCssAtRules(css: string): {
  charsets: string[];
  imports: string[];
  cleanedCss: string;
} {
  const charsets: string[] = [];
  const imports: string[] = [];
  let cleanedCss = "";
  let i = 0;

  while (i < css.length) {
    if (css[i] === "/" && css[i + 1] === "*") {
      const end = scanCssComment(css, i);
      cleanedCss += css.slice(i, end);
      i = end;
      continue;
    }
    if (css[i] === '"' || css[i] === "'") {
      const end = scanQuotedCssString(css, i);
      cleanedCss += css.slice(i, end);
      i = end;
      continue;
    }
    if (css[i] === "@") {
      const rest = css.slice(i);
      const match = rest.match(/^@(charset|import)(?=\s|["'])/i);
      if (match) {
        const keyword = match[1].toLowerCase();
        let j = i + match[0].length;
        while (j < css.length && css[j] !== ";") {
          if (css[j] === "/" && css[j + 1] === "*") {
            j = scanCssComment(css, j);
          } else if (css[j] === '"' || css[j] === "'") {
            j = scanQuotedCssString(css, j);
          } else if (css[j] === "{" || css[j] === "}") {
            break;
          } else {
            j++;
          }
        }
        if (j < css.length && css[j] === ";") {
          const rule = css.slice(i, j + 1);
          if (keyword === "charset") {
            charsets.push(rule);
          } else {
            imports.push(rule);
          }
          i = j + 1;
          continue;
        }
      }
    }
    cleanedCss += css[i];
    i++;
  }

  return { charsets, imports, cleanedCss };
}

/**
 * Decodes CSS escapes and strips CSS comments so obfuscated property names/values
 * (e.g. `pos\69tion/*x*\/: f\69xed`) cannot bypass declaration checks.
 */
function decodeCssTextForInspection(raw: string): string {
  let out = "";
  let i = 0;
  while (i < raw.length) {
    if (raw[i] === "/" && raw[i + 1] === "*") {
      i = scanCssComment(raw, i);
      continue;
    }
    if (raw[i] === "\\") {
      const hexMatch = raw.slice(i + 1).match(/^([0-9a-fA-F]{1,6})[ \t\r\n\f]?/);
      if (hexMatch) {
        const codePoint = parseInt(hexMatch[1], 16);
        if (codePoint > 0 && codePoint <= 0x10ffff) {
          out += String.fromCodePoint(codePoint);
        }
        i += 1 + hexMatch[0].length;
        continue;
      }
      if (i + 1 < raw.length) {
        out += raw[i + 1];
        i += 2;
        continue;
      }
    }
    out += raw[i];
    i++;
  }
  return out;
}

/**
 * Neutralizes `position: fixed` and `position: sticky` declarations in Marp CSS
 * (including comment- or escape-obfuscated forms) to prevent slides from overlaying
 * the Webview toolbar or UI, while leaving quoted strings (e.g. `content`) intact.
 */
function neutralizeOverlayPositioning(css: string): string {
  let out = "";
  let segmentStart = 0;
  let i = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let blockDepth = 0;

  const rewriteDeclaration = (decl: string): string => {
    const colonIdx = (() => {
      let k = 0;
      while (k < decl.length) {
        const ch = decl[k];
        if (ch === "/" && decl[k + 1] === "*") {
          k = scanCssComment(decl, k);
          continue;
        }
        if (ch === '"' || ch === "'") {
          k = scanQuotedCssString(decl, k);
          continue;
        }
        if (ch === "\\" && k + 1 < decl.length) {
          k += 2;
          continue;
        }
        if (ch === ":") {
          return k;
        }
        k++;
      }
      return -1;
    })();

    if (colonIdx === -1) {
      return decl;
    }

    const rawProp = decl.slice(0, colonIdx);
    const decodedProp = decodeCssTextForInspection(rawProp).trim().toLowerCase();
    if (decodedProp !== "position") {
      return decl;
    }

    const rawVal = decl.slice(colonIdx + 1);
    const decodedVal = decodeCssTextForInspection(rawVal).trim().toLowerCase();
    const importantMatch = decodedVal.match(/!\s*important\s*$/i);
    const valCore = importantMatch
      ? decodedVal.slice(0, importantMatch.index).trim()
      : decodedVal;

    if (valCore === "fixed" || valCore === "sticky") {
      const leadingWs = rawProp.match(/^\s*/)?.[0] ?? "";
      return `${leadingWs}position: relative${importantMatch ? " !important" : ""}`;
    }

    return decl;
  };

  while (i < css.length) {
    const ch = css[i];
    if (ch === "/" && css[i + 1] === "*") {
      i = scanCssComment(css, i);
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = scanQuotedCssString(css, i);
      continue;
    }
    if (ch === "\\" && i + 1 < css.length) {
      i += 2;
      continue;
    }
    if (ch === "(") {
      parenDepth++;
      i++;
      continue;
    }
    if (ch === ")") {
      if (parenDepth > 0) {
        parenDepth--;
      }
      i++;
      continue;
    }
    if (ch === "[") {
      bracketDepth++;
      i++;
      continue;
    }
    if (ch === "]") {
      if (bracketDepth > 0) {
        bracketDepth--;
      }
      i++;
      continue;
    }
    if (parenDepth === 0 && bracketDepth === 0) {
      if (ch === "{") {
        out += css.slice(segmentStart, i + 1);
        blockDepth++;
        segmentStart = i + 1;
      } else if (ch === ";" && blockDepth > 0) {
        out += rewriteDeclaration(css.slice(segmentStart, i)) + ";";
        segmentStart = i + 1;
      } else if (ch === "}") {
        const tail = css.slice(segmentStart, i);
        out += (blockDepth > 0 ? rewriteDeclaration(tail) : tail) + "}";
        if (blockDepth > 0) {
          blockDepth--;
        }
        segmentStart = i + 1;
      }
    }
    i++;
  }

  const remaining = css.slice(segmentStart);
  out += blockDepth > 0 ? rewriteDeclaration(remaining) : remaining;
  return out;
}

function isKeyframeSelectorList(selector: string): boolean {
  const parts = splitCssSelectorList(selector);
  if (parts.length === 0) {
    return false;
  }
  return parts.every((part) => {
    const cleaned = decodeCssTextForInspection(part).trim();
    return /^(?:from|to|[+-]?(?:\d+(?:\.\d*)?|\.\d+)%)$/i.test(cleaned);
  });
}

const ALLOWED_IMPORT_HOSTS = new Set([
  "fonts.googleapis.com",
  "fonts.gstatic.com",
]);

/**
 * Validates that an extracted `@import` rule only loads stylesheets from trusted
 * font CDNs over HTTPS so malicious Marp documents cannot load arbitrary external CSS
 * in standalone exported HTML.
 */
function isSafeCssImportRule(rule: string): boolean {
  const decoded = decodeCssTextForInspection(rule).trim();
  if (
    !decoded.toLowerCase().startsWith("@import") ||
    decoded.length <= 7 ||
    !/[\s"']/.test(decoded[7])
  ) {
    return false;
  }

  let body = decoded.slice(7).trim();
  if (body.endsWith(";")) {
    body = body.slice(0, -1).trim();
  }

  let rawUrl: string | undefined;
  if (body.slice(0, 4).toLowerCase() === "url(") {
    const closeIdx = body.indexOf(")");
    if (closeIdx === -1) {
      return false;
    }
    const inner = body.slice(4, closeIdx).trim();
    if (
      (inner.startsWith('"') && inner.endsWith('"') && inner.length >= 2) ||
      (inner.startsWith("'") && inner.endsWith("'") && inner.length >= 2)
    ) {
      rawUrl = inner.slice(1, -1).trim();
    } else if (inner.length > 0 && !/[\s"']/.test(inner)) {
      rawUrl = inner;
    }
  } else if (body.startsWith('"') || body.startsWith("'")) {
    const quote = body[0];
    const closeIdx = body.indexOf(quote, 1);
    if (closeIdx > 1) {
      rawUrl = body.slice(1, closeIdx).trim();
    }
  }

  if (!rawUrl) {
    return false;
  }

  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" && ALLOWED_IMPORT_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Scopes Marp-generated CSS to a specific selector to prevent cross-pane conflicts.
 */
export function scopeMarpCss(
  css: string,
  scopeSelector: string,
): { charsets: string[]; imports: string[]; scoped: string } {
  const { charsets, imports, cleanedCss } = extractCssAtRules(css);

  // Scopes selectors robustly, skipping comments, quoted strings, and backslash escapes
  // so '{'/'}' inside them cannot corrupt brace depth or selector scoping.
  let scoped = "";
  let i = 0;
  const stack: string[] = [];
  let buffer = "";

  while (i < cleanedCss.length) {
    const char = cleanedCss[i];
    if (char === "/" && cleanedCss[i + 1] === "*") {
      const end = scanCssComment(cleanedCss, i);
      buffer += cleanedCss.slice(i, end);
      i = end;
      continue;
    }
    if (char === '"' || char === "'") {
      const end = scanQuotedCssString(cleanedCss, i);
      buffer += cleanedCss.slice(i, end);
      i = end;
      continue;
    }
    if (char === "\\" && i + 1 < cleanedCss.length) {
      buffer += cleanedCss.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (char === "{") {
      const leadingCommentsMatch = buffer.match(/^(?:\s|\/\*[\s\S]*?\*\/)*/);
      const leadingPrefix = leadingCommentsMatch ? leadingCommentsMatch[0] : "";
      const selector = buffer.slice(leadingPrefix.length).trim();
      let isKeyframes = false;
      let isOtherAtRule = false;

      if (selector.startsWith("@")) {
        isOtherAtRule = true;
        if (/^@(?:-[a-z0-9-]+-)?keyframes\b/i.test(selector)) {
          isKeyframes = true;
        }
      }

      const inDirectKeyframes =
        stack.length > 0 &&
        stack[stack.length - 1] === "keyframes" &&
        isKeyframeSelectorList(selector);

      if (selector && !isOtherAtRule && !inDirectKeyframes) {
        const scopedSelector = splitCssSelectorList(selector)
          .map((s: string) => {
            const trimmed = s.trim();
            if (!trimmed) {
              return "";
            }
            if (/^div\.marpit(?![a-zA-Z0-9_-])/.test(trimmed)) {
              return trimmed.replace(/^div\.marpit(?![a-zA-Z0-9_-])/, scopeSelector);
            }
            if (/^\.marpit(?![a-zA-Z0-9_-])/.test(trimmed)) {
              return trimmed.replace(/^\.marpit(?![a-zA-Z0-9_-])/, scopeSelector);
            }
            return `${scopeSelector} ${trimmed}`;
          })
          .filter((s: string) => s.length > 0)
          .join(", ");
        scoped += leadingPrefix + scopedSelector + " {";
      } else {
        scoped += leadingPrefix + selector + " {";
      }

      if (isKeyframes) {
        stack.push("keyframes");
      } else if (isOtherAtRule) {
        stack.push("at-rule");
      } else {
        stack.push("normal");
      }
      buffer = "";
    } else if (char === "}") {
      if (stack.length > 0) {
        scoped += buffer + "}";
        stack.pop();
      } else {
        // Ignore unmatched '}' so stray closing braces cannot corrupt enclosing styles
        scoped += buffer;
      }
      buffer = "";
    } else {
      buffer += char;
    }
    i++;
  }
  scoped += buffer;
  while (stack.length > 0) {
    scoped += "}";
    stack.pop();
  }

  return {
    charsets: charsets.map(sanitizeCssForStyleTag),
    imports: imports.filter(isSafeCssImportRule).map(sanitizeCssForStyleTag),
    scoped: sanitizeCssForStyleTag(neutralizeOverlayPositioning(scoped)),
  };
}
