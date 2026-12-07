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

import {
  extractBalancedInner,
  findClosing,
  findOpeningTagEnd,
  stripHtmlTags,
} from "./domUtils";

/**
 * Performs a structural diff between two HTML tables.
 * This method aligns rows and columns to prevent content "drift" when table structure changes.
 */
export function diffTables(
  oldTableHtml: string,
  newTableHtml: string,
  execute: (old: string, newStr: string) => string,
): string {
  const oldTable = parseTable(oldTableHtml);
  const newTable = parseTable(newTableHtml);

  // 1. Align Columns by header name or index (fallback to row cells count for headerless tables)
  let oldHeaders = oldTable.headers;
  let newHeaders = newTable.headers;
  if (oldHeaders.length === 0 && newHeaders.length === 0) {
    const maxOldCols = oldTable.rows.reduce(
      (m: number, r: { cells: unknown[] }) => Math.max(m, r.cells.length),
      0,
    );
    const maxNewCols = newTable.rows.reduce(
      (m: number, r: { cells: unknown[] }) => Math.max(m, r.cells.length),
      0,
    );
    oldHeaders = Array.from({ length: maxOldCols }, () => ({
      html: "",
      attrs: "",
    }));
    newHeaders = Array.from({ length: maxNewCols }, () => ({
      html: "",
      attrs: "",
    }));
  }
  const colMapping = alignColumns(oldHeaders, newHeaders);

  // 2. Align Rows by content similarity or index
  const rowMapping = alignRows(oldTable.rows, newTable.rows);
  const footerMapping = alignRows(oldTable.footerRows, newTable.footerRows);

  // 3. Generate Merged Table
  return renderMergedTable(
    oldTable,
    newTable,
    colMapping,
    rowMapping,
    execute,
    footerMapping,
  );
}

/**
 * Parses an HTML table string into a structured representation.
 */
