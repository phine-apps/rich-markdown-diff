/*
 * MIT License
 *
 * Copyright (c) 2026 Rich Markdown Diff Authors
 */

/**
 * Finds the matching closing tag for a given opening tag in an HTML string.
 * Supports nested tags of the same name, self-closing tags, quoted attribute values,
 * and HTML comments, all within strict O(N) linear time and O(1) memory.
 */
export function findClosing(
  html: string,
  start: number,
  tagName: string,
): number {
  let depth = 0;
  const tagNameLower = tagName.toLowerCase();
  const tagLen = tagNameLower.length;

  let i = start;
  const len = html.length;

  while (i < len) {
    // 1. Skip HTML comments: <!-- ... -->
    if (html[i] === "<" && html.startsWith("<!--", i)) {
      const endComment = html.indexOf("-->", i + 4);
      if (endComment === -1) {
        return -1;
      }
      i = endComment + 3;
      continue;
    }

    // 2. Check for closing tag: </tag ... >
    // Matches case-insensitively and skips quotes in attributes to avoid premature termination on '>'
    if (
      html[i] === "<" &&
      i + 2 + tagLen <= len &&
      html[i + 1] === "/" &&
      html.slice(i + 2, i + 2 + tagLen).toLowerCase() === tagNameLower
    ) {
      const nextChar = html[i + 2 + tagLen];
      if (nextChar === ">" || /[\s/]/.test(nextChar || "")) {
        let j = i + 2 + tagLen;
        while (j < len && html[j] !== ">") {
          if (html[j] === '"' || html[j] === "'") {
            const quote = html[j];
            j++;
            while (j < len && html[j] !== quote) {
              j++;
            }
            if (j >= len) {
              return -1;
            }
          }
          j++;
        }
        if (j >= len) {
          return -1;
        }
        const endTag = j;
        depth--;
        if (depth === 0) {
          return endTag + 1;
        }
        i = endTag + 1;
        continue;
      }
    }

    // 3. Check for opening tag: <tag ... > or <tag ... />
    // Matches case-insensitively
    if (
      html[i] === "<" &&
      i + 1 + tagLen <= len &&
      html.slice(i + 1, i + 1 + tagLen).toLowerCase() === tagNameLower
    ) {
      const nextChar = html[i + 1 + tagLen];
      if (!nextChar || /[\s/>]/.test(nextChar)) {
        // Scan the attributes of this tag, skipping quoted strings safely in O(tag length)
        let j = i + 1 + tagLen;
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
              return -1;
            }
          }
          j++;
        }

        if (j >= len) {
          return -1;
        }

        const tagEnd = j + 1;

        if (isSelfClosing) {
          // If the targeted root tag itself is self-closing
          if (depth === 0) {
            return tagEnd;
          }
          // If a nested child tag is self-closing, do not increment depth
        } else {
          depth++;
        }

        i = tagEnd;
        continue;
      }
    }

    // 4. Any other HTML tag: <otherTag ... >
    // Safely skip quoted attributes to prevent <other data-tag="</target>"> from false-matching
    if (html[i] === "<" && i + 1 < len && /[a-zA-Z!/]/.test(html[i + 1])) {
      let j = i + 1;
      while (j < len && html[j] !== ">") {
        if (html[j] === '"' || html[j] === "'") {
          const quote = html[j];
          j++;
          while (j < len && html[j] !== quote) {
            j++;
          }
          if (j >= len) {
            return -1;
          }
        }
        j++;
      }
      if (j >= len) {
        return -1;
      }
      i = j + 1;
      continue;
    }

    i++;
  }

  return -1;
}

/**
 * Strips all HTML tags from a string iteratively to prevent incomplete multi-character sanitization vulnerabilities (CWE-116).
 * Uses a quote-aware regex that safely skips over attribute values containing '>'.
 */
export function stripHtmlTags(input: string, replacement = ""): string {
  let current = input;
  let previous: string;
  do {
    previous = current;
    current = current.replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, replacement);
  } while (current !== previous);
  return current;
}

