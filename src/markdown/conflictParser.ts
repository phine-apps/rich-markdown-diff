/*
 * MIT License
 *
 * Copyright (c) 2026 Rich Markdown Diff Authors
 */

import * as crypto from "crypto";
import { MarkdownDiffProvider } from "../markdownDiff";
import { escapeHtml } from "./sanitizer";

export interface CommonBlock {
  type: "common";
  text: string;
  eol?: "\r\n" | "\n";
}

export interface ConflictBlock {
  type: "conflict";
  id: string;
  mine: string;
  theirs: string;
  base?: string;
  mineLabel?: string;
  theirsLabel?: string;
  baseLabel?: string;
  startLine: number;
  endLine: number;
  choice?: "mine" | "theirs" | "both";
  mineLineCount?: number;
  theirsLineCount?: number;
  baseLineCount?: number;
  eol?: "\r\n" | "\n";
}

export type DocBlock = CommonBlock | ConflictBlock;

/**
 * Returns the static shell HTML: styles + script only, no content.
 * This is set on the webview exactly once and never replaced afterwards.
 */
export function getConflictResolverShellHtml(
  nonce: string,
  cspSource?: string,
): string {
  const imgSrc = cspSource ? `${cspSource} https: data:` : "https: data:";
  return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src ${imgSrc};">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Visual Conflict Resolver</title>
      <style>
        body {
          font-family: var(--vscode-font-family, sans-serif);
          padding: 16px;
          color: var(--vscode-foreground);
          background-color: var(--vscode-editor-background);
        }
        .common-block {
          margin-bottom: 16px;
        }
        .conflict-container {
          border: 2px solid var(--vscode-inputValidation-warningBorder, #cca700);
          border-radius: 6px;
          margin: 16px 0;
          overflow: hidden;
          background: var(--vscode-editor-inactiveSelectionBackground, rgba(255, 255, 255, 0.05));
        }
        .conflict-header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 8px 12px;
          background: var(--vscode-editorHeader-noFolderBackground, #2d2d2d);
          border-bottom: 1px solid var(--vscode-panel-border, #444);
        }
        .conflict-badge {
          font-weight: bold;
          color: var(--vscode-editorWarning-foreground, #cca700);
        }
        .conflict-actions button {
          margin-left: 8px;
          padding: 4px 10px;
          background: var(--vscode-button-background);
          color: var(--vscode-button-foreground);
          border: none;
          border-radius: 3px;
          cursor: pointer;
        }
        .conflict-actions button:hover {
          background: var(--vscode-button-hoverBackground);
        }
        .conflict-diff-preview {
          padding: 8px 12px;
          background: var(--vscode-editor-background);
          border-bottom: 1px dashed var(--vscode-panel-border, #444);
        }
        .diff-preview-title {
          font-size: 0.8em;
          font-weight: bold;
          text-transform: uppercase;
          letter-spacing: 0.5px;
          margin-bottom: 4px;
          opacity: 0.7;
        }
        .conflict-body {
          display: flex;
          gap: 12px;
          padding: 12px;
        }
        .side-pane {
          flex: 1;
          border: 1px solid var(--vscode-widget-border, #333);
          border-radius: 4px;
          padding: 8px;
          background: var(--vscode-editor-background);
        }
        .side-pane.side-base {
          border-style: dashed;
          opacity: 0.9;
        }
        .side-label {
          font-size: 0.85em;
          font-weight: bold;
          margin-bottom: 6px;
          opacity: 0.8;
        }
        .conflict-diff-preview ins,
        .conflict-diff-preview .diffins {
          background-color: var(--vscode-diffEditor-insertedTextBackground, rgba(46, 160, 67, 0.25));
          text-decoration: none;
          border-radius: 2px;
        }
        .conflict-diff-preview del,
        .conflict-diff-preview .diffdel {
          background-color: var(--vscode-diffEditor-removedTextBackground, rgba(248, 81, 73, 0.25));
          text-decoration: line-through;
          border-radius: 2px;
        }
      </style>
    </head>
    <body>
      <div id="content"></div>
      <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();

        // [UX-01] Persist scroll position across postMessage-based content updates.
        // Unlike full html replacement, innerHTML updates do not reset scroll,
        // but we save/restore explicitly to guard against any edge cases.
        let savedScrollY = 0;
        let currentDocumentVersion = undefined;

        window.addEventListener('scroll', () => {
          savedScrollY = window.scrollY;
        });

        window.addEventListener('message', event => {
          const message = event.data;
          if (!message || typeof message !== 'object') {
            return;
          }
          if (message.command === 'update') {
            // Save scroll before DOM mutation
            const prevScrollY = savedScrollY;
            currentDocumentVersion = message.documentVersion;
            document.getElementById('content').innerHTML = message.content;
            // Restore scroll after DOM mutation (synchronous, no flash)
            window.scrollTo(0, prevScrollY);
          }
        });

        function resolveConflict(blockId, choice) {
          vscode.postMessage({
            command: 'resolveConflict',
            blockId: blockId,
            choice: choice,
            documentVersion: currentDocumentVersion
          });
        }

        // Event delegation for conflict resolution buttons to comply with CSP
        document.addEventListener('click', event => {
          const target = event.target;
          if (target && target instanceof Element) {
            const btn = target.closest('.btn-resolve');
            if (btn) {
              const blockId = btn.getAttribute('data-block-id');
              const choice = btn.getAttribute('data-choice');
              if (blockId && choice) {
                resolveConflict(blockId, choice);
              }
            }
          }
        });

        // Signal to the extension host that the Webview is ready to receive content.
        // This ensures the first sendUpdate() runs AFTER this script is initialised,
        // so the 'message' listener is already attached when the data arrives.
        vscode.postMessage({ command: 'ready' });
      </script>
    </body>
    </html>
  `;
}

/**
 * Renders blocks to an HTML string for injection into #content via postMessage.
 * Does NOT include <html>/<head>/<body> wrappers.
 */
export function renderConflictBlocks(
  blocks: DocBlock[],
  diffProvider: MarkdownDiffProvider = new MarkdownDiffProvider(),
  imageResolver?: (src: string) => string,
): string {
  let bodyContent = "";

  for (const block of blocks) {
    if (block.type === "common") {
      const { html } = diffProvider.computeDiff(
        block.text,
        block.text,
        imageResolver,
      );
      bodyContent += `<div class="common-block">${html}</div>`;
    } else {
      const safeMineLabel = escapeHtml(block.mineLabel || "Current (Mine)");
      const safeTheirsLabel = escapeHtml(block.theirsLabel || "Incoming (Theirs)");
      const safeBlockId = escapeHtml(block.id);

      // Compute Mine vs Theirs diff to show highlighted changes
      const { html: mineVsTheirsHtml } = diffProvider.computeDiff(
        block.mine,
        block.theirs,
        imageResolver,
      );
      const { html: mineHtml } = diffProvider.computeDiff(
        block.mine,
        block.mine,
        imageResolver,
      );
      const { html: theirsHtml } = diffProvider.computeDiff(
        block.theirs,
        block.theirs,
        imageResolver,
      );
      let basePaneHtml = "";
      if (block.base !== undefined) {
        const safeBaseLabel = escapeHtml(block.baseLabel || "Common Ancestor (Base)");
        const { html: baseHtml } = diffProvider.computeDiff(
          block.base,
          block.base,
          imageResolver,
        );
        basePaneHtml = `
            <div class="side-pane side-base">
              <div class="side-label">Base (${safeBaseLabel})</div>
              <div class="pane-content">${baseHtml}</div>
            </div>`;
      }

      bodyContent += `
        <div class="conflict-container" data-conflict-id="${safeBlockId}">
          <div class="conflict-header">
            <span class="conflict-badge">Conflict (${safeMineLabel} vs ${safeTheirsLabel})</span>
            <div class="conflict-actions">
              <button type="button" class="btn-resolve" data-block-id="${safeBlockId}" data-choice="mine">Accept Mine (${safeMineLabel})</button>
              <button type="button" class="btn-resolve" data-block-id="${safeBlockId}" data-choice="theirs">Accept Theirs (${safeTheirsLabel})</button>
              <button type="button" class="btn-resolve" data-block-id="${safeBlockId}" data-choice="both">Accept Both</button>
            </div>
          </div>
          <div class="conflict-diff-preview">
            <div class="diff-preview-title">Diff Preview (Mine → Theirs)</div>
            <div class="diff-preview-content">${mineVsTheirsHtml}</div>
          </div>
          <div class="conflict-body">
            <div class="side-pane side-mine">
              <div class="side-label">Mine (${safeMineLabel})</div>
              <div class="pane-content">${mineHtml}</div>
            </div>${basePaneHtml}
            <div class="side-pane side-theirs">
              <div class="side-label">Theirs (${safeTheirsLabel})</div>
              <div class="pane-content">${theirsHtml}</div>
            </div>
          </div>
        </div>
      `;
    }
  }

  return bodyContent;
}

/**
 * Parses markdown text containing Git conflict markers (<<<<<<<, |||||||, =======, >>>>>>>)
 * into a sequence of Common and Conflict blocks.
 */
export function parseConflictBlocks(content: string): DocBlock[] {
  const eol: "\r\n" | "\n" = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.split(/\r?\n/);
  const blocks: DocBlock[] = [];

  let currentCommonLines: string[] = [];
  let inConflict = false;

  const occurrenceCounts = new Map<string, number>();
  let conflictMineLines: string[] = [];
  let conflictBaseLines: string[] = [];
  let conflictTheirsLines: string[] = [];
  let rawMineLabel = "";
  let baseLabel = "";
  let hasBase = false;
  let conflictStartLine = 0;
  let section: "mine" | "base" | "theirs" = "mine";

  const rescueUnclosedConflict = () => {
    const headerLine = rawMineLabel ? `<<<<<<< ${rawMineLabel}` : "<<<<<<<";
    const unclosedLines: string[] = [headerLine, ...conflictMineLines];
    if (hasBase) {
      unclosedLines.push(baseLabel ? `||||||| ${baseLabel}` : "|||||||");
      unclosedLines.push(...conflictBaseLines);
    }
    if (section === "theirs") {
      unclosedLines.push("=======");
      unclosedLines.push(...conflictTheirsLines);
    }
    currentCommonLines.push(...unclosedLines);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Git conflict markers: <<<<<<< [label], ||||||| [label], ======= (exact 7 '='), >>>>>>> [label]
    if (/^<<<<<<<(?:\s|$)/.test(line)) {
      if (inConflict) {
        // Safely rescue the previous unclosed conflict block as common text to prevent data loss
        rescueUnclosedConflict();
      }

      if (currentCommonLines.length > 0) {
        blocks.push({
          type: "common",
          text: currentCommonLines.join(eol),
          ...(eol === "\r\n" ? { eol } : {}),
        });
        currentCommonLines = [];
      }
      inConflict = true;
      section = "mine";
      conflictStartLine = i;
      rawMineLabel = line.substring(7).trim();
      baseLabel = "";
      hasBase = false;
      conflictMineLines = [];
      conflictBaseLines = [];
      conflictTheirsLines = [];
      continue;
    }

    if (inConflict && section === "mine" && /^\|\|\|\|\|\|\|(?:\s|$)/.test(line)) {
      section = "base";
      hasBase = true;
      baseLabel = line.substring(7).trim();
      continue;
    }

    if (
      inConflict &&
      (section === "mine" || section === "base") &&
      /^=======[ \t]*$/.test(line)
    ) {
      section = "theirs";
      continue;
    }

    if (inConflict && section === "theirs" && /^>>>>>>>(?:\s|$)/.test(line)) {
      const rawTheirsLabel = line.substring(7).trim();
      const mineLabel = rawMineLabel || undefined;
      const theirsLabel = rawTheirsLabel || undefined;
      const mine = conflictMineLines.join(eol);
      const theirs = conflictTheirsLines.join(eol);
      const base = hasBase ? conflictBaseLines.join(eol) : undefined;
      const contentFingerprint = crypto
        .createHash("sha256")
        .update(
          JSON.stringify([
            rawMineLabel,
            hasBase ? baseLabel : "",
            rawTheirsLabel,
            mine,
            base ?? null,
            theirs,
          ]),
        )
        .digest("hex")
        .slice(0, 12);
      const occurrence = (occurrenceCounts.get(contentFingerprint) ?? 0) + 1;
      occurrenceCounts.set(contentFingerprint, occurrence);
      blocks.push({
        type: "conflict",
        id: `conflict-${contentFingerprint}-${occurrence}`,
        mine,
        theirs,
        base,
        mineLabel,
        theirsLabel,
        baseLabel: hasBase && baseLabel ? baseLabel : undefined,
        startLine: conflictStartLine,
        endLine: i,
        mineLineCount: conflictMineLines.length,
        theirsLineCount: conflictTheirsLines.length,
        baseLineCount: conflictBaseLines.length,
        ...(eol === "\r\n" ? { eol } : {}),
      });
      inConflict = false;
      continue;
    }

    if (inConflict) {
      if (section === "base") {
        conflictBaseLines.push(line);
      } else if (section === "theirs") {
        conflictTheirsLines.push(line);
      } else {
        conflictMineLines.push(line);
      }
    } else {
      currentCommonLines.push(line);
    }
  }

  // Safely rescue unclosed conflict marker
  if (inConflict) {
    rescueUnclosedConflict();
  }

  if (currentCommonLines.length > 0) {
    blocks.push({
      type: "common",
      text: currentCommonLines.join(eol),
      ...(eol === "\r\n" ? { eol } : {}),
    });
  }

  return blocks;
}

/**
 * Reconstructs document text based on conflict choices made by the user.
 */
export function reconstructDocument(blocks: DocBlock[]): string {
  const eol: "\r\n" | "\n" = blocks.some((b) => b.eol === "\r\n") ? "\r\n" : "\n";
  const resultLines: string[] = [];

  for (const block of blocks) {
    if (block.type === "common") {
      resultLines.push(block.text);
    } else {
      if (block.choice === "mine") {
        if ((block.mineLineCount ?? (block.mine.length > 0 ? 1 : 0)) > 0) {
          resultLines.push(block.mine);
        }
      } else if (block.choice === "theirs") {
        if ((block.theirsLineCount ?? (block.theirs.length > 0 ? 1 : 0)) > 0) {
          resultLines.push(block.theirs);
        }
      } else if (block.choice === "both") {
        if ((block.mineLineCount ?? (block.mine.length > 0 ? 1 : 0)) > 0) {
          resultLines.push(block.mine);
        }
        if ((block.theirsLineCount ?? (block.theirs.length > 0 ? 1 : 0)) > 0) {
          resultLines.push(block.theirs);
        }
      } else {
        // Unresolved: keep conflict markers intact
        resultLines.push(block.mineLabel ? `<<<<<<< ${block.mineLabel}` : "<<<<<<<");
        if ((block.mineLineCount ?? (block.mine.length > 0 ? 1 : 0)) > 0) {
          resultLines.push(block.mine);
        }
        if (block.base !== undefined) {
          resultLines.push(block.baseLabel ? `||||||| ${block.baseLabel}` : "|||||||");
          if ((block.baseLineCount ?? (block.base.length > 0 ? 1 : 0)) > 0) {
            resultLines.push(block.base);
          }
        }
        resultLines.push("=======");
        if ((block.theirsLineCount ?? (block.theirs.length > 0 ? 1 : 0)) > 0) {
          resultLines.push(block.theirs);
        }
        resultLines.push(block.theirsLabel ? `>>>>>>> ${block.theirsLabel}` : ">>>>>>>");
      }
    }
  }

  return resultLines.join(eol);
}