export function parseTable(html: string) {
  const rows: {
    cells: { html: string; attrs: string; tag: string }[];
    attrs: string;
  }[] = [];
  const footerRows: {
    cells: { html: string; attrs: string; tag: string }[];
    attrs: string;
  }[] = [];
  const headers: { html: string; attrs: string; tag?: string }[] = [];

  const getInner = (h: string, tag: string) => {
    const prefixLen = tag.length + 1; // "<" + tag
    const openTagEnd = findOpeningTagEnd(h, prefixLen);
    if (openTagEnd === -1) {
      return null;
    }
    const closeTagStart = h.lastIndexOf("<");
    if (closeTagStart <= openTagEnd) {
      return null;
    }
    return {
      attrs: h.substring(prefixLen, openTagEnd),
      content: h.substring(openTagEnd + 1, closeTagStart),
    };
  };

  const extractRows = (sectionHtml: string) => {
    const extracted: {
      cells: { html: string; attrs: string; tag: string }[];
      attrs: string;
    }[] = [];
    const trRegex = /<tr(?=[\s/>])/gi;
    trRegex.lastIndex = 0;
    let trStartMatch;
    while ((trStartMatch = trRegex.exec(sectionHtml)) !== null) {
      const absoluteTrStart = trStartMatch.index;
      const trOpenEnd = findOpeningTagEnd(sectionHtml, absoluteTrStart + 3);
      if (trOpenEnd === -1) {
        trRegex.lastIndex = absoluteTrStart + 3;
        continue;
      }
      const trEnd = findClosing(sectionHtml, absoluteTrStart, "tr");
      if (trEnd === -1) {
        trRegex.lastIndex = trOpenEnd + 1;
        continue;
      }

      const trParts = extractBalancedInner(
        sectionHtml,
        absoluteTrStart,
        trOpenEnd,
        trEnd,
        2,
      );
      if (!trParts) {
        trRegex.lastIndex = trEnd;
        continue;
      }

      const trAttrs = trParts.attrs;
      const trInner = trParts.inner;
      const cells: { html: string; attrs: string; tag: string }[] = [];

      // Scan only inside <tr>'s inner HTML, skipping comments and other tags' attributes
      // so quoted strings like <tr title="<td>"> or <span title="<th>"> are never mistaken for cells.
      let pos = 0;
      const trLen = trInner.length;
      while (pos < trLen) {
        if (trInner[pos] !== "<") {
          pos++;
          continue;
        }
        if (trInner.startsWith("<!--", pos)) {
          const commentEnd = trInner.indexOf("-->", pos + 4);
          if (commentEnd === -1) {
            break;
          }
          pos = commentEnd + 3;
          continue;
        }
        const cellMatch = /^<(td|th)(?=[\s/>])/i.exec(
          trInner.slice(pos, pos + 4),
        );
        if (cellMatch) {
          const tag = cellMatch[1].toLowerCase();
          const cellEnd = findClosing(trInner, pos, tag);
          if (cellEnd !== -1) {
            const cellFull = trInner.substring(pos, cellEnd);
            const info = getInner(cellFull, tag);
            if (info) {
              cells.push({ html: info.content, attrs: info.attrs, tag });
            }
            pos = cellEnd;
            continue;
          }
        }
        if (pos + 1 < trLen && /[a-zA-Z!/]/.test(trInner[pos + 1])) {
          const otherTagEnd = findOpeningTagEnd(trInner, pos + 1);
          if (otherTagEnd === -1) {
            break;
          }
          pos = otherTagEnd + 1;
          continue;
        }
        pos++;
      }

      extracted.push({ cells, attrs: trAttrs });
      trRegex.lastIndex = trEnd;
    }
    return extracted;
  };

  // Extract thead (supports both <th> and <td> cells)
  const theadStart = html.search(/<thead/i);
  if (theadStart !== -1) {
    const theadEnd = findClosing(html, theadStart, "thead");
    if (theadEnd !== -1) {
      const theadFull = html.substring(theadStart, theadEnd);
      const theadRows = extractRows(theadFull);
      for (const row of theadRows) {
        for (const cell of row.cells) {
          headers.push({ html: cell.html, attrs: cell.attrs, tag: cell.tag });
        }
      }
    }
  }

  // Extract tbody (support multiple tbodies)
  const tbodySearchRegex = /<tbody/gi;
  tbodySearchRegex.lastIndex = 0;
  let tbodySearchMatch;
  while ((tbodySearchMatch = tbodySearchRegex.exec(html)) !== null) {
    const absoluteTbodyStart = tbodySearchMatch.index;
    const tbodyEnd = findClosing(html, absoluteTbodyStart, "tbody");
    if (tbodyEnd === -1) {
      tbodySearchRegex.lastIndex = absoluteTbodyStart + 6;
      continue;
    }

    const tbodyFull = html.substring(absoluteTbodyStart, tbodyEnd);
    rows.push(...extractRows(tbodyFull));
    tbodySearchRegex.lastIndex = tbodyEnd;
  }

  // Extract tfoot (support tfoot sections)
  const tfootSearchRegex = /<tfoot/gi;
  tfootSearchRegex.lastIndex = 0;
  let tfootSearchMatch;
  while ((tfootSearchMatch = tfootSearchRegex.exec(html)) !== null) {
    const absoluteTfootStart = tfootSearchMatch.index;
    const tfootEnd = findClosing(html, absoluteTfootStart, "tfoot");
    if (tfootEnd === -1) {
      tfootSearchRegex.lastIndex = absoluteTfootStart + 6;
      continue;
    }

    const tfootFull = html.substring(absoluteTfootStart, tfootEnd);
    footerRows.push(...extractRows(tfootFull));
    tfootSearchRegex.lastIndex = tfootEnd;
  }

  // Fallback: If no tbody/thead/tfoot found, try to extract tr directly from table
  if (rows.length === 0 && headers.length === 0 && footerRows.length === 0) {
    rows.push(...extractRows(html));
  }

  let tableAttrs = "";
  const tableOpenMatch = html.match(/<table(?=[\s/>])/i);
  if (tableOpenMatch && tableOpenMatch.index !== undefined) {
    const tableOpenEnd = findOpeningTagEnd(
      html,
      tableOpenMatch.index + "<table".length,
    );
    if (tableOpenEnd !== -1) {
      tableAttrs = html.slice(
        tableOpenMatch.index + "<table".length,
        tableOpenEnd,
      );
    }
  }
  return { headers, rows, footerRows, tableAttrs };
}