/**
 * Set of HTML void tags that cannot have child nodes and must not have closing tags.
 */
export const HTML_VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

/**
 * Checks whether all HTML tags in an HTML fragment are properly balanced (all non-void
 * opening tags have matching closing tags in correct LIFO order, and no unexpected closing tags).
 */
export function areHtmlTagsBalanced(html: string): boolean {
  const stack: string[] = [];
  const voidTags = HTML_VOID_TAGS;

  let i = 0;
  const len = html.length;

  while (i < len) {
    if (html[i] === "<") {
      // 1. Skip comments: <!-- ... -->
      if (html.startsWith("<!--", i)) {
        const endComment = html.indexOf("-->", i + 4);
        if (endComment === -1) {
          return false;
        }
        i = endComment + 3;
        continue;
      }

      // 2. Closing tag: </tag ... >
      if (html[i + 1] === "/") {
        // End tag must start with an ASCII letter immediately after </ (no whitespace or numbers)
        if (!/[a-zA-Z]/.test(html[i + 2] || "")) {
          return false;
        }

        let j = i + 2;
        while (j < len && html[j] !== ">") {
          if (html[j] === '"' || html[j] === "'") {
            const quote = html[j];
            j++;
            while (j < len && html[j] !== quote) {
              j++;
            }
            if (j >= len) {
              return false; // Unclosed quote inside closing tag
            }
          }
          j++;
        }
        if (j >= len) {
          return false;
        }
        const tagText = html.substring(i + 2, j);
        const closeTagNameMatch = /^([a-z][a-z0-9-]*)(?=[\s]|$)/i.exec(tagText);
        if (!closeTagNameMatch) {
          return false;
        }
        const tagName = closeTagNameMatch[1].toLowerCase();
        if (stack.length === 0 || stack[stack.length - 1] !== tagName) {
          return false;
        }
        stack.pop();
        i = j + 1;
        continue;
      }

      // 3. Opening or self-closing tag: <tag ... > or <tag ... />
      if (/[a-zA-Z]/.test(html[i + 1] || "")) {
        const tagMatch = /^<([a-z][a-z0-9-]*)(?=[\s/>]|$)/i.exec(
          html.slice(i, i + 100),
        );
        if (tagMatch) {
          const tagName = tagMatch[1].toLowerCase();
          let j = i + 1 + tagMatch[1].length;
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
                return false; // Unclosed quote inside opening tag
              }
            }
            j++;
          }
          if (j >= len) {
            return false;
          }
          if (!isSelfClosing && !voidTags.has(tagName)) {
            stack.push(tagName);
          }
          i = j + 1;
          continue;
        }
      }
    }
    i++;
  }

  return stack.length === 0;
}

/**
 * Quote-aware scan for the closing `>` of an HTML opening tag starting at `start`.
 */
export function findOpeningTagEnd(html: string, start: number): number {
  let j = start;
  const len = html.length;
  while (j < len) {
    const ch = html[j];
    if (ch === ">") {
      return j;
    }
    if (ch === '"' || ch === "'") {
      j++;
      while (j < len && html[j] !== ch) {
        j++;
      }
      if (j >= len) {
        return -1;
      }
    }
    j++;
  }
  return -1;
}

/**
 * Extracts `attrs`, `inner`, and `closeStart` for a balanced element spanning `[idx, closeEnd)`
 * whose opening tag ends at `tagEnd`. Returns `null` for self-closing or malformed elements
 * that have no closing tag after `tagEnd`.
 */
export function extractBalancedInner(
  html: string,
  idx: number,
  tagEnd: number,
  closeEnd: number,
  tagNameLength: number,
): { attrs: string; inner: string; closeStart: number } | null {
  if (closeEnd <= tagEnd + 1) {
    return null;
  }
  const closeStart = html.lastIndexOf("</", closeEnd - 1);
  if (closeStart <= tagEnd) {
    return null;
  }
  return {
    attrs: html.slice(idx + 1 + tagNameLength, tagEnd),
    inner: html.slice(tagEnd + 1, closeStart),
    closeStart,
  };
}

