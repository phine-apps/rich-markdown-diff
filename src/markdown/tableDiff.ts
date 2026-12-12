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

  // 1. Align Columns by header name when both tables have a single header row, or by column index
  // when either table is headerless or uses a multi-row <thead>.
  const hasMultiRowThead =
    oldTable.headerRows.length > 1 || newTable.headerRows.length > 1;

  const getMaxCols = (table: ReturnType<typeof parseTable>) =>
    Math.max(
      table.headers.length,
      table.headerRows.reduce(
        (m: number, r: { cells: unknown[] }) => Math.max(m, r.cells.length),
        0,
      ),
      table.rows.reduce(
        (m: number, r: { cells: unknown[] }) => Math.max(m, r.cells.length),
        0,
      ),
      table.footerRows.reduce(
        (m: number, r: { cells: unknown[] }) => Math.max(m, r.cells.length),
        0,
      ),
    );

  const maxOldCols = getMaxCols(oldTable);
  const maxNewCols = getMaxCols(newTable);

  let colMapping: { oldIdx: number | null; newIdx: number | null }[];
  if (
    hasMultiRowThead ||
    oldTable.headers.length === 0 ||
    newTable.headers.length === 0
  ) {
    const totalCols = Math.max(maxOldCols, maxNewCols);
    colMapping = Array.from({ length: totalCols }, (_, idx) => ({
      oldIdx: idx < maxOldCols ? idx : null,
      newIdx: idx < maxNewCols ? idx : null,
    }));
  } else {
    colMapping = alignColumns(oldTable.headers, newTable.headers);
    const extraOldStart = oldTable.headers.length;
    const extraNewStart = newTable.headers.length;
    const extraCount = Math.max(
      maxOldCols - extraOldStart,
      maxNewCols - extraNewStart,
    );
    for (let offset = 0; offset < extraCount; offset++) {
      colMapping.push({
        oldIdx: extraOldStart + offset < maxOldCols ? extraOldStart + offset : null,
        newIdx: extraNewStart + offset < maxNewCols ? extraNewStart + offset : null,
      });
    }
  }

  // 2. Align Rows by content similarity or index
  const headerMapping = hasMultiRowThead
    ? alignRows(oldTable.headerRows, newTable.headerRows)
    : [];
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
    headerMapping,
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
  const headerRows: {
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
    // Handle self-closing cells such as <td /> or <th class="x"/>
    let selfCloseCheck = openTagEnd - 1;
    while (selfCloseCheck >= prefixLen && /\s/.test(h[selfCloseCheck])) {
      selfCloseCheck--;
    }
    if (selfCloseCheck >= prefixLen && h[selfCloseCheck] === "/") {
      return {
        attrs: h.substring(prefixLen, selfCloseCheck).trimEnd(),
        content: "",
      };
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
    let scanPos = 0;
    const sectionLen = sectionHtml.length;

    while (scanPos < sectionLen) {
      if (sectionHtml[scanPos] !== "<") {
        scanPos++;
        continue;
      }
      if (sectionHtml.startsWith("<!--", scanPos)) {
        const commentEnd = sectionHtml.indexOf("-->", scanPos + 4);
        if (commentEnd === -1) {
          break;
        }
        scanPos = commentEnd + 3;
        continue;
      }
      // Skip any nested <table> encountered inside a section
      if (
        scanPos + 6 <= sectionLen &&
        sectionHtml.slice(scanPos, scanPos + 6).toLowerCase() === "<table" &&
        (!sectionHtml[scanPos + 6] || /[\s/>]/.test(sectionHtml[scanPos + 6]))
      ) {
        const nestedTableEnd = findClosing(sectionHtml, scanPos, "table");
        if (nestedTableEnd !== -1) {
          scanPos = nestedTableEnd;
          continue;
        }
      }

      if (
        scanPos + 3 <= sectionLen &&
        sectionHtml.slice(scanPos, scanPos + 3).toLowerCase() === "<tr" &&
        (!sectionHtml[scanPos + 3] || /[\s/>]/.test(sectionHtml[scanPos + 3]))
      ) {
        const absoluteTrStart = scanPos;
        const trOpenEnd = findOpeningTagEnd(sectionHtml, absoluteTrStart + 3);
        if (trOpenEnd === -1) {
          scanPos = absoluteTrStart + 3;
          continue;
        }
        const trEnd = findClosing(sectionHtml, absoluteTrStart, "tr");
        if (trEnd === -1) {
          scanPos = trOpenEnd + 1;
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
          scanPos = trEnd;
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
        scanPos = trEnd;
        continue;
      }

      if (scanPos + 1 < sectionLen && /[a-zA-Z!/]/.test(sectionHtml[scanPos + 1])) {
        const otherTagEnd = findOpeningTagEnd(sectionHtml, scanPos + 1);
        if (otherTagEnd === -1) {
          break;
        }
        scanPos = otherTagEnd + 1;
        continue;
      }
      scanPos++;
    }
    return extracted;
  };

  // Locate the outer <table> element (skipping leading comments) so nested tables
  // inside cells are never confused with the outer table's sections.
  let tableAttrs = "";
  let tableInner = html;
  let findPos = 0;
  while (findPos < html.length) {
    if (html[findPos] !== "<") {
      findPos++;
      continue;
    }
    if (html.startsWith("<!--", findPos)) {
      const commentEnd = html.indexOf("-->", findPos + 4);
      if (commentEnd === -1) {
        break;
      }
      findPos = commentEnd + 3;
      continue;
    }
    if (
      findPos + 6 <= html.length &&
      html.slice(findPos, findPos + 6).toLowerCase() === "<table" &&
      (!html[findPos + 6] || /[\s/>]/.test(html[findPos + 6]))
    ) {
      const tableOpenEnd = findOpeningTagEnd(html, findPos + 6);
      if (tableOpenEnd !== -1) {
        tableAttrs = html.slice(findPos + 6, tableOpenEnd);
        const tableEnd = findClosing(html, findPos, "table");
        if (tableEnd !== -1) {
          const tableParts = extractBalancedInner(
            html,
            findPos,
            tableOpenEnd,
            tableEnd,
            5,
          );
          if (tableParts) {
            tableInner = tableParts.inner;
          } else {
            tableInner = "";
          }
        } else {
          tableInner = html.slice(tableOpenEnd + 1);
        }
      }
      break;
    }
    if (findPos + 1 < html.length && /[a-zA-Z!/]/.test(html[findPos + 1])) {
      const tagEnd = findOpeningTagEnd(html, findPos + 1);
      if (tagEnd === -1) {
        break;
      }
      findPos = tagEnd + 1;
      continue;
    }
    findPos++;
  }

  // Single-pass top-level scan inside the outer <table>:
  // extracts direct <thead>, <tbody>, <tfoot>, and bare <tr> children while skipping
  // nested <table> elements and HTML comments.
  let hasThead = false;
  let pos = 0;
  const innerLen = tableInner.length;
  while (pos < innerLen) {
    if (tableInner[pos] !== "<") {
      pos++;
      continue;
    }
    if (tableInner.startsWith("<!--", pos)) {
      const commentEnd = tableInner.indexOf("-->", pos + 4);
      if (commentEnd === -1) {
        break;
      }
      pos = commentEnd + 3;
      continue;
    }

    const tagMatch = /^<(table|thead|tbody|tfoot|tr)(?=[\s/>])/i.exec(
      tableInner.slice(pos, pos + 7),
    );
    if (tagMatch) {
      const tagName = tagMatch[1].toLowerCase();
      const closeEnd = findClosing(tableInner, pos, tagName);
      if (closeEnd !== -1) {
        if (tagName === "table") {
          // Skip nested table completely
          pos = closeEnd;
          continue;
        }
        const chunk = tableInner.substring(pos, closeEnd);
        if (tagName === "thead") {
          if (!hasThead) {
            hasThead = true;
            const theadRows = extractRows(chunk);
            headerRows.push(...theadRows);
            if (theadRows.length > 0) {
              for (const cell of theadRows[0].cells) {
                headers.push({ html: cell.html, attrs: cell.attrs, tag: cell.tag });
              }
            }
          }
        } else if (tagName === "tbody") {
          rows.push(...extractRows(chunk));
        } else if (tagName === "tfoot") {
          footerRows.push(...extractRows(chunk));
        } else if (tagName === "tr") {
          rows.push(...extractRows(chunk));
        }
        pos = closeEnd;
        continue;
      }
    }

    if (pos + 1 < innerLen && /[a-zA-Z!/]/.test(tableInner[pos + 1])) {
      const tagEnd = findOpeningTagEnd(tableInner, pos + 1);
      if (tagEnd === -1) {
        break;
      }
      pos = tagEnd + 1;
      continue;
    }
    pos++;
  }

  return { headers, headerRows, rows, footerRows, tableAttrs };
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
  headerMapping: any[] = [],
): string {
  let html = `<table${newTable.tableAttrs || oldTable.tableAttrs}>`;

  // Render Header (preserve multi-row <thead> when either side has multiple header rows)
  const oldHeaderRows = oldTable.headerRows || [];
  const newHeaderRows = newTable.headerRows || [];
  if (oldHeaderRows.length > 1 || newHeaderRows.length > 1) {
    html += "<thead>";
    html += renderTableRows(
      oldHeaderRows,
      newHeaderRows,
      headerMapping,
      colMapping,
      execute,
    );
    html += "</thead>";
  } else if (oldTable.headers.length > 0 || newTable.headers.length > 0) {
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