function compareAlignedIndices(
  a: { oldIdx: number | null; newIdx: number | null },
  b: { oldIdx: number | null; newIdx: number | null },
): number {
  if (a.newIdx !== null && b.newIdx !== null) {
    return a.newIdx - b.newIdx;
  }
  if (a.newIdx !== null) {
    return -1;
  }
  if (b.newIdx !== null) {
    return 1;
  }
  return (a.oldIdx ?? 0) - (b.oldIdx ?? 0);
}

/**
 * Aligns columns between two tables based on header text or index.
 */
export function alignColumns(
  oldHeaders: any[],
  newHeaders: any[],
): { oldIdx: number | null; newIdx: number | null }[] {
  const mapping: { oldIdx: number | null; newIdx: number | null }[] = [];
  const usedNew = new Set<number>();

  oldHeaders.forEach((oldH, oldIdx) => {
    const oldText = stripHtmlTags(oldH.html).trim().toLowerCase();
    let matchedIdx = -1;
    if (oldText) {
      matchedIdx = newHeaders.findIndex(
        (newH, newIdx) =>
          !usedNew.has(newIdx) &&
          stripHtmlTags(newH.html).trim().toLowerCase() === oldText,
      );
    }

    if (matchedIdx !== -1) {
      usedNew.add(matchedIdx);
      mapping.push({ oldIdx, newIdx: matchedIdx });
    } else {
      mapping.push({ oldIdx, newIdx: null });
    }
  });

  newHeaders.forEach((_, newIdx) => {
    if (!usedNew.has(newIdx)) {
      mapping.push({ oldIdx: null, newIdx });
    }
  });

  return mapping.sort(compareAlignedIndices);
}

/**
 * Aligns rows between two tables based on identity (first column) or index.
 */
export function alignRows(
  oldRows: any[],
  newRows: any[],
): { oldIdx: number | null; newIdx: number | null }[] {
  const mapping: { oldIdx: number | null; newIdx: number | null }[] = [];
  const usedNew = new Set<number>();

  oldRows.forEach((oldR, oldIdx) => {
    // 1. Try exact identity match on first column (strongest signal)
    const oldId = oldR.cells[0]?.html ? stripHtmlTags(oldR.cells[0].html).trim() : "";
    let matchedIdx = -1;
    if (oldId) {
      matchedIdx = newRows.findIndex(
        (newR, newIdx) =>
          !usedNew.has(newIdx) &&
          (newR.cells[0]?.html ? stripHtmlTags(newR.cells[0].html).trim() : "") === oldId,
      );
    }

    // 2. If no identity match, try similarity match across all cells
    if (matchedIdx === -1) {
      let bestScore = 0;
      newRows.forEach((newR, newIdx) => {
        if (usedNew.has(newIdx)) {
          return;
        }
        let score = 0;
        const numCells = Math.min(oldR.cells.length, newR.cells.length);
        for (let i = 0; i < numCells; i++) {
          const oText = stripHtmlTags(oldR.cells[i].html).trim();
          const nText = stripHtmlTags(newR.cells[i].html).trim();
          if (oText && oText === nText) {
            score++;
          }
        }
        // Requirement: at least 50% of cells must match or at least 2 cells
        if (score > bestScore && (score >= numCells / 2 || score >= 2)) {
          bestScore = score;
          matchedIdx = newIdx;
        }
      });
    }

    if (matchedIdx !== -1) {
      usedNew.add(matchedIdx);
      mapping.push({ oldIdx, newIdx: matchedIdx });
    } else {
      mapping.push({ oldIdx, newIdx: null });
    }
  });

  newRows.forEach((_, newIdx) => {
    if (!usedNew.has(newIdx)) {
      mapping.push({ oldIdx: null, newIdx });
    }
  });

  return mapping.sort(compareAlignedIndices);
}