/**
 * Returns true if `html` contains any opening tag whose lower-case name is in `tagNames`,
 * safely skipping HTML comments and quoted attribute values in O(N) time.
 */
export function hasOpeningTagInSet(html: string, tagNames: Set<string>): boolean {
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
    if (html[i + 1] === "/") {
      const closeEnd = findOpeningTagEnd(html, i + 2);
      if (closeEnd === -1) {
        break;
      }
      i = closeEnd + 1;
      continue;
    }
    const m = /^<([a-z][a-z0-9-]*)(?=[\s/>]|$)/i.exec(html.slice(i, i + 100));
    if (m) {
      if (tagNames.has(m[1].toLowerCase())) {
        return true;
      }
      const tagEnd = findOpeningTagEnd(html, i + 1 + m[1].length);
      if (tagEnd === -1) {
        break;
      }
      i = tagEnd + 1;
      continue;
    }
    i++;
  }
  return false;
}

/**
 * Removes `data-line` and `data-line-end` attributes from user-supplied raw HTML
 * while skipping HTML comments and quoted attribute values in O(N) linear time.
 */
export function stripDataLineAttributes(html: string): string {
  if (!/data-line/i.test(html)) {
    return html;
  }

  const out: string[] = [];
  let cursor = 0;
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

    if (html[i + 1] === "/" || !/[a-zA-Z]/.test(html[i + 1] || "")) {
      i++;
      continue;
    }

    const nameMatch = /^<([a-zA-Z][a-zA-Z0-9-]*)(?=[\s/>]|$)/.exec(
      html.slice(i, i + 100),
    );
    if (!nameMatch) {
      i++;
      continue;
    }

    const nameEnd = i + 1 + nameMatch[1].length;
    const tagEnd = findOpeningTagEnd(html, nameEnd);
    if (tagEnd === -1) {
      break;
    }

    const attrSlice = html.slice(nameEnd, tagEnd);
    if (!/data-line/i.test(attrSlice)) {
      i = tagEnd + 1;
      continue;
    }

    const isSelfClosing = /\/\s*$/.test(attrSlice);
    const attrEnd = isSelfClosing
      ? attrSlice.replace(/\/\s*$/, "").length
      : attrSlice.length;
    const suffix = attrSlice.slice(attrEnd);

    const keptAttrs: string[] = [];
    let p = 0;
    let strippedAny = false;
    while (p < attrEnd) {
      const wsStart = p;
      while (p < attrEnd && /\s/.test(attrSlice[p])) {
        p++;
      }
      if (p >= attrEnd) {
        break;
      }
      const attrNameStart = p;
      while (p < attrEnd && !/[\s=/>]/.test(attrSlice[p])) {
        p++;
      }
      const attrName = attrSlice.slice(attrNameStart, p);
      while (p < attrEnd && /\s/.test(attrSlice[p])) {
        p++;
      }
      if (p < attrEnd && attrSlice[p] === "=") {
        p++;
        while (p < attrEnd && /\s/.test(attrSlice[p])) {
          p++;
        }
        if (p < attrEnd && (attrSlice[p] === '"' || attrSlice[p] === "'")) {
          const quote = attrSlice[p++];
          while (p < attrEnd && attrSlice[p] !== quote) {
            p++;
          }
          if (p < attrEnd) {
            p++;
          }
        } else {
          while (p < attrEnd && !/\s/.test(attrSlice[p])) {
            p++;
          }
        }
      }
      const lowerAttr = attrName.toLowerCase();
      if (lowerAttr === "data-line" || lowerAttr === "data-line-end") {
        strippedAny = true;
      } else {
        keptAttrs.push(attrSlice.slice(wsStart, p));
      }
    }

    if (strippedAny) {
      out.push(html.slice(cursor, nameEnd), ...keptAttrs, suffix, ">");
      cursor = tagEnd + 1;
    }
    i = tagEnd + 1;
  }

  if (cursor === 0) {
    return html;
  }
  out.push(html.slice(cursor));
  return out.join("");
}