function renderTableRows(
  oldRows: any[],
  newRows: any[],
  rowMapping: any[],
  colMapping: any[],
  execute: any,
): string {
  let html = "";
  rowMapping.forEach((rm) => {
    if (rm.oldIdx !== null && rm.newIdx !== null) {
      const oldR = oldRows[rm.oldIdx];
      const newR = newRows[rm.newIdx];
      html += `<tr${newR.attrs}>`;
      colMapping.forEach((cm) => {
        const colClass =
          cm.newIdx === null
            ? "diff-col-del"
            : cm.oldIdx === null
              ? "diff-col-ins"
              : "";

        const oldC = cm.oldIdx !== null && cm.oldIdx >= 0 && cm.oldIdx < oldR.cells.length ? oldR.cells[cm.oldIdx] : undefined;
        const newC = cm.newIdx !== null && cm.newIdx >= 0 && cm.newIdx < newR.cells.length ? newR.cells[cm.newIdx] : undefined;
        const cellTag = newC?.tag || oldC?.tag || "td";

        if (oldC && newC) {
          const diff = execute(oldC.html, newC.html);
          html += `<${cellTag}${appendClass(newC.attrs, colClass)}>${diff}</${cellTag}>`;
        } else if (oldC) {
          html += `<${cellTag}${appendClass(oldC.attrs, colClass)}><del class="diffdel">${oldC.html}</del></${cellTag}>`;
        } else if (newC) {
          html += `<${cellTag}${appendClass(newC.attrs, colClass)}><ins class="diffins">${newC.html}</ins></${cellTag}>`;
        } else {
          html += `<${cellTag}${appendClass("", colClass)}></${cellTag}>`;
        }
      });
      html += "</tr>";
    } else if (rm.oldIdx !== null) {
      const oldR = oldRows[rm.oldIdx];
      html += `<tr${appendClass(oldR.attrs, "diffdel")}>`;
      colMapping.forEach((cm) => {
        const colClass =
          cm.newIdx === null
            ? "diff-col-del"
            : cm.oldIdx === null
              ? "diff-col-ins"
              : "";
        const oldC = cm.oldIdx !== null && cm.oldIdx >= 0 && cm.oldIdx < oldR.cells.length ? oldR.cells[cm.oldIdx] : undefined;
        const cellTag = oldC?.tag || "td";
        if (oldC) {
          html += `<${cellTag}${appendClass(oldC.attrs, colClass)}><del class="diffdel">${oldC.html}</del></${cellTag}>`;
        } else {
          html += `<${cellTag}${appendClass("", colClass)}></${cellTag}>`;
        }
      });
      html += "</tr>";
    } else {
      const newR = newRows[rm.newIdx!];
      html += `<tr${appendClass(newR.attrs, "diffins")}>`;
      colMapping.forEach((cm) => {
        const colClass =
          cm.newIdx === null
            ? "diff-col-del"
            : cm.oldIdx === null
              ? "diff-col-ins"
              : "";
        const newC = cm.newIdx !== null && cm.newIdx >= 0 && cm.newIdx < newR.cells.length ? newR.cells[cm.newIdx] : undefined;
        const cellTag = newC?.tag || "td";
        if (newC) {
          html += `<${cellTag}${appendClass(newC.attrs, colClass)}><ins class="diffins">${newC.html}</ins></${cellTag}>`;
        } else {
          html += `<${cellTag}${appendClass("", colClass)}></${cellTag}>`;
        }
      });
      html += "</tr>";
    }
  });
  return html;
}

/**
 * Renders a merged HTML table from structured diff data.
 */
export function renderMergedTable(
  oldTable: any,
  newTable: any,
  colMapping: any[],
  rowMapping: any[],
  execute: any,
  footerMapping: any[] = [],
): string {
  let html = `<table${newTable.tableAttrs || oldTable.tableAttrs}>`;

  // Render Header (only if at least one table has headers)
  if (oldTable.headers.length > 0 || newTable.headers.length > 0) {
    html += "<thead><tr>";
    colMapping.forEach((m) => {
      const colClass =
        m.newIdx === null
          ? "diff-col-del"
          : m.oldIdx === null
            ? "diff-col-ins"
            : "";

      const oldH = m.oldIdx !== null && m.oldIdx >= 0 && m.oldIdx < oldTable.headers.length ? oldTable.headers[m.oldIdx] : undefined;
      const newH = m.newIdx !== null && m.newIdx >= 0 && m.newIdx < newTable.headers.length ? newTable.headers[m.newIdx] : undefined;
      const cellTag = newH?.tag || oldH?.tag || "th";

      if (oldH && newH) {
        const diff = execute(oldH.html, newH.html);
        html += `<${cellTag}${appendClass(newH.attrs, colClass)}>${diff}</${cellTag}>`;
      } else if (oldH) {
        html += `<${cellTag}${appendClass(oldH.attrs, colClass)}><del class="diffdel">${oldH.html}</del></${cellTag}>`;
      } else if (newH) {
        html += `<${cellTag}${appendClass(newH.attrs, colClass)}><ins class="diffins">${newH.html}</ins></${cellTag}>`;
      } else {
        html += `<${cellTag}${appendClass("", colClass)}></${cellTag}>`;
      }
    });
    html += "</tr></thead>";
  }

  // Render Body
  html += "<tbody>";
  html += renderTableRows(oldTable.rows, newTable.rows, rowMapping, colMapping, execute);
  html += "</tbody>";

  // Render Footer (only if at least one table has footer rows)
  const oldFooterRows = oldTable.footerRows || [];
  const newFooterRows = newTable.footerRows || [];
  if (oldFooterRows.length > 0 || newFooterRows.length > 0) {
    html += "<tfoot>";
    html += renderTableRows(oldFooterRows, newFooterRows, footerMapping, colMapping, execute);
    html += "</tfoot>";
  }

  html += "</table>";
  return html;
}

/**
 * Appends a class to an existing attributes string.
 * Uses a single-pass scanner to safely identify top-level class attributes
 * without misidentifying class strings inside other attribute values.
 */
export function appendClass(attrs: string, className: string): string {
  if (!className) {
    return attrs;
  }

  let i = 0;
  const len = attrs.length;

  while (i < len) {
    // Skip leading whitespace
    while (i < len && /\s/.test(attrs[i])) {
      i++;
    }
    if (i >= len) {
      break;
    }

    const attrStart = i;
    // Read attribute name until '=', whitespace, or end
    while (i < len && !/[\s=>/]/.test(attrs[i])) {
      i++;
    }

    if (attrStart === i) {
      // Advance past non-attribute characters to prevent stalling
      i++;
      continue;
    }

    const attrName = attrs.substring(attrStart, i);

    // Skip whitespace before '='
    while (i < len && /\s/.test(attrs[i])) {
      i++;
    }

    if (i < len && attrs[i] === "=") {
      i++; // Skip '='
      // Skip whitespace after '='
      while (i < len && /\s/.test(attrs[i])) {
        i++;
      }

      if (i < len) {
        const quote = attrs[i];
        if (quote === '"' || quote === "'") {
          const valStart = i + 1;
          i++; // Skip opening quote
          while (i < len && attrs[i] !== quote) {
            if (attrs[i] === "\\" && i + 1 < len) {
              i += 2; // Skip escaped character inside quotes
              continue;
            }
            i++;
          }
          const valEnd = i;
          if (i < len) {
            i++; // Skip closing quote
          }

          if (attrName.toLowerCase() === "class") {
            const existingVal = attrs.substring(valStart, valEnd).trim();
            const newVal = `${className}${existingVal ? " " + existingVal : ""}`;
            return (
              attrs.substring(0, valStart) +
              newVal +
              attrs.substring(valEnd)
            );
          }
        } else {
          // Unquoted attribute value
          const valStart = i;
          while (i < len && !/\s/.test(attrs[i])) {
            i++;
          }
          const valEnd = i;
          if (attrName.toLowerCase() === "class") {
            const existingVal = attrs.substring(valStart, valEnd).trim();
            const newVal = `"${className}${existingVal ? " " + existingVal : ""}"`;
            return (
              attrs.substring(0, attrStart) +
              `class=${newVal}` +
              attrs.substring(valEnd)
            );
          }
        }
      }
    } else if (attrName.toLowerCase() === "class") {
      // Boolean class attribute without value
      return (
        attrs.substring(0, attrStart) +
        `class="${className}"` +
        attrs.substring(i)
      );
    }
  }

  // Otherwise, prepend the class attribute
  return ` class="${className}"${attrs.startsWith(" ") ? attrs : (attrs ? " " + attrs : "")}`;
}
