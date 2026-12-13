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
import { escapeHtml } from "./sanitizer";

/**
 * Validates and sanitizes a user-configured CSS color string to prevent CSS injection
 * inside the nonce-blessed <style> block. Returns "" if the value is not a safe color.
 */
export function sanitizeCssColor(value: string): string {
  if (typeof value !== "string") {
    return "";
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 100) {
    return "";
  }
  // Reject any characters that could break out of a CSS declaration or invoke url()/comments
  if (/[;{}<>\\"'`\r\n]|\/\*|\*\/|url\s*\(|expression\s*\(|@import/i.test(trimmed)) {
    return "";
  }

  // Hex colors: #rgb, #rgba, #rrggbb, #rrggbbaa
  if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed)) {
    return trimmed;
  }
  // rgb() / rgba()
  if (
    /^rgba?\(\s*(?:\d{1,3}(?:\.\d+)?%?(?:\s*,\s*|\s+)){2}\d{1,3}(?:\.\d+)?%?(?:\s*[,/]\s*(?:0|1|0?\.\d+|\d{1,3}(?:\.\d+)?%))?\s*\)$/i.test(
      trimmed,
    )
  ) {
    return trimmed;
  }
  // hsl() / hsla()
  if (
    /^hsla?\(\s*\d{1,3}(?:\.\d+)?(?:deg|rad|grad|turn)?(?:\s*,\s*|\s+)\d{1,3}(?:\.\d+)?%(?:\s*,\s*|\s+)\d{1,3}(?:\.\d+)?%(?:\s*[,/]\s*(?:0|1|0?\.\d+|\d{1,3}(?:\.\d+)?%))?\s*\)$/i.test(
      trimmed,
    )
  ) {
    return trimmed;
  }
  // CSS named colors (alphabetic only, e.g. transparent, lightgreen, rebeccapurple)
  if (/^[a-zA-Z]{3,24}$/.test(trimmed)) {
    return trimmed;
  }
  // Safe CSS custom property reference: var(--vscode-...)
  if (/^var\(--[a-zA-Z0-9-]{1,64}\)$/.test(trimmed)) {
    return trimmed;
  }

  return "";
}

/**
 * Generates the full HTML content for the webview.
 *
 * @param diffHtml - The computed HTML difference.
 * @param katexCssInline - The inlined KaTeX CSS.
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
export function getWebviewContent(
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
  showGutterMarkers: boolean = true,
  showGitBlame: boolean = true,
  lineHoverDelay: number = 500,
  insertedColor: string = "",
  deletedColor: string = "",
  defaultViewMode: string = "side-by-side",
  defaultFoldUnchanged: boolean = false,
): string {
  const nonce = crypto.randomBytes(16).toString("hex");
  const safeLineHoverDelay =
    typeof lineHoverDelay === "number" &&
    Number.isFinite(lineHoverDelay) &&
    lineHoverDelay >= 0
      ? lineHoverDelay
      : 500;

  const t = (key: string, ...args: any[]) => {
    let text = translations[key] || key;
    args.forEach((arg, i) => {
      text = text.replace(`{${i}}`, String(arg));
    });
    return text;
  };

  const safeInsertedColor = sanitizeCssColor(insertedColor);
  const safeDeletedColor = sanitizeCssColor(deletedColor);

  const safeLeft = escapeHtml(
    leftLabel === "Original" ? t("Original") : leftLabel,
  );
  const safeRight = escapeHtml(
    rightLabel === "Modified" ? t("Modified") : rightLabel,
  );
  const blameScript = `
        // --- Blame Tooltip Logic ---
        const tooltip = document.querySelector('body > #blame-tooltip');
        let tooltipTimeout;
        let hoverTimeout;

        const showBlame = (e) => {
            if (e.target.closest('.image-diff-controls') || e.target.closest('.toolbar') || e.target.closest('.breadcrumbs-bar') || e.target.closest('.block-editor-overlay')) {
                return;
            }

            const el = e.currentTarget;
            const line = el.getAttribute('data-line');
            if (line === null) return;
            const parsedLine = parseInt(line, 10);

            clearTimeout(hoverTimeout);
            hoverTimeout = setTimeout(() => {
                if (!Number.isNaN(parsedLine)) {
                    el.setAttribute('data-line-display', String(parsedLine + 1));
                }
                el.classList.add('hover-focused');
                const alert = el.closest('.markdown-alert');
                if (alert) {
                    const alertLine = parseInt(alert.getAttribute('data-line'), 10);
                    if (!Number.isNaN(alertLine)) {
                        alert.setAttribute('data-line-display', String(alertLine + 1));
                    }
                    alert.classList.add('hover-focused');
                }

                if (!document.body.classList.contains('show-git-blame')) {
                    return;
                }

                const pane = getContainingPane(el) === leftPane ? 'original' : 'modified';
                const info = blameInfo[pane]?.lines?.[parseInt(line, 10) + 1]; // porcelain is 1-indexed

                if (info) {
                    clearTimeout(tooltipTimeout);
                    const date = new Date(info.authorTime * 1000).toLocaleDateString();
                    const shortHash = typeof info.hash === 'string' && info.hash.length > 0 ? info.hash.slice(0, 7) : '';
                    tooltip.innerHTML = \`<span class="blame-author">\${escapeHtmlInline(info.author)}</span><span class="blame-date">\${date}</span>\${shortHash ? \`<span class="blame-hash">\${escapeHtmlInline(shortHash)}</span>\` : ''}<span class="blame-msg">\${escapeHtmlInline(info.summary)}</span>\`;
                    tooltip.style.display = 'block';
                    
                    const x = Math.max(8, Math.min(window.innerWidth - 300, e.clientX + 15));
                    const y = e.clientY + 15;
                    tooltip.style.left = x + 'px';
                    tooltip.style.top = y + 'px';
                    
                    requestAnimationFrame(() => tooltip.style.opacity = '1');
                }
            }, lineHoverDelay);
        };

        const hideBlame = (e) => {
            clearTimeout(hoverTimeout);
            const el = e.currentTarget;
            el.classList.remove('hover-focused');
            const alert = el.closest('.markdown-alert');
            if (alert) alert.classList.remove('hover-focused');

            if (tooltip) {
                tooltip.style.opacity = '0';
                tooltipTimeout = setTimeout(() => {
                    tooltip.style.display = 'none';
                }, 150);
            }
        };

        const attachBlameEvents = () => {
             document.querySelectorAll('[data-line]').forEach(el => {
                 el.removeEventListener('mouseenter', showBlame);
                 el.addEventListener('mouseenter', showBlame);
                 el.removeEventListener('mouseleave', hideBlame);
                 el.addEventListener('mouseleave', hideBlame);
             });
        };

        const originalCollectChanges = collectChanges;
        collectChanges = () => {
            originalCollectChanges();
            attachBlameEvents();
        };
    `;

  return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; connect-src 'none'; form-action 'none'; style-src-elem ${cspSource} 'unsafe-inline'; style-src-attr 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src ${cspSource} https: data:; font-src ${cspSource};">
    <title>${escapeHtml(t("Markdown Diff"))}</title>
    <!-- KaTeX CSS (inlined with absolute font URIs for webview compatibility) -->
    <style nonce="${nonce}">${katexCssInline.replace(/<\s*\/\s*style/gi, "\\3c /style")}</style>
    <!-- Highlight.js CSS -->
    <link id="hljs-light-theme" rel="stylesheet" href="${hljsLightCssUri}" media="(prefers-color-scheme: light)">
    <link id="hljs-dark-theme" rel="stylesheet" href="${hljsDarkCssUri}" media="(prefers-color-scheme: dark)">
    <!-- Mermaid JS -->
    <script nonce="${nonce}" src="${mermaidJsUri}"></script>
    <!-- Marp CSS -->
    ${marpCss ? `<style nonce="${nonce}">${marpCss.replace(/<\s*\/\s*style/gi, "\\3c /style")}</style>` : ""}
    <!-- Marp JS -->
    ${marpJs ? `<script nonce="${nonce}">${marpJs.replace(/<\s*\/\s*script/gi, "<\\/script")}</script>` : ""}
    <style nonce="${nonce}">
        :root { /* VRT_THEME_VARS */ }
        html, body {
            height: 100%;
            overflow: hidden;
            width: 100%;
        }
        body { 
            font-family: var(--vscode-font-family); 
            padding: 0; 
            margin: 0;
            background-color: var(--markdown-surface-background);
            color: var(--markdown-foreground);
            display: flex;
            flex-direction: column;
          --markdown-surface-background: var(--vscode-editor-background, #1e1e1e);
          --markdown-raised-background: var(--vscode-editorWidget-background, #252526);
          --markdown-foreground: var(--vscode-foreground, var(--vscode-editor-foreground, #d4d4d4));
          --markdown-base-font-size: 14px;
          --markdown-base-line-height: 1.6;
          --markdown-code-font-size: 13px;
          --markdown-h1-size: 27px;
          --markdown-h2-size: 20px;
          --markdown-h3-size: 17px;
          --markdown-h4-size: 15px;
          --markdown-h5-size: 14px;
          --markdown-h6-size: 12px;
          --markdown-block-spacing: 0.6em;
        }
        /* Toolbar */
        .toolbar {
            display: flex;
            align-items: center;
            padding: 5px 10px;
          background-color: var(--markdown-surface-background);
          color: var(--markdown-foreground);
            border-bottom: 1px solid var(--vscode-panel-border);
            flex-shrink: 0;
            gap: 10px;
            position: relative;
            z-index: 3000;
        }
        .btn {
            background: none;
            border: 1px solid var(--vscode-button-secondaryBorder);
            color: var(--vscode-button-secondaryForeground);
            background-color: var(--vscode-button-secondaryBackground);
            padding: 3px 10px;
            cursor: pointer;
            font-family: var(--vscode-font-family);
            font-size: 12px;
            border-radius: 2px;
        }
        .btn:hover {
            background-color: var(--vscode-button-secondaryHoverBackground);
        }

        .header {
          display: grid;
          grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
          gap: 0;
            height: 30px;
            flex-shrink: 0;
            border-bottom: 1px solid var(--vscode-panel-border);
          background-color: var(--markdown-surface-background);
        }
        .header-item {
          min-width: 0;
            padding: 5px 10px;
            font-weight: bold;
            display: flex;
            align-items: center;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
          background-color: var(--markdown-surface-background);
          color: var(--markdown-foreground);
        }
        .header-item + .header-item {
          border-left: 1px solid var(--vscode-panel-border);
        }
        .container {
          display: grid;
          grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
          grid-template-rows: minmax(0, 1fr);
          gap: 0;
            flex: 1;
            min-height: 0;
            overflow: hidden;
            width: 100%;
          background-color: var(--markdown-surface-background);
        }
        .pane {
            min-width: 0;
            min-height: 0;
            height: 100%;
            max-height: 100%;
            align-self: stretch;
            overflow-y: scroll;
            overflow-x: auto;
            scrollbar-gutter: stable both-edges;
            padding: 0; /* Removed padding to fix sticky breadcrumbs */
            box-sizing: border-box;
            position: relative; /* Ensure offsetTop is relative to pane */
            background-color: var(--markdown-surface-background);
            color: var(--markdown-foreground);
            font-weight: normal;
            font-size: var(--markdown-base-font-size);
            line-height: var(--markdown-base-line-height);
        }

        .pane-content {
            padding: 20px 30px 20px 20px; /* Moved padding here */
            box-sizing: border-box;
            min-height: 100%;
        }
        .pane + .pane {
          border-left: 1px solid var(--vscode-panel-border);
        }
        .pane-content {
          position: relative;
          color: inherit;
          padding: 10px 20px;
          box-sizing: border-box;
          min-height: 100%;
        }
        body.show-gutter-markers .pane-content {
          padding-left: 24px; /* Room for markers only when enabled */
        }
        .pane-content > :first-child {
          margin-top: 0;
        }
        .pane-content > :last-child {
          margin-bottom: 0;
        }
        
        /* Inline Mode Styles */
        body.inline-mode .container {
          display: flex;
            flex-direction: column;
          gap: 0;
          background-color: transparent;
        }
        body.inline-mode #left-pane {
            display: none !important;
        }
        body.inline-mode #right-pane {
          flex: 1 1 auto;
            width: 100%;
            max-width: 100%;
        }
        body.inline-mode .header {
            display: none !important; /* Hide Original/Modified header in inline */
        }
        
        /* Inline Mode Coloring: Show BOTH del and ins in the right pane */
        body.inline-mode #right-pane del {
            display: inline; /* Make visible */
            background-color: rgba(248, 113, 113, 0.2); 
            text-decoration: line-through; /* Strikethrough for inline del */
            border-bottom: 1px solid #ef4444;
            color: inherit;
            opacity: 0.8;
        }
        /* Explicitly style ins in inline mode to match right-pane ins style */
        body.inline-mode #right-pane ins {
            background-color: rgba(74, 222, 128, 0.2); 
            text-decoration: none; 
            border-bottom: 1px solid #22c55e;
            color: inherit;
        }

        /* Ensure block elements inside diff tags don't hide the diff background */
        body.inline-mode #right-pane :is(ins, del) :is(table, tr, th, td, h1, h2, h3, h4, h5, h6, section) {
            background-color: transparent !important;
        }

        body.show-gutter-markers .pane-content > :is(ins, del, *:has(ins), *:has(del)):not(.marp),
        /* Support Marp slides even when only inner content changed OR slide is whole ins/del */
        body.show-gutter-markers.marp-mode .marp-slide-wrapper:is(ins, del, *:has(ins, del, .fm-changed)),
        /* Marp-mode gutter markers: Attached to wrappers */
        body.show-gutter-markers.marp-mode :is(ins:has(> .marp-slide-wrapper), del:has(> .marp-slide-wrapper)) {
            position: relative;
        }
        body.show-gutter-markers .pane-content > :is(ins, del, *:has(ins), *:has(del)):not(.marp)::after,
        /* Support Marp slides */
        body.show-gutter-markers.marp-mode .marp-slide-wrapper:is(ins, del, *:has(ins, del, .fm-changed))::after,
        body.show-gutter-markers.marp-mode :is(ins:has(> .marp-slide-wrapper), del:has(> .marp-slide-wrapper))::after {
            content: "";
            position: absolute;
            left: -16px !important; /* Position in the gutter padding */
            top: 0;
            bottom: 0;
            width: 3px !important;
            border-radius: 0 2px 2px 0;
            z-index: 1000 !important;
            display: none; /* Hidden by default, enabled per-pane */
        }

        /* Pane Isolation: Strictly enforce one color per pane */
        
        /* 1. Left Pane: RED ONLY. Hide anything that doesn't have a deletion. */
        body.show-gutter-markers:not(.inline-mode) #left-pane .pane-content > ::after {
            display: none !important; /* Hide all markers in left pane by default */
        }
        body.show-gutter-markers:not(.inline-mode) #left-pane .pane-content > :is(del, *:has(del)):not(.marp)::after,
        body.show-gutter-markers:not(.inline-mode).marp-mode #left-pane .marp-slide-wrapper:is(del, *:has(del))::after,
        body.show-gutter-markers:not(.inline-mode).marp-mode #left-pane del:has(> .marp-slide-wrapper)::after {
            display: block !important;
            background-color: #ef4444 !important; /* Strictly Red */
        }

        /* 2. Right Pane: GREEN ONLY. Hide anything that doesn't have an insertion. */
        body.show-gutter-markers:not(.inline-mode) #right-pane .pane-content > ::after {
            display: none !important; /* Hide all markers in right pane by default */
        }
        body.show-gutter-markers:not(.inline-mode) #right-pane .pane-content > :is(ins, *:has(ins)):not(.marp)::after,
        body.show-gutter-markers:not(.inline-mode).marp-mode #right-pane .marp-slide-wrapper:is(ins, *:has(ins, .fm-changed))::after,
        body.show-gutter-markers:not(.inline-mode).marp-mode #right-pane ins:has(> .marp-slide-wrapper)::after {
            display: block !important;
            background-color: #22c55e !important; /* Strictly Green */
        }

        /* 3. Inline Mode: Standard logic */
        body.show-gutter-markers.inline-mode .pane-content > :is(ins, *:has(ins):not(:has(del))):not(.marp)::after,
        body.show-gutter-markers.inline-mode.marp-mode :is(ins, .marp-slide-wrapper):has(ins):not(:has(del))::after {
            display: block !important;
            background-color: #22c55e !important;
        }
        body.show-gutter-markers.inline-mode .pane-content > :is(del, *:has(del):not(:has(ins))):not(.marp)::after,
        body.show-gutter-markers.inline-mode.marp-mode :is(del, .marp-slide-wrapper):has(del):not(:has(ins))::after {
            display: block !important;
            background-color: #ef4444 !important;
        }
        body.show-gutter-markers.inline-mode .pane-content > *:not(.marp):has(ins):has(del)::after,
        body.show-gutter-markers.inline-mode.marp-mode :is(ins, .marp-slide-wrapper):has(ins):has(del)::after {
            display: block !important;
            background-color: #3794ff !important;
        }
        
        /* Overview Ruler */
        .overview-ruler {
            position: fixed;
          top: 0;
          height: 0;
            width: 4px;
          background: transparent;
            z-index: 100;
            pointer-events: auto;
            cursor: pointer;
        }
        .overview-marker {
            position: absolute;
            left: 0;
            width: 4px;
            right: auto;
            height: 3px;
            min-height: 2px;
            border-radius: 999px;
            z-index: 101;
            pointer-events: none;
        }
        .overview-marker.ins { background-color: rgba(34, 197, 94, 0.8); }
        .overview-marker.del { background-color: rgba(239, 68, 68, 0.8); }
        .overview-marker.mod { background-color: rgba(55, 148, 255, 0.8); }
        
        /* Scrollbar Styling */
        ::-webkit-scrollbar { width: 10px; height: 10px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb { background: var(--vscode-scrollbarSlider-background); }
        ::-webkit-scrollbar-thumb:hover { background: var(--vscode-scrollbarSlider-hoverBackground); }
        ::-webkit-scrollbar-thumb:active { background: var(--vscode-scrollbarSlider-activeBackground); }
        
        /* Markdown Styles */
        p,
        ul,
        ol,
        dl,
        blockquote,
        pre,
        .code-block-wrapper,
        .table-block-wrapper,
        .table-scroll,
        hr,
        .markdown-alert,
        .katex-block,
        .footnotes {
          margin-top: 0;
          margin-bottom: var(--markdown-block-spacing);
        }
        p {
          font-weight: 400;
        }
        ul,
        ol {
          padding-left: 1.75em;
        }
        ul {
          list-style-type: disc;
        }
        ol {
          list-style-type: decimal;
        }
        ul,
        ol,
        li {
          font-weight: 400;
        }
        li::marker {
          font-weight: 400;
          color: inherit;
        }
        li + li {
          margin-top: 0.15em;
        }
        li, dt, dd {
          overflow-wrap: break-word;
          word-wrap: break-word;
        }
        li > p {
          margin-top: 0.2em;
          margin-bottom: 0.2em;
        }
        dt {
          font-weight: 600;
        }
        dd {
          margin-left: 1.5em;
        }
        code {
          font-family: var(--vscode-editor-font-family);
          font-size: var(--markdown-code-font-size);
          overflow-wrap: break-word;
          background-color: var(--vscode-textCodeBlock-background, var(--markdown-raised-background));
          padding: 0.15em 0.35em;
          border-radius: 3px;
        }
        pre code {
          font-size: inherit;
          overflow-wrap: normal;
          background-color: transparent;
          padding: 0;
          border-radius: 0;
        }
        /* Wrapper around <pre> code blocks to avoid the gutter marker being clipped
           by pre's overflow-x: auto scroll container. The wrapper stays overflow:
           visible so the ::after gutter bar can appear in the left gutter padding. */
        .code-block-wrapper {
            position: relative;
            overflow: visible;
            margin-bottom: var(--markdown-block-spacing);
        }
        .code-block-wrapper pre {
            margin-bottom: 0;
        }
        pre {
            background-color: var(--vscode-textCodeBlock-background, var(--markdown-raised-background));
            padding: 8px 10px;
            font-size: var(--markdown-code-font-size);
            line-height: 1.5;
            overflow-x: auto;
            width: 100%;
            max-width: 100%;
            min-width: 0;
            box-sizing: border-box;
            border: 1px solid var(--vscode-panel-border);
            border-radius: 4px;
        }
        blockquote {
            padding: 0 16px;
            margin: 0 0 var(--markdown-block-spacing) 0;
            border-left: 0.25em solid var(--vscode-textBlockQuote-border);
            color: var(--vscode-textBlockQuote-foreground);
            background-color: transparent;
        }

        /* Ensure alerts don't inherit or double-up on blockquote borders */
        .markdown-alert {
            border-left: 0.25em solid;
            padding: 8px 16px;
            margin-bottom: 16px;
            background-color: var(--markdown-raised-background);
        }
        /* Guard against double vertical bars if alerts become nested during diffing */
        .markdown-alert .markdown-alert {
            border-left: none !important;
            padding-left: 0 !important;
            margin-bottom: 0 !important;
            background-color: transparent !important;
        }

        .katex-block {
          background-color: var(--vscode-textCodeBlock-background, var(--markdown-raised-background));
          padding: 8px 10px;
          overflow-x: auto;
          overflow-y: hidden;
          width: 100%;
          max-width: 100%;
          min-width: 0;
          box-sizing: border-box;
          border: 1px solid var(--vscode-panel-border);
          border-radius: 4px;
        }
        .katex-block .katex-display {
          margin: 0;
          min-width: max-content;
          padding: 0.15em 0;
        }
        .katex-block .katex {
          max-width: none;
        }
        h1, h2, h3, h4, h5, h6 {
          overflow-wrap: break-word;
          display: block;
          width: auto;
          max-width: 100%;
          box-sizing: border-box;
          line-height: 1.3;
          font-weight: 600;
          margin-top: 1em;
          margin-bottom: 0.3em;
          color: var(--markdown-foreground);
        }
        .heading-prefix {
          display: inline-block;
          white-space: nowrap;
          vertical-align: baseline;
        }
        h1, h2 {
          padding-bottom: 0.25em;
          border-bottom: 1px solid var(--vscode-panel-border);
        }
        h1 { font-size: var(--markdown-h1-size); }
        h2 { font-size: var(--markdown-h2-size); }
        h3 { font-size: var(--markdown-h3-size); }
        h4 { font-size: var(--markdown-h4-size); }
        h5 { font-size: var(--markdown-h5-size); }
        h6 {
          font-size: var(--markdown-h6-size);
          color: var(--vscode-descriptionForeground);
        }
        /* Breadcrumbs */
        .breadcrumbs-bar {
            position: sticky;
            top: 0;
            z-index: 3000;
            background-color: var(--markdown-surface-background);
            /* Slightly more opaque for readability when sticky */
            border-bottom: 1px solid var(--vscode-panel-border);
            padding: 4px 12px;
            font-size: 11px;
            display: none !important;
            align-items: center;
            gap: 4px;
            color: var(--vscode-breadcrumb-foreground);
            min-height: 22px;
            overflow: hidden;
            white-space: nowrap;
            user-select: none;
        }
        .breadcrumb-item {
            cursor: pointer;
            padding: 2px 4px;
            border-radius: 3px;
            transition: background-color 0.1s;
        }
        .breadcrumb-item:hover {
            background-color: var(--vscode-toolbar-hoverBackground);
            color: var(--vscode-breadcrumb-focusForeground);
        }
        .breadcrumb-separator {
            opacity: 0.5;
            font-weight: normal;
        }

        /* Obsidian Styles */
        .obsidian-tag {
            background-color: var(--vscode-badge-background);
            color: var(--vscode-badge-foreground);
            padding: 1px 6px;
            border-radius: 10px;
            font-size: 0.85em;
            cursor: pointer;
            display: inline-block;
            margin: 0 2px;
            transition: filter 0.1s;
        }
        .obsidian-tag:hover {
            filter: brightness(1.2);
        }
        
        .obsidian-embed {
            border: 1px solid var(--vscode-panel-border);
            border-radius: 4px;
            padding: 8px 12px;
            margin: 0.5em 0;
            background-color: var(--vscode-textCodeBlock-background);
            cursor: pointer;
            display: flex;
            align-items: center;
            gap: 8px;
            transition: border-color 0.1s;
        }
        .obsidian-embed:hover {
            border-color: var(--vscode-focusBorder);
        }
        .obsidian-embed-icon {
            font-size: 1.2em;
        }
        .obsidian-embed-link {
            font-weight: 500;
            color: var(--vscode-textLink-foreground);
        }
        
        mark {
            background-color: rgba(255, 235, 59, 0.4);
            color: inherit;
        }

        /* Remove noisy bottom borders for inline diff markers inside code blocks */
        pre ins,
        pre del {
          border-bottom: none !important;
        }
        img {
          max-width: 100%;
          height: auto;
        }


        p > img:only-child {
          display: block;
        }
        .table-block-wrapper {
            position: relative;
            overflow: visible;
            margin-bottom: var(--markdown-block-spacing);
        }
        .table-scroll {
          width: 100%;
          max-width: 100%;
          min-width: 0;
          overflow-x: auto;
          overflow-y: hidden;
          box-sizing: border-box;
        }
        table {
          width: max-content;
          min-width: 100%;
          max-width: none;
          border-collapse: collapse;
          line-height: 1.5;
          background-color: var(--vscode-editor-background);
          margin-bottom: 0;
        }
        th,
        td {
          border: 1px solid var(--vscode-panel-border);
          padding: 0.5em 0.75em;
          text-align: left;
          vertical-align: top;
          line-height: 1.5;
        }
        th {
          font-weight: 600;
          background-color: var(--vscode-textBlockQuote-background);
        }
        tbody tr:nth-child(even) {
          background-color: rgba(127, 127, 127, 0.08);
        }
        caption {
          caption-side: top;
          margin-bottom: 0.5em;
          text-align: left;
          font-weight: 600;
        }
        hr {
          border: none;
          border-top: 1px solid var(--vscode-panel-border);
          margin: 1em 0;
        }
        .toolbar-status {
          margin-left: auto;
          font-size: 11px;
          opacity: 0.7;
        }

        /* Split View Coloring Strategy (Default) */
        /* Left Pane (Original): Hide insertions, show deletions in Red */
        body:not(.inline-mode) #left-pane ins { display: none !important; }
        body:not(.inline-mode) #left-pane del { 
            background-color: rgba(248, 113, 113, 0.2); 
            text-decoration: none; 
            border-bottom: 1px solid #ef4444;
            color: inherit;
        }
        body:not(.inline-mode) #left-pane h1 del,
        body:not(.inline-mode) #left-pane h2 del,
        body:not(.inline-mode) #left-pane h3 del,
        body:not(.inline-mode) #left-pane h4 del,
        body:not(.inline-mode) #left-pane h5 del,
        body:not(.inline-mode) #left-pane h6 del,
        body:not(.inline-mode) #left-pane del.diff-block {
            border-bottom: none;
        }

        /* Right Pane (Modified): Hide deletions, show insertions in Green */
        body:not(.inline-mode) #right-pane del { display: none !important; }
        body:not(.inline-mode) #right-pane ins {
            background-color: rgba(34, 197, 94, 0.25); 
            text-decoration: none; 
            border-bottom: 1px solid #22c55e;
            color: inherit;
        }

        body:not(.inline-mode) #right-pane h1 ins,
        body:not(.inline-mode) #right-pane h2 ins,
        body:not(.inline-mode) #right-pane h3 ins,
        body:not(.inline-mode) #right-pane h4 ins,
        body:not(.inline-mode) #right-pane h5 ins,
        body:not(.inline-mode) #right-pane h6 ins {
            border-bottom: none;
        }

        /* Full Document Diff Styling (for comparisons with empty files) */
        ins.diffins, del.diffdel {
            text-decoration: none;
            color: inherit;
        }
        ins.diffins {
            background-color: rgba(34, 197, 94, 0.25); 
            border-bottom: 1px solid #22c55e;
        }

        ins.diffins a, 
        ins.diffins p, 
        ins.diffins li, 
        ins.diffins td,
        ins.diffins th,
        ins.diffins table,
        ins.diffins h1,
        ins.diffins h2,
        ins.diffins h3,
        ins.diffins h4,
        ins.diffins h5,
        ins.diffins h6,
        del.diffdel a,
        del.diffdel p,
        del.diffdel li,
        del.diffdel td,
        del.diffdel th,
        del.diffdel table,
        del.diffdel h1,
        del.diffdel h2,
        del.diffdel h3,
        del.diffdel h4,
        del.diffdel h5,
        del.diffdel h6 {
            background-color: transparent !important;
        }



        del.diffdel {
            background-color: rgba(248, 113, 113, 0.2); 
            border-bottom: 1px solid #ef4444;
        }
        del.diffdel a,
        del.diffdel p,
        del.diffdel li,
        del.diffdel td {
            background-color: transparent !important;
        }



        ins:has(.markdown-alert), del:has(.markdown-alert),
        ins:has(.footnote-item), del:has(.footnote-item),
        ins:has(li), del:has(li),
        ins:has(pre), del:has(pre),
        ins:has(.code-block-wrapper), del:has(.code-block-wrapper),
        ins:has(table), del:has(table),
        ins:has(h1), del:has(h1),
        ins:has(h2), del:has(h2),
        ins:has(h3), del:has(h3),
        ins:has(h4), del:has(h4),
        ins:has(h5), del:has(h5),
        ins:has(h6), del:has(h6) {
            display: block;
            text-decoration: none;
            border: none !important;
            padding: 0 !important;
            margin: 0 !important;
            margin-bottom: var(--markdown-block-spacing);
        }

        #left-pane del:has(.mermaid),
        #right-pane ins:has(.mermaid) {
            background-color: transparent !important;
        }

        /* Optimization for Marp slides: Do not force display: block or add margins, 
           as it breaks the precise SVG/Flexbox positioning of slide content. */
        .marp-mode :is(ins, del) :is(li, p, h1, h2, h3, h4, h5, h6) {
            margin-bottom: 0 !important;
        }
        .marp-mode :is(ins, del) {
            margin: 0 !important;
            padding: 0 !important;
            border-bottom: none !important; /* Marp layout handles highlights better without borders */
        }


        /* Container Borders for Block Diffs (Alerts, Code, Mermaid) */
        :is(.markdown-alert, .mermaid, pre, .code-block-wrapper):is(:has(ins), :has(del), .diffins, .diffdel),
        :is(ins, del, .diffins, .diffdel) > :is(.markdown-alert, .mermaid, pre, .code-block-wrapper) {
            position: relative;
        }

        /* Opaque blocks get a full border if they contain or are part of a diff */
        /* NOTE: pre (code blocks) have granular line-level diffs, so we do NOT apply a
           monochrome full border when ins/del are present inside — the inline markers
           already convey the change. A border is only applied when the WHOLE block is
           new/deleted (i.e. the pre itself is wrapped in ins/del, handled elsewhere). */
        .mermaid:is(:has(ins), :has(.diffins)),
        :is(ins, .diffins) > .mermaid {
            border: 1px solid rgba(34, 197, 94, 0.6);
        }
        .mermaid:is(:has(del), :has(.diffdel)),
        :is(del, .diffdel) > .mermaid {
            border: 1px solid rgba(239, 68, 68, 0.6);
        }

        /* Alerts keep their characteristic semantic left bar colors (Note:Blue, Warning:Yellow, etc.) */


        /* Math Block (KaTeX) Specifics: Keep it clean and transparent by default */
        .katex-block, .katex-display, .katex-display :not(ins, del, ins *, del *) {
            background-color: transparent !important;
        }


        /* EXCEPT for granular diffs inside the math! */
        .katex del.diffmod, .katex del.diffdel {
            background-color: rgba(239, 68, 68, 0.35) !important;
            display: inline-block !important;
        }
        .katex ins.diffmod, .katex ins.diffins {
            background-color: rgba(34, 197, 94, 0.35) !important;
            display: inline-block !important;
        }

        /* Ensure pane isolation for granular math diffs since they use !important */
        body:not(.inline-mode) #left-pane .katex ins.diffmod,
        body:not(.inline-mode) #left-pane .katex ins.diffins,
        body:not(.inline-mode) #left-pane .katex ins {
            display: none !important;
        }

        body:not(.inline-mode) #right-pane .katex del.diffmod,
        body:not(.inline-mode) #right-pane .katex del.diffdel,
        body:not(.inline-mode) #right-pane .katex del {
            display: none !important;
        }

        /* Refactored tints using background gradients to avoid pseudo-element conflicts */
        .mermaid:is(:has(ins), :has(.diffins)),
        :is(ins, .diffins) > .mermaid,
        :is(ins, .diffins) > .markdown-alert {
           background-image: linear-gradient(rgba(34, 197, 94, 0.1), rgba(34, 197, 94, 0.1));
           position: relative;
        }

        .mermaid:is(:has(del), :has(.diffdel)),
        :is(del, .diffdel) > .mermaid,
        :is(del, .diffdel) > .markdown-alert {
           background-image: linear-gradient(rgba(239, 68, 68, 0.1), rgba(239, 68, 68, 0.1));
           position: relative;
        }

        /* Remove the background overlays (::after) by default, enabled only for diffs */
        .markdown-alert::after, .mermaid::after, pre::after {
            display: none;
        }

        /* Granular line-level diff highlights inside code blocks */
        pre ins {
            background-color: rgba(74, 222, 128, 0.25);
            display: inline;
            text-decoration: none;
        }
        pre del {
            background-color: rgba(248, 113, 113, 0.25);
            display: inline;
            text-decoration: none;
        }

        /* Ensure text inside highlighted blocks is also transparency-friendly (if any parent still has bg) */
        :is(p, h1, h2, h3, h4, h5, h6, li, td):is(ins, .diffins, del, .diffdel) * {
            background-color: transparent !important;
        }





        ins:has(> h1, > h2, > h3, > h4, > h5, > h6, > p, > img, > table, > .table-block-wrapper, > .table-scroll, > ul, > ol, > dl, > li, > blockquote, > div, > pre, > hr, > section, > details, > summary, > figure),
        del:has(> h1, > h2, > h3, > h4, > h5, > h6, > p, > img, > table, > .table-block-wrapper, > .table-scroll, > ul, > ol, > dl, > li, > blockquote, > div, > pre, > hr, > section, > details, > summary, > figure) {
            display: block;
          width: fit-content;
          max-width: 100%;
        }

        /* Ensure math blocks and horizontal rules in diffs are always full-width */
        :is(ins, del):has(> .katex-block),
        :is(ins, del):has(> .katex-display),
        :is(ins, del):has(> hr) {
            width: 100%;
        }


        /* Table Column Hiding */
        #left-pane .diff-col-ins {
            display: none !important;
        }
        #right-pane .diff-col-del {
            display: none !important;
        }

        /* Task Lists */
        .contains-task-list {
            list-style-type: none;
            padding-left: 2em; 
        }
        .task-list-item {
            position: relative;
        }
        .task-list-item p {
            display: inline;
            margin: 0;
        }
        .task-list-item-checkbox {
            margin: 0 0.2em 0.25em -1.6em;
            vertical-align: middle;
        }

        /* Checkbox Diffs (All Modes) */
        del .task-list-item-checkbox {
            box-shadow: 0 0 0 2px rgba(239, 68, 68, 0.8);
            border-radius: 2px;
        }
        
        ins .task-list-item-checkbox {
            box-shadow: 0 0 0 2px rgba(34, 197, 94, 0.8);
            border-radius: 2px;
        }

        /* Inline Mode Checkbox Specifics */
        body.inline-mode #right-pane del .task-list-item-checkbox {
            opacity: 0.5;
        }
        
        body.inline-mode #right-pane del + ins .task-list-item-checkbox {
          margin-left: 0.2em; /* only reset when an inserted checkbox follows a deleted one in the same item */
        }

        /* Block-Level Diffs (Tables, Lists, Blockquotes) */
        /* htmldiff uses .diffdel/.diffins for pure adds/removes, and .diffmod for "modified"
           blocks. All three should receive block-level styling when combined with .diff-block. */
        del.diffdel.diff-block, del.diffmod.diff-block,
        ins.diffins.diff-block, ins.diffmod.diff-block {
            display: block;
            border: 1px solid;
            border-radius: 4px;
            padding: 8px 10px;
            margin: 0.5em 0;
          width: 100%;
          max-width: 100%;
          min-width: 0;
            box-sizing: border-box;
        }
        del.diffdel.diff-block, del.diffmod.diff-block {
            background-color: rgba(248, 113, 113, 0.2); 
            border-color: rgba(239, 68, 68, 0.6);
        }
        ins.diffins.diff-block, ins.diffmod.diff-block {
            background-color: rgba(74, 222, 128, 0.2); 
            border-color: rgba(34, 197, 94, 0.6);
        }
        :is(del.diffdel.diff-block, del.diffmod.diff-block, ins.diffins.diff-block, ins.diffmod.diff-block):has(> pre) {
          padding: 0;
        }
        :is(del.diffdel.diff-block, del.diffmod.diff-block, ins.diffins.diff-block, ins.diffmod.diff-block):has(> pre) > pre {
          margin: 0;
          border: none;
          border-radius: 3px;
          background-color: transparent;
        }
        :is(del.diffdel.diff-block, del.diffmod.diff-block, ins.diffins.diff-block, ins.diffmod.diff-block):has(> .katex-block) {
          padding: 0;
        }
        :is(del.diffdel.diff-block, del.diffmod.diff-block, ins.diffins.diff-block, ins.diffmod.diff-block):has(> .katex-block) > .katex-block {
          margin: 0;
          border: none;
          border-radius: 3px;
          background-color: transparent;
        }
        body.inline-mode #right-pane :is(del.diffdel.diff-block, del.diffmod.diff-block, ins.diffins.diff-block, ins.diffmod.diff-block) {
          display: block;
          text-decoration: none;
          border-bottom: none;
          opacity: 1;
        }
        body.inline-mode #right-pane :is(del.diffdel.diff-block, del.diffmod.diff-block, ins.diffins.diff-block, ins.diffmod.diff-block) > :first-child {
          margin-top: 0;
        }
        body.inline-mode #right-pane :is(del.diffdel.diff-block, del.diffmod.diff-block, ins.diffins.diff-block, ins.diffmod.diff-block) > :last-child {
          margin-bottom: 0;
        }

        /* Let the red/green tint of a diff-block container show through table cells.
           table, th, and striped rows have opaque background colors that would otherwise
           completely cover the parent del/ins background. */
        :is(del.diffdel, del.diffmod, ins.diffins, ins.diffmod).diff-block table,
        :is(del.diffdel, del.diffmod, ins.diffins, ins.diffmod).diff-block th,
        :is(del.diffdel, del.diffmod, ins.diffins, ins.diffmod).diff-block tbody tr {
            background-color: transparent !important;
        }

        /* Structural list-container swaps (ol <-> ul) should highlight marker changes,
           not make unchanged list text look deleted/inserted. */
        del.diff-list-container-change,
        ins.diff-list-container-change {
          background-color: transparent !important;
          border: none !important;
          text-decoration: none !important;
          color: inherit !important;
          opacity: 1 !important;
          padding: 0 !important;
        }
        del.diff-list-container-change > ol,
        del.diff-list-container-change > ul,
        del.diff-list-container-change > dl,
        ins.diff-list-container-change > ol,
        ins.diff-list-container-change > ul,
        ins.diff-list-container-change > dl {
          margin-top: 0;
          margin-bottom: 0;
          background-color: transparent;
          color: inherit;
          box-sizing: border-box;
          padding-top: 0.15em;
          padding-bottom: 0.15em;
        }
        del.diff-list-container-change > ol,
        del.diff-list-container-change > ul,
        ins.diff-list-container-change > ol,
        ins.diff-list-container-change > ul {
          padding-left: calc(1.75em - 3px + 0.55em);
        }
        del.diff-list-container-change > dl,
        ins.diff-list-container-change > dl {
          padding-left: 0.85em;
        }
        del.diff-list-container-change li,
        del.diff-list-container-change li > p,
        del.diff-list-container-change dt,
        del.diff-list-container-change dd,
        ins.diff-list-container-change li,
        ins.diff-list-container-change li > p,
        ins.diff-list-container-change dt,
        ins.diff-list-container-change dd {
          color: inherit;
          background-color: transparent;
          text-decoration: none;
        }
        del.diff-list-container-change li::marker,
        ins.diff-list-container-change li::marker {
          font-weight: 600;
        }
        body:not(.inline-mode) #left-pane del.diff-list-container-change > ol,
        body:not(.inline-mode) #left-pane del.diff-list-container-change > ul,
        body:not(.inline-mode) #left-pane del.diff-list-container-change > dl,
        body.inline-mode #right-pane del.diff-list-container-change > ol,
        body.inline-mode #right-pane del.diff-list-container-change > ul,
        body.inline-mode #right-pane del.diff-list-container-change > dl {
          border-left: 3px solid rgba(239, 68, 68, 0.65);
        }
        body:not(.inline-mode) #right-pane ins.diff-list-container-change > ol,
        body:not(.inline-mode) #right-pane ins.diff-list-container-change > ul,
        body:not(.inline-mode) #right-pane ins.diff-list-container-change > dl,
        body.inline-mode #right-pane ins.diff-list-container-change > ol,
        body.inline-mode #right-pane ins.diff-list-container-change > ul,
        body.inline-mode #right-pane ins.diff-list-container-change > dl {
          border-left: 3px solid rgba(34, 197, 94, 0.65);
        }
        body:not(.inline-mode) #left-pane del.diff-list-container-change li::marker,
        body.inline-mode #right-pane del.diff-list-container-change li::marker {
          color: #ef4444;
        }
        body:not(.inline-mode) #right-pane ins.diff-list-container-change li::marker,
        body.inline-mode #right-pane ins.diff-list-container-change li::marker {
          color: #22c55e;
        }

        /* Ghost Element Hiding */
        .ghost-hidden { display: none !important; }
        /* CSS safety net: hide ghost list-item bullets added by markGhostListItems() */
        body:not(.inline-mode) #left-pane  li[data-all-inserted],
        body:not(.inline-mode) #right-pane li[data-all-deleted]  { display: none !important; }

        /* Ensure block insertions/deletions in lists have single, clean highlight colors without nested underline/double tint */
        li[data-all-inserted] {
            background-color: rgba(74, 222, 128, 0.2) !important;
            border-radius: 4px;
            max-width: 100%;
        }
        li[data-all-deleted] {
            background-color: rgba(248, 113, 113, 0.2) !important;
            border-radius: 4px;
            max-width: 100%;
        }
        #right-pane li[data-all-inserted] ins,
        li[data-all-inserted] :is(ins, ins.diffins, ins.diffmod) {
            background-color: transparent !important;
            border-bottom: none !important;
            text-decoration: none !important;
        }
        #left-pane li[data-all-deleted] del,
        #right-pane li[data-all-deleted] del,
        li[data-all-deleted] :is(del, del.diffdel, del.diffmod) {
            background-color: transparent !important;
            border-bottom: none !important;
            text-decoration: none !important;
        }

        /* Folded Region Styles */
        .folded-region {
            display: none;
        }
        .fold-placeholder {
            background-color: var(--vscode-editor-inactiveSelectionBackground);
            color: var(--vscode-descriptionForeground);
            padding: 5px 10px;
            margin: 5px 0;
            cursor: pointer;
            text-align: center;
            font-size: 11px;
            border-radius: 4px;
            user-select: none;
            list-style: none;
        }
        .fold-placeholder:hover {
            background-color: var(--vscode-editor-selectionBackground);
        }

        /* Frontmatter Diff */
        .frontmatter-diff {
            margin-bottom: 20px;
            padding: 10px;
            border-bottom: 1px solid var(--vscode-panel-border);
        }
        .frontmatter-diff .table-scroll {
          margin-bottom: 0;
        }
        .frontmatter-diff table {
            width: 100%;
            border-collapse: collapse;
          font-size: 12px;
          line-height: 1.5;
        }
        .frontmatter-diff th, .frontmatter-diff td {
            border: 1px solid var(--vscode-textBlockQuote-border);
            padding: 5px;
            text-align: left;
        }
        .frontmatter-diff th {
            font-weight: bold;
        }
        .frontmatter-diff .fm-old.fm-changed {
            background-color: rgba(248, 113, 113, 0.2);
            color: var(--vscode-editor-foreground);
        }
        .frontmatter-diff .fm-new.fm-changed {
            background-color: rgba(74, 222, 128, 0.2);
            color: var(--vscode-editor-foreground);
        }
        .frontmatter-diff td.selected-change.selected-ins {
            outline: 2px solid rgba(34, 197, 94, 0.8) !important;
            outline-offset: -2px;
            background-color: rgba(34, 197, 94, 0.35) !important;
        }
        .frontmatter-diff td.selected-change.selected-del {
            outline: 2px solid rgba(239, 68, 68, 0.8) !important;
            outline-offset: -2px;
            background-color: rgba(248, 113, 113, 0.3) !important;
        }
        .frontmatter-diff td.selected-change.selected-mod {
            outline: 2px solid rgba(59, 130, 246, 0.75) !important;
            outline-offset: -2px;
        }
        .frontmatter-diff td.selected-change.selected-mod.fm-old {
            background-color: rgba(248, 113, 113, 0.35) !important;
        }
        .frontmatter-diff td.selected-change.selected-mod.fm-new {
            background-color: rgba(74, 222, 128, 0.35) !important;
        }

        /* Split View Frontmatter Strategy */
        /* Left Pane: Hide New, Show Old */
        body:not(.inline-mode) #left-pane .frontmatter-diff .fm-new { display: none; }

        /* Right Pane: Hide Old, Show New */
        body:not(.inline-mode) #right-pane .frontmatter-diff .fm-old { display: none; }
        /* Force color-scheme inside Marp slides to match VS Code webview theme or system preference */
        .vscode-dark .marp .marpit > svg,
        .vscode-dark .marp .marpit > section,
        .vscode-dark .marp section,
        .vscode-dark .marp .marpit > svg > foreignObject > section {
            color-scheme: dark !important;
        }
        .vscode-light .marp .marpit > svg,
        .vscode-light .marp .marpit > section,
        .vscode-light .marp section,
        .vscode-light .marp .marpit > svg > foreignObject > section {
            color-scheme: light !important;
        }
        @media (prefers-color-scheme: dark) {
            .marp .marpit > svg,
            .marp .marpit > section,
            .marp section,
            .marp .marpit > svg > foreignObject > section {
                color-scheme: dark !important;
            }
        }
        @media (prefers-color-scheme: light) {
            .marp .marpit > svg,
            .marp .marpit > section,
            .marp section,
            .marp .marpit > svg > foreignObject > section {
                color-scheme: light !important;
            }
        }

        /* Marp Support */
        .marp:not(.pane), .marpit:not(.pane) {
            overflow: visible !important;
        }
        .marp-slide-wrapper {
            overflow: visible !important;
            position: relative;
        }
        .marp .marpit > svg,
        .marp .marpit > section,
        .marp section {
            width: 100%;
            height: auto;
            aspect-ratio: 16 / 9;
            margin-left: auto !important;
            margin-right: auto !important;
            margin-top: 0 !important;
            margin-bottom: 20px !important;
            box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
            border: 1px solid var(--vscode-panel-border);
            box-sizing: border-box;
            position: relative;
            /* Removed overflow: hidden to allow diff markers to be visible in the gutter */
            overflow: visible !important;
            display: flex;
            flex-direction: column;
            justify-content: center;
            transform-origin: top left;
        }
        
        /* Ensure diff markers work inside slides */
        .marp section ins {
            background-color: rgba(34, 197, 94, 0.2) !important;
            text-decoration: none;
        }
        .marp section del {
            background-color: rgba(239, 68, 68, 0.2) !important;
            text-decoration: line-through;
        }

        /* Adjustments for slides wrapped in blocks (to avoid double margins/borders) */
        ins.diffins.diff-block:has(> .marpit),
        del.diffdel.diff-block:has(> .marpit),
        ins.diffins.diff-block:has(> svg),
        del.diffdel.diff-block:has(> svg),
        ins.diffins.diff-block:has(> section),
        del.diffdel.diff-block:has(> section) {
            margin: 0 !important;
            padding: 0 !important;
            border: none !important;
            background-color: transparent !important;
        }
        
        .marp-mode :is(ins, del).diff-block {
            background-color: transparent !important;
        }

        /* If the whole slide is new/deleted, show the tint on the slide itself */
        /* Use inset box-shadow to ensure visibility over Marp background images */
        ins.diffins:has(> svg) svg,
        ins.diffins:has(> section) section {
            border-color: rgba(34, 197, 94, 0.6) !important;
            background-color: rgba(34, 197, 94, 0.05) !important;
            box-shadow: inset 0 0 0 5000px rgba(34, 197, 94, 0.15) !important;
        }
        del.diffdel:has(> svg) svg,
        del.diffdel:has(> section) section {
            border-color: rgba(239, 68, 68, 0.6) !important;
            background-color: rgba(239, 68, 68, 0.05) !important;
            box-shadow: inset 0 0 0 5000px rgba(239, 68, 68, 0.15) !important;
        }

        /* Active Change Highlighting */
        /* Simplified to avoid heavy rendering */
        /* Active Change Highlighting */
        .selected-change {
            border-radius: 2px;
            position: relative; 
            z-index: 10;
        }

        .selected-change.selected-ins {
          background-color: rgba(34, 197, 94, 0.25) !important;
          box-shadow: 0 0 0 2px rgba(34, 197, 94, 0.8);
        }

        .selected-change.selected-del {
          background-color: rgba(248, 113, 113, 0.2) !important;
          box-shadow: 0 0 0 2px rgba(239, 68, 68, 0.8);
        }

        .selected-change.selected-mod {
            background-color: rgba(59, 130, 246, 0.18) !important;
            box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.75);
        }

        /* Specific High Visibility for Complex Blocks (Code/Mermaid/Math) */
        :is(pre, .code-block-wrapper).selected-change,
        .mermaid.selected-change, 
        .katex-block.selected-change {
            overflow: visible !important;
            display: block; 
        }

        :is(pre, .code-block-wrapper).selected-change.selected-ins,
        .mermaid.selected-change.selected-ins,
        .katex-block.selected-change.selected-ins {
          background-color: rgba(34, 197, 94, 0.25) !important;
          border: 1px solid #22c55e !important;
          box-shadow: 0 0 0 2px rgba(34, 197, 94, 0.8) !important;
        }

        :is(pre, .code-block-wrapper).selected-change.selected-del,
        .mermaid.selected-change.selected-del,
        .katex-block.selected-change.selected-del {
          background-color: rgba(248, 113, 113, 0.2) !important;
          border: 1px solid #ef4444 !important;
          box-shadow: 0 0 0 2px rgba(239, 68, 68, 0.8) !important;
        }

        :is(pre, .code-block-wrapper).selected-change.selected-mod,
        .mermaid.selected-change.selected-mod,
        .katex-block.selected-change.selected-mod {
          background-color: rgba(59, 130, 246, 0.08) !important;
          border: 1px solid rgba(59, 130, 246, 0.9) !important;
          box-shadow: 0 0 0 2px rgba(59, 130, 246, 0.3) !important;
        }

        .code-block-wrapper.selected-change pre {
            background-color: transparent !important;
        }

        /* Image Focus Style (same as Mermaid) */
        .selected-change img {
          border: 1px solid rgba(255, 165, 0, 0.9) !important;
          box-shadow: 0 0 0 2px rgba(255, 165, 0, 0.45) !important;
        }

        .block-editor-overlay {
            position: absolute;
            z-index: 10000;
            background-color: var(--markdown-surface-background);
            border: 1px solid var(--vscode-focusBorder);
            box-shadow: 0 4px 15px rgba(0, 0, 0, 0.5);
            border-radius: 4px;
            display: flex;
            flex-direction: column;
            padding: 8px;
            gap: 8px;
            animation: fadeIn 0.2s ease-out;
        }
        @keyframes fadeIn {
            from { opacity: 0; transform: translateY(-5px); }
            to { opacity: 1; transform: translateY(0); }
        }
        .block-editor-textarea {
            background-color: var(--vscode-editor-background);
            color: var(--vscode-editor-foreground);
            font-family: var(--vscode-editor-font-family);
            font-size: var(--vscode-editor-font-size);
            border: 1px solid var(--vscode-panel-border);
            padding: 8px;
            resize: vertical;
            min-height: 80px;
            width: 100%;
            max-width: 100%;
            min-width: 0;
            box-sizing: border-box;
            outline: none;
        }
        .block-editor-textarea:focus {
            border-color: var(--vscode-focusBorder);
        }
        .block-editor-actions {
            display: flex;
            justify-content: flex-end;
            gap: 8px;
        }
        .block-editor-btn {
            padding: 4px 12px;
            font-size: 12px;
            cursor: pointer;
            border-radius: 2px;
            border: 1px solid transparent;
        }
        .block-editor-save {
            background-color: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
        }
        .block-editor-save:hover {
            background-color: var(--vscode-button-hoverBackground);
        }
        .block-editor-cancel {
            background-color: var(--vscode-button-secondaryBackground);
            color: var(--vscode-button-secondaryForeground);
        }
        .block-editor-cancel:hover {
            background-color: var(--vscode-button-secondaryHoverBackground);
        }

        /* Image Comparison Enhancements */
        .image-diff-block {
            margin: 1em 0;
            margin-bottom: var(--markdown-block-spacing);
            border: 1px solid var(--vscode-panel-border);
            border-radius: 4px;
            overflow: visible;
            box-sizing: border-box;
            background-color: var(--vscode-textCodeBlock-background, var(--markdown-raised-background));
            position: relative;
            z-index: 1500;
            display: flex;
            flex-direction: column;
            width: 100%;
        }
        .image-diff-wrapper {
            position: relative;
            display: flex;
            justify-content: center;
            align-items: center;
            min-height: 100px;
            overflow: hidden;
            border-radius: 3px;
            padding: 20px;
            background-image: 
                linear-gradient(45deg, rgba(128, 128, 128, 0.1) 25%, transparent 25%),
                linear-gradient(-45deg, rgba(128, 128, 128, 0.1) 25%, transparent 25%),
                linear-gradient(45deg, transparent 75%, rgba(128, 128, 128, 0.1) 75%),
                linear-gradient(-45deg, transparent 75%, rgba(128, 128, 128, 0.1) 75%);
            background-size: 20px 20px;
            background-position: 0 0, 0 10px, 10px -10px, -10px 0px;
        }
        .image-diff-wrapper img {
            max-width: 100%;
            height: auto;
            display: block;
            object-fit: contain;
            box-sizing: border-box;
        }
        
        /* Ensure the diff block itself is centered even if wrapped in ins/del */
        ins:has(.image-diff-block), del:has(.image-diff-block) {
            margin-left: auto !important;
            margin-right: auto !important;
            display: block !important;
            width: 100% !important;
        }
        
        /* Diff Coloring for Interactive Blocks - Applied only in Side-by-Side mode */
        .image-diff-block[data-mode="side-by-side"] .diff-image-old img,
        body:not(.inline-mode) #left-pane .image-diff-block .diff-image-old img {
            border: 4px solid rgba(239, 68, 68, 0.6);
            background-color: rgba(239, 68, 68, 0.1);
            padding: 4px;
        }
        .image-diff-block[data-mode="side-by-side"] .diff-image-new img {
            border: 4px solid rgba(34, 197, 94, 0.6);
            background-color: rgba(34, 197, 94, 0.1);
            padding: 4px;
        }
        
        /* Pane-specific hiding for Side-by-Side Mode in Split View */
        /* Only hide the 'other' image if we are in side-by-side mode (or mode not yet set) */
        body:not(.inline-mode) #left-pane .image-diff-block:not([data-mode="swipe"]):not([data-mode="onion-skin"]) .diff-image-new { display: none !important; }
        body:not(.inline-mode) #right-pane .image-diff-block:not([data-mode="swipe"]):not([data-mode="onion-skin"]) .diff-image-old { display: none !important; }
        
        /* Ensure the current side's image is always visible in its pane */
        body:not(.inline-mode) #right-pane .image-diff-block .diff-image-new { display: flex !important; align-items: center; justify-content: center; }
        body:not(.inline-mode) #left-pane .image-diff-block .diff-image-old { display: flex !important; align-items: center; justify-content: center; }
        
        /* UX Refinement: In Split View, Left Pane always shows v1 and hides controls */
        /* Image controls are hidden by default in left pane (always), 
           and hidden by default in right pane until hover. */
        body:not(.inline-mode) #left-pane .image-diff-controls { display: none !important; }
        #right-pane .image-diff-controls,
        body.inline-mode #right-pane .image-diff-controls {
            opacity: 0.6;
            transition: opacity 0.2s ease;
        }
        #right-pane .image-diff-block:hover .image-diff-controls,
        body.inline-mode #right-pane .image-diff-block:hover .image-diff-controls {
            opacity: 1;
        }


        body:not(.inline-mode) #left-pane .image-diff-block .diff-image-old { 
            display: flex !important; 
            align-items: center !important;
            justify-content: center !important;
            opacity: 1 !important; 
            clip-path: none !important; 
            position: static !important; 
            transform: none !important; 
        }
        body:not(.inline-mode) #left-pane .image-diff-wrapper { 
            height: auto !important; 
            display: flex !important; 
            min-height: 100px !important;
        }
        
        /* Reset and display for image comparison containers */
        .image-diff-block .diff-image-old, 
        .image-diff-block .diff-image-new {
            display: flex !important;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            text-align: center;
            flex: 1;
            min-width: 200px;
            background-color: transparent !important;
            border: none !important;
            padding: 0 !important;
            margin: 0 !important;
            text-decoration: none !important;
        }
        
        .diff-image-old::before, .diff-image-new::before {
            display: none !important;
        }

        /* Mode: Onion Skin / Swipe */
        .image-diff-block[data-mode="onion-skin"] .image-diff-wrapper,
        .image-diff-block[data-mode="swipe"] .image-diff-wrapper {
            display: block;
            height: 400px; /* Fallback height for overlay modes */
        }
        
        .image-diff-block[data-mode="onion-skin"] .diff-image-old,
        .image-diff-block[data-mode="onion-skin"] .diff-image-new,
        .image-diff-block[data-mode="swipe"] .diff-image-old,
        .image-diff-block[data-mode="swipe"] .diff-image-new {
            position: absolute;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            margin: 0;
        }
        
        .image-diff-block[data-mode="onion-skin"] .diff-image-new {
            z-index: 10;
        }
        .image-diff-block[data-mode="onion-skin"] .diff-image-old {
            z-index: 5;
        }

        .image-diff-block[data-mode="swipe"] .diff-image-new {
            z-index: 10;
            overflow: hidden;
        }
        .image-diff-block[data-mode="swipe"] .diff-image-old {
            z-index: 5;
        }

        /* Controls UI */
        .image-diff-controls {
            display: flex;
            align-items: center;
            gap: 15px;
            padding: 8px 12px;
            background-color: var(--vscode-editorWidget-background);
            border-bottom: 1px solid var(--vscode-panel-border);
            font-size: 11px;
            user-select: none;
            z-index: 100;
            order: -1; /* Appear at the top */
        }
        /* Light mode adjustment for backdrop */
        body.vscode-light .image-diff-controls {
            background-color: var(--vscode-editorWidget-background);
            border-bottom: 1px solid var(--vscode-panel-border);
        }

        .image-diff-tabs {
            display: flex;
            background-color: var(--vscode-editorWidget-background);
            border-radius: 4px;
            padding: 2px;
            border: 1px solid var(--vscode-panel-border);
        }
        .image-diff-tab {
            padding: 3px 8px;
            cursor: pointer;
            border-radius: 3px;
            color: var(--vscode-descriptionForeground);
        }
        .image-diff-tab:hover {
            color: var(--vscode-foreground);
            background-color: var(--vscode-toolbar-hoverBackground);
        }
        .image-diff-tab.active {
            background-color: var(--vscode-button-secondaryBackground);
            color: var(--vscode-button-secondaryForeground);
        }
        
        .image-diff-slider-container {
            display: none; /* Shown via JS when active */
            align-items: center;
            gap: 8px;
            flex-grow: 1;
        }
        .image-diff-slider {
            flex-grow: 1;
            margin: 0;
            height: 4px;
        }
        .image-diff-label {
            min-width: 30px;
            text-align: right;
            opacity: 0.8;
            font-variant-numeric: tabular-nums;
        }

        .image-diff-divider {
            position: absolute;
            top: 0;
            bottom: 0;
            width: 2px;
            background-color: var(--vscode-button-background);
            z-index: 100;
            pointer-events: none;
            box-shadow: 0 0 8px rgba(0,0,0,0.5);
        }

         /* Complex block styling consolidated above */

        
        /* FIX: Prevent Double Borders (Container + SVG) */
        /* If we are highlighting the container (.mermaid/.katex-block), DO NOT highlight the inner SVG independently */
        ins .mermaid svg, del .mermaid svg,
        ins .katex-block svg, del .katex-block svg,
        .mermaid.selected-change svg, .katex-block.selected-change svg {
            border: none !important;
            background: none !important;
            box-shadow: none !important;
            margin: 0 !important;
        }

        .mermaid {
          background: transparent;
          color: var(--markdown-foreground);
          overflow-x: auto;
        }

        .mermaid svg {
          display: block;
          max-width: 100%;
          height: auto;
          background: transparent;
        }

        /* Ensure node text color from inline style takes precedence over theme foreground */
        .mermaid .node[style*="color"] text,
        .mermaid .node[style*="color"] tspan,
        .mermaid .node[style*="color"] foreignObject *,
        .mermaid g[style*="color"] text,
        .mermaid g[style*="color"] tspan,
        .mermaid g[style*="color"] foreignObject * {
          fill: inherit !important;
          color: inherit !important;
        }

        /* Highlight the actual SVG shapes */
        .mermaid.selected-change svg, 
        .selected-change svg {
            filter: drop-shadow(0 0 8px rgba(255, 140, 0, 0.8)) !important;
        }

        /* GitHub Alerts (Admonitions) styling consolidated above */

        /* Image Diff Styles */
        /* Unified with Table/Mermaid styles */
        ins img {
            border: 4px solid rgba(34, 197, 94, 0.6); /* Green border */
            background-color: rgba(34, 197, 94, 0.1);
            padding: 10px;
            display: block;
            margin: 1em 0;
            max-width: 95%; /* Prevent overflow with border/padding */
        }
        del img {
            border: 4px solid rgba(239, 68, 68, 0.6); /* Red border */
            background-color: rgba(239, 68, 68, 0.1);
            padding: 10px;
            display: block;
            margin: 1em 0;
            opacity: 0.8; /* Match block-diff opacity */
            max-width: 95%;
        }
        
        /* Inline Mode Image Styles */
        body.inline-mode #right-pane del img {
            display: block; /* Make sure deleted images show as block in inline mode too */
            border: 4px solid rgba(239, 68, 68, 0.6);
        }
        .markdown-alert-title {
            display: flex;
            font-weight: bold;
            align-items: center;
            margin-bottom: 4px;
        }
        .markdown-alert-title svg {
            margin-right: 8px;
            fill: currentColor;
            width: 16px;
            height: 16px;
        }
        
        /* Note */
        .markdown-alert-note { border-color: #0969da; }
        .markdown-alert-note .markdown-alert-title { color: #0969da; }
        
        /* Tip */
        .markdown-alert-tip { border-color: #1a7f37; }
        .markdown-alert-tip .markdown-alert-title { color: #1a7f37; }
        
        /* Important */
        .markdown-alert-important { border-color: #8250df; }
        .markdown-alert-important .markdown-alert-title { color: #8250df; }
        
        /* Warning */
        .markdown-alert-warning { border-color: #bf8700; }
        .markdown-alert-warning .markdown-alert-title { color: #bf8700; }
        
        /* Caution */
        .markdown-alert-caution { border-color: #d1242f; }
        .markdown-alert-caution .markdown-alert-title { color: #d1242f; }

        /* Dark Mode Adjustments (honor VS Code theme classes first, fallback to prefers-color-scheme) */
        body:is(.vscode-dark, .vscode-high-contrast) .markdown-alert-note { border-color: #2f81f7; }
        body:is(.vscode-dark, .vscode-high-contrast) .markdown-alert-note .markdown-alert-title { color: #2f81f7; }
        body:is(.vscode-dark, .vscode-high-contrast) .markdown-alert-tip { border-color: #3fb950; }
        body:is(.vscode-dark, .vscode-high-contrast) .markdown-alert-tip .markdown-alert-title { color: #3fb950; }
        body:is(.vscode-dark, .vscode-high-contrast) .markdown-alert-important { border-color: #a371f7; }
        body:is(.vscode-dark, .vscode-high-contrast) .markdown-alert-important .markdown-alert-title { color: #a371f7; }
        body:is(.vscode-dark, .vscode-high-contrast) .markdown-alert-warning { border-color: #d29922; }
        body:is(.vscode-dark, .vscode-high-contrast) .markdown-alert-warning .markdown-alert-title { color: #d29922; }
        body:is(.vscode-dark, .vscode-high-contrast) .markdown-alert-caution { border-color: #f85149; }
        body:is(.vscode-dark, .vscode-high-contrast) .markdown-alert-caution .markdown-alert-title { color: #f85149; }
        @media (prefers-color-scheme: dark) {
            body:not(.vscode-light):not(.vscode-high-contrast-light) .markdown-alert-note { border-color: #2f81f7; }
            body:not(.vscode-light):not(.vscode-high-contrast-light) .markdown-alert-note .markdown-alert-title { color: #2f81f7; }
            body:not(.vscode-light):not(.vscode-high-contrast-light) .markdown-alert-tip { border-color: #3fb950; }
            body:not(.vscode-light):not(.vscode-high-contrast-light) .markdown-alert-tip .markdown-alert-title { color: #3fb950; }
            body:not(.vscode-light):not(.vscode-high-contrast-light) .markdown-alert-important { border-color: #a371f7; }
            body:not(.vscode-light):not(.vscode-high-contrast-light) .markdown-alert-important .markdown-alert-title { color: #a371f7; }
            body:not(.vscode-light):not(.vscode-high-contrast-light) .markdown-alert-warning { border-color: #d29922; }
            body:not(.vscode-light):not(.vscode-high-contrast-light) .markdown-alert-warning .markdown-alert-title { color: #d29922; }
            body:not(.vscode-light):not(.vscode-high-contrast-light) .markdown-alert-caution { border-color: #f85149; }
            body:not(.vscode-light):not(.vscode-high-contrast-light) .markdown-alert-caution .markdown-alert-title { color: #f85149; }
        }

        .jump-highlight {
            animation: jump-highlight-fade 1.5s ease-out;
        }
        @keyframes jump-highlight-fade {
            0% { background-color: var(--vscode-editor-hoverHighlightBackground, rgba(127, 127, 127, 0.3)); }
            100% { background-color: transparent; }
        }

        .blame-tooltip {
            position: absolute;
            z-index: 10000;
            background-color: var(--vscode-editorWidget-background);
            color: var(--vscode-editorWidget-foreground);
            border: 1px solid var(--vscode-editorWidget-border);
            padding: 8px 12px;
            border-radius: 4px;
            font-size: 11px;
            line-height: 1.4;
            box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
            pointer-events: none;
            max-width: 280px;
            display: none;
            opacity: 0;
            transition: opacity 0.15s ease;
        }
        .blame-tooltip .blame-author { font-weight: 600; color: var(--vscode-textLink-foreground); }
        .blame-tooltip .blame-date { opacity: 0.7; margin-left: 8px; }
        .blame-tooltip .blame-hash { font-family: var(--vscode-editor-font-family, monospace); opacity: 0.75; margin-left: 8px; }
        .blame-tooltip .blame-msg { margin-top: 4px; display: block; border-top: 1px solid rgba(127, 127, 127, 0.2); padding-top: 4px; }

        body.show-git-blame [data-line] {
            transition: background-color 0.1s ease;
        }
        body.show-git-blame [data-line].hover-focused {
            background-color: var(--vscode-editor-hoverHighlightBackground, rgba(127, 127, 127, 0.1));
        }
        body.show-git-blame #left-pane [data-line].hover-focused {
            cursor: help;
        }

        #right-pane [data-line].hover-focused {
            outline: 2px dashed rgba(255, 165, 0, 0.4);
            outline-offset: 2px;
            cursor: pointer;
            position: relative;
        }

        #right-pane [data-line].hover-focused::before {
            content: "✎ Line " attr(data-line-display);
            position: absolute;
            top: -18px;
            right: 0;
            background-color: rgba(255, 165, 0, 0.8);
            color: white;
            font-size: 10px;
            padding: 0 4px;
            border-radius: 2px;
            pointer-events: none;
            z-index: 100;
        }

        /* Exclude deleted/non-editable lines */
        #right-pane :is(del, del [data-line]).hover-focused {
            outline: none !important;
            cursor: default !important;
        }
        #right-pane :is(del, del [data-line]).hover-focused::before {
            display: none !important;
        }

        /* Table-specific Fix: structural tags should not be position:relative 
           as it disrupts table layout in some browsers. Also avoid pseudo-elements 
           on tr/table as they are treated as children and break column alignment. */
        #right-pane :is(table, thead, tbody, tr)[data-line].hover-focused {
            position: static !important;
        }
        #right-pane :is(table, thead, tbody, tr)[data-line].hover-focused::before {
            display: none !important;
        }

        /* Group GitHub Alerts as a single unit for Quick Edit */
        .markdown-alert.hover-focused [data-line] {
            outline: none !important;
        }
        .markdown-alert.hover-focused [data-line]::before {
            display: none !important;
        }

        /* --- MDX & Docusaurus / Astro Component Styles --- */
        .mdx-tabs-container {
            margin: 16px 0;
            border: 1px solid var(--vscode-panel-border);
            border-radius: 6px;
            overflow: hidden;
            background-color: var(--markdown-raised-background);
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
        }
        .mdx-tab-bar {
            display: flex;
            background-color: var(--markdown-surface-background);
            border-bottom: 1px solid var(--vscode-panel-border);
            padding: 2px 6px 0 6px;
            gap: 4px;
        }
        .mdx-tab-button {
            padding: 6px 12px;
            border: none;
            background: none;
            color: var(--vscode-descriptionForeground);
            cursor: pointer;
            font-size: 13px;
            font-family: var(--vscode-font-family);
            border-bottom: 2px solid transparent;
            transition: border-color 0.2s, color 0.2s;
        }
        .mdx-tab-button:hover {
            color: var(--markdown-foreground);
        }
        .mdx-tab-button.active {
            color: var(--vscode-button-background);
            border-bottom-color: var(--vscode-button-background);
            font-weight: bold;
        }
        .mdx-tab-content {
            padding: 16px;
            display: none;
        }
        .mdx-tab-content.active {
            display: block !important;
        }

        /* Badge Styles */
        .mdx-badge {
            display: inline-block;
            padding: 2px 8px;
            border-radius: 4px;
            font-size: 11px;
            font-weight: bold;
            font-family: var(--vscode-font-family);
            vertical-align: middle;
            margin-left: 6px;
        }
        .mdx-badge-default {
            background-color: var(--vscode-badge-background, #4f4f4f);
            color: var(--vscode-badge-foreground, #fff);
        }
        .mdx-badge-note {
            background-color: rgba(0, 122, 255, 0.15);
            color: #007aff;
            border: 1px solid rgba(0, 122, 255, 0.3);
        }
        .mdx-badge-success {
            background-color: rgba(48, 209, 88, 0.15);
            color: #30d158;
            border: 1px solid rgba(48, 209, 88, 0.3);
        }
        .mdx-badge-caution {
            background-color: rgba(255, 214, 10, 0.15);
            color: #ffd60a;
            border: 1px solid rgba(255, 214, 10, 0.3);
        }
        .mdx-badge-danger {
            background-color: rgba(255, 69, 58, 0.15);
            color: #ff453a;
            border: 1px solid rgba(255, 69, 58, 0.3);
        }

        /* Steps (Timeline) Styles */
        .mdx-steps {
            margin: 24px 0;
            padding-left: 20px;
        }
        .mdx-steps ol {
            list-style: none;
            padding: 0;
            margin: 0;
            position: relative;
            counter-reset: steps-counter;
        }
        .mdx-steps ol > li {
            position: relative;
            padding-left: 36px;
            margin-bottom: 24px;
            min-height: 28px;
            counter-increment: steps-counter;
        }
        .mdx-steps ol > li::before {
            content: "";
            position: absolute;
            left: 13px;
            top: 26px;
            bottom: -30px;
            width: 2px;
            background-color: var(--vscode-panel-border);
        }
        .mdx-steps ol > li:last-child::before {
            display: none;
        }
        .mdx-steps ol > li::after {
            content: counter(steps-counter);
            position: absolute;
            left: 0;
            top: 2px;
            width: 26px;
            height: 26px;
            border-radius: 50%;
            background-color: var(--markdown-surface-background);
            border: 2px solid var(--vscode-button-background);
            color: var(--vscode-button-background);
            font-size: 12px;
            font-weight: bold;
            display: flex;
            align-items: center;
            justify-content: center;
            z-index: 1;
        }

        /* Card Styles */
        .mdx-card {
            margin: 16px 0;
            border: 1px solid var(--vscode-panel-border);
            border-radius: 6px;
            overflow: hidden;
            background-color: var(--markdown-raised-background);
            display: flex;
            flex-direction: column;
        }
        .mdx-card-header {
            display: flex;
            align-items: center;
            gap: 10px;
            padding: 12px 16px;
            background-color: var(--markdown-surface-background);
            border-bottom: 1px solid var(--vscode-panel-border);
        }
        .mdx-card-title {
            font-weight: bold;
            font-size: 15px;
        }
        .mdx-card-body {
            padding: 16px;
        }

        /* Codicon Font Simulators */
        .mdx-codicon {
            font-size: 16px;
            display: inline-block;
            vertical-align: middle;
            line-height: 1;
        }
        .mdx-icon-document::before { content: "📄"; }
        .mdx-icon-info::before { content: "ℹ️"; }
        .mdx-icon-warning::before { content: "⚠️"; }
        .mdx-icon-danger::before { content: "🚨"; }
        .mdx-icon-tip::before { content: "💡"; }
        .mdx-icon-gear::before, .mdx-icon-tools::before { content: "⚙️"; }
        .mdx-icon-note::before { content: "📝"; }
        .mdx-icon-link::before { content: "🔗"; }
        .mdx-icon-star::before { content: "🌟"; }
        .mdx-icon-code::before { content: "💻"; }

        /* Docusaurus Admonitions */
        .mdx-admonition {
            margin: 16px 0;
            border-left: 4px solid #007aff;
            border-radius: 0 6px 6px 0;
            background-color: rgba(0, 122, 255, 0.05);
            padding: 14px 16px;
            box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
        }
        .mdx-admonition-header {
            display: flex;
            align-items: center;
            gap: 8px;
            font-weight: bold;
            margin-bottom: 8px;
            font-size: 14px;
            color: #007aff;
        }
        .mdx-admonition-icon {
            font-size: 16px;
        }
        .mdx-admonition-title {
            font-size: 14px;
        }
        .mdx-admonition-body {
            font-size: 13.5px;
            line-height: 1.5;
        }
        .mdx-admonition-note {
            border-left-color: #007aff;
            background-color: rgba(0, 122, 255, 0.05);
        }
        .mdx-admonition-note .mdx-admonition-header {
            color: #007aff;
        }
        .mdx-admonition-tip {
            border-left-color: #30d158;
            background-color: rgba(48, 209, 88, 0.05);
        }
        .mdx-admonition-tip .mdx-admonition-header {
            color: #30d158;
        }
        .mdx-admonition-info {
            border-left-color: #0a84ff;
            background-color: rgba(10, 132, 255, 0.05);
        }
        .mdx-admonition-info .mdx-admonition-header {
            color: #0a84ff;
        }
        .mdx-admonition-warning {
            border-left-color: #ffd60a;
            background-color: rgba(255, 214, 10, 0.05);
        }
        .mdx-admonition-warning .mdx-admonition-header {
            color: #ffd60a;
        }
        .mdx-admonition-danger {
            border-left-color: #ff453a;
            background-color: rgba(255, 69, 58, 0.05);
        }
        .mdx-admonition-danger .mdx-admonition-header {
            color: #ff453a;
        }

        /* Fallback Components (Placeholders) */
        .mdx-fallback-card {
            margin: 16px 0;
            border: 1px dashed var(--vscode-panel-border);
            border-radius: 6px;
            padding: 14px 16px;
            background-color: rgba(255, 255, 255, 0.02);
            transition: border-color 0.2s;
        }
        .mdx-fallback-card:hover {
            border-color: var(--vscode-descriptionForeground);
        }
        .mdx-fallback-card.mdx-self-closing {
            border-style: dotted;
        }
        .mdx-fallback-header {
            margin-bottom: 8px;
        }
        .mdx-fallback-badge {
            font-size: 11px;
            font-weight: bold;
            color: var(--vscode-descriptionForeground);
            background-color: var(--markdown-surface-background);
            padding: 3px 8px;
            border-radius: 4px;
            border: 1px solid var(--vscode-panel-border);
        }
        .mdx-fallback-props {
            font-size: 12px;
            font-family: monospace;
            margin: 8px 0;
            padding-left: 20px;
            color: var(--vscode-descriptionForeground);
            list-style-type: square;
        }
        .mdx-fallback-no-props {
            font-size: 12px;
            color: var(--vscode-descriptionForeground);
            font-style: italic;
            margin: 4px 0;
        }
        .mdx-fallback-content {
            border-top: 1px solid var(--vscode-panel-border);
            margin-top: 8px;
            padding-top: 8px;
        }
        .mdx-inline-fallback {
            font-family: monospace;
            font-size: 12px;
            background-color: var(--markdown-raised-background);
            padding: 2px 6px;
            border-radius: 4px;
            border: 1px solid var(--vscode-panel-border);
            color: var(--vscode-descriptionForeground);
            margin: 0 2px;
        }
        :root {
            ${safeInsertedColor ? `--custom-ins-bg: ${safeInsertedColor};` : ""}
            ${safeDeletedColor ? `--custom-del-bg: ${safeDeletedColor};` : ""}
        }
        ${safeInsertedColor ? `ins.diffins, ins.diffmod, .diff-col-ins { background-color: var(--custom-ins-bg) !important; }
        li[data-all-inserted] { background-color: var(--custom-ins-bg) !important; }
        #right-pane li[data-all-inserted] ins { background-color: transparent !important; }` : ""}
        ${safeDeletedColor ? `del.diffdel, del.diffmod, .diff-col-del { background-color: var(--custom-del-bg) !important; }
        li[data-all-deleted] { background-color: var(--custom-del-bg) !important; }
        #left-pane li[data-all-deleted] del, #right-pane li[data-all-deleted] del { background-color: transparent !important; }` : ""}
    </style>
</head>
<body class="VRT_LAYOUT_CLASS ${defaultViewMode === "inline" ? "inline-mode" : ""} ${marpCss ? "marp-mode" : ""} ${showGutterMarkers ? "show-gutter-markers" : ""} ${showGitBlame ? "show-git-blame" : ""}">
    <div class="toolbar">
        <!-- Buttons removed, moved to VS Code View Actions -->
    <span id="status-msg" class="toolbar-status"></span>
    </div>
    <div class="header">
        <div class="header-item" title="${safeLeft}">${safeLeft}</div>
        <div class="header-item" title="${safeRight}">${safeRight}</div>
    </div>
    <div class="container">
        <div class="pane" id="left-pane">
            <div id="left-breadcrumbs" class="breadcrumbs-bar"></div>
            <div class="pane-content" id="left-content">
                ${diffHtml}
            </div>
        </div>
        <div class="pane" id="right-pane">
            <div id="right-breadcrumbs" class="breadcrumbs-bar"></div>
            <div class="pane-content" id="right-content">
                ${diffHtml}
            </div>
        </div>
    </div>
    <div class="overview-ruler" id="left-overview-ruler"></div>
    <div class="overview-ruler" id="right-overview-ruler"></div>
    ${showGitBlame ? '<div id="blame-tooltip" class="blame-tooltip"></div>' : ''}
    <script nonce="${nonce}">
        const vscode = typeof acquireVsCodeApi !== 'undefined'
            ? acquireVsCodeApi()
            : { postMessage: () => {}, getState: () => null, setState: () => {} };
        window.vscode = vscode;
    </script>
    <script nonce="${nonce}">
        const escapeHtmlInline = (s) => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
        const blameInfo = ${JSON.stringify(blameInfo || {}).replace(/<\//g, '<\\/')};
        const lineHoverDelay = ${safeLineHoverDelay};
        const translations = ${JSON.stringify(translations).replace(/<\//g, '<\\/')};
        const t = (key, ...args) => {
            let text = translations[key] || key;
            args.forEach((arg, i) => {
                text = text.replace('{' + i + '}', String(arg));
            });
            return text;
        };

        const isGitBlameEnabled = () => {
            if (!document.body.classList.contains('show-git-blame')) {
                return false;
            }
            return true;
        };

        const leftPane = document.querySelector('body > .container > #left-pane');
        const rightPane = document.querySelector('body > .container > #right-pane');
        const leftContent = leftPane ? leftPane.querySelector(':scope > .pane-content') : null;
        const rightContent = rightPane ? rightPane.querySelector(':scope > .pane-content') : null;
        const leftRuler = document.querySelector('body > #left-overview-ruler');
        const rightRuler = document.querySelector('body > #right-overview-ruler');
        const leftBreadcrumbs = leftPane ? leftPane.querySelector(':scope > .breadcrumbs-bar') : null;
        const rightBreadcrumbs = rightPane ? rightPane.querySelector(':scope > .breadcrumbs-bar') : null;
        const statusMsg = document.querySelector('body > .toolbar > #status-msg');
        const getContainingPane = (el) => {
            if (!el) return null;
            if (leftPane && leftPane.contains(el)) return leftPane;
            if (rightPane && rightPane.contains(el)) return rightPane;
            return null;
        };

        // --- Obsidian Handlers ---
        window.handleTagClick = (e, tag) => {
            e.stopPropagation();
            vscode.postMessage({ command: 'searchTag', tag: '#' + tag });
        };
        
        window.handleEmbedClick = (e, page) => {
            e.stopPropagation();
            vscode.postMessage({ 
                command: 'openSource', 
                side: 'modified', // Default to modified side for embeds
                page: page 
            });
        };

        // --- Jump to Element Support ---
        const jumpToElement = (pane, selector, text) => {
             const els = pane.querySelectorAll(selector);
             for (const el of els) {
                 if (el.textContent.trim() === text) {
                     pane.scrollTop = getRelativeTop(el, pane) - 40; // Subtract some buffer for header
                     return;
                 }
             }
        };

        const runtimeDiagnostics = {
          events: [],
          maxEvents: 40,
          hasReported: false,
          lastSignature: '',
          reportId: 0,
        };

        const noteRuntimeEvent = (name, extra = {}) => {
          runtimeDiagnostics.events.push({
            time: Math.round(performance.now()),
            name,
            extra,
          });

          if (runtimeDiagnostics.events.length > runtimeDiagnostics.maxEvents) {
            runtimeDiagnostics.events.shift();
          }
        };

        const snapshotPaneMetrics = (name, pane, content) => {
          const style = window.getComputedStyle(pane);
          return {
            name,
            clientHeight: pane.clientHeight,
            scrollHeight: pane.scrollHeight,
            clientWidth: pane.clientWidth,
            scrollWidth: pane.scrollWidth,
            scrollTop: pane.scrollTop,
            offsetWidth: pane.offsetWidth,
            offsetHeight: pane.offsetHeight,
            contentHeight: Math.round(content.getBoundingClientRect().height),
            contentWidth: Math.round(content.getBoundingClientRect().width),
            scrollbarWidth: pane.offsetWidth - pane.clientWidth,
            overflowX: style.overflowX,
            overflowY: style.overflowY,
            verticalScrollNeeded: pane.scrollHeight > pane.clientHeight + 2,
            horizontalScrollNeeded: pane.scrollWidth > pane.clientWidth + 2,
          };
        };

        const snapshotViewportMetrics = () => {
          const documentElement = document.documentElement;
          const container = document.querySelector('.container');
          return {
            innerHeight: window.innerHeight,
            innerWidth: window.innerWidth,
            devicePixelRatio: window.devicePixelRatio,
            documentClientHeight: documentElement.clientHeight,
            documentScrollHeight: documentElement.scrollHeight,
            documentClientWidth: documentElement.clientWidth,
            documentScrollWidth: documentElement.scrollWidth,
            bodyClientHeight: document.body.clientHeight,
            bodyScrollHeight: document.body.scrollHeight,
            bodyClientWidth: document.body.clientWidth,
            bodyScrollWidth: document.body.scrollWidth,
            containerClientHeight: container ? container.clientHeight : null,
            containerScrollHeight: container ? container.scrollHeight : null,
            containerClientWidth: container ? container.clientWidth : null,
            containerScrollWidth: container ? container.scrollWidth : null,
          };
        };

        const emitRuntimeDiagnostics = (reason, extra = {}, options = {}) => {
          const metrics = {
            inline: isInline,
            folded: isFolded,
            left: snapshotPaneMetrics('left', leftPane, leftContent),
            right: snapshotPaneMetrics('right', rightPane, rightContent),
            viewport: snapshotViewportMetrics(),
          };

          const verticalScrollNeeded =
            metrics.left.verticalScrollNeeded || metrics.right.verticalScrollNeeded;
          const suspiciousNoScroll =
            !verticalScrollNeeded &&
            (
              metrics.left.clientHeight === 0 ||
              metrics.right.clientHeight === 0 ||
              metrics.left.contentHeight > metrics.left.clientHeight + 2 ||
              metrics.right.contentHeight > metrics.right.clientHeight + 2 ||
              metrics.viewport.documentScrollHeight > metrics.viewport.documentClientHeight + 2 ||
              metrics.viewport.bodyScrollHeight > metrics.viewport.bodyClientHeight + 2
            );
          const shouldEmit =
            options.force ||
            !runtimeDiagnostics.hasReported ||
            verticalScrollNeeded ||
            suspiciousNoScroll;

          if (!shouldEmit) {
            return;
          }

          const signature = JSON.stringify({
            reason,
            inline: metrics.inline,
            folded: metrics.folded,
            left: {
              clientHeight: metrics.left.clientHeight,
              scrollHeight: metrics.left.scrollHeight,
              scrollbarWidth: metrics.left.scrollbarWidth,
            },
            right: {
              clientHeight: metrics.right.clientHeight,
              scrollHeight: metrics.right.scrollHeight,
              scrollbarWidth: metrics.right.scrollbarWidth,
            },
            viewport: {
              documentClientHeight: metrics.viewport.documentClientHeight,
              documentScrollHeight: metrics.viewport.documentScrollHeight,
              bodyClientHeight: metrics.viewport.bodyClientHeight,
              bodyScrollHeight: metrics.viewport.bodyScrollHeight,
              containerClientHeight: metrics.viewport.containerClientHeight,
              containerScrollHeight: metrics.viewport.containerScrollHeight,
            },
            flags: {
              verticalScrollNeeded,
              suspiciousNoScroll,
            },
          });

          if (runtimeDiagnostics.lastSignature === signature) {
            return;
          }

          runtimeDiagnostics.hasReported = true;
          runtimeDiagnostics.lastSignature = signature;
          runtimeDiagnostics.reportId += 1;
          vscode.postMessage({
            command: 'runtimeDiagnostics',
            payload: {
              reason,
              reportId: runtimeDiagnostics.reportId,
              metrics,
              recentEvents: runtimeDiagnostics.events.slice(-20),
              extra,
            },
          });
        };

        window.addEventListener('error', event => {
          noteRuntimeEvent('window-error', {
            message: event.message,
            filename: event.filename,
            line: event.lineno,
            column: event.colno,
          });
          emitRuntimeDiagnostics(
            'window-error',
            {
              message: event.message,
              filename: event.filename,
              line: event.lineno,
              column: event.colno,
            },
            { force: true },
          );
        });

        window.addEventListener('unhandledrejection', event => {
          const reason = event.reason instanceof Error
            ? { message: event.reason.message, stack: event.reason.stack }
            : { value: String(event.reason) };
          noteRuntimeEvent('unhandled-rejection', reason);
          emitRuntimeDiagnostics('unhandled-rejection', reason, { force: true });
        });

        let isInline = document.body.classList.contains('inline-mode');
        let isFolded = false;
        let changeElements = [];
        let currentChangeIndex = -1;

        const readSavedViewState = () => {
            try {
                return typeof vscode.getState === 'function' ? vscode.getState() : null;
            } catch {
                return null;
            }
        };
        const initialSavedState = readSavedViewState();
        const pendingRestoreState =
            initialSavedState && typeof initialSavedState === 'object'
                ? initialSavedState
                : null;
        let hasUserInteracted = false;
        let isRestoringViewState = false;

        const persistViewState = () => {
            if (isRestoringViewState || typeof vscode.setState !== 'function') {
                return;
            }
            const pane = activePane || (isInline ? rightPane : leftPane);
            try {
                vscode.setState({
                    isInline,
                    isFolded,
                    activePaneId: pane ? pane.id : 'left-pane',
                    scrollTop: pane ? pane.scrollTop : 0,
                    scrollLeft: pane ? pane.scrollLeft : 0,
                });
            } catch {}
        };

        const applySavedScrollPosition = () => {
            if (hasUserInteracted || !pendingRestoreState) {
                return;
            }
            if (typeof pendingRestoreState.scrollTop !== 'number') {
                return;
            }
            const targetPane =
                pendingRestoreState.activePaneId === 'right-pane' || isInline
                    ? rightPane
                    : leftPane;
            const otherPane = targetPane === leftPane ? rightPane : leftPane;
            isRestoringViewState = true;
            try {
                const maxTop = Math.max(targetPane.scrollHeight - targetPane.clientHeight, 0);
                targetPane.scrollTop = Math.min(Math.max(0, pendingRestoreState.scrollTop), maxTop);
                if (typeof pendingRestoreState.scrollLeft === 'number') {
                    const maxLeft = Math.max(targetPane.scrollWidth - targetPane.clientWidth, 0);
                    targetPane.scrollLeft = Math.min(Math.max(0, pendingRestoreState.scrollLeft), maxLeft);
                }
                if (!isInline) {
                    activePane = targetPane;
                    syncScroll(targetPane, otherPane);
                }
            } finally {
                isRestoringViewState = false;
            }
        };

        const toggleInline = () => {
            if (!isRestoringViewState) {
              hasUserInteracted = true;
            }
            isInline = !isInline;
          noteRuntimeEvent('toggle-inline', { isInline });
            if (isInline) {
                document.body.classList.add('inline-mode');
                resetGhosts(); // Inline mode shows everything
                // Fix Mermaid diagrams that were hidden
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                fixMermaid(rightContent);
              });
            });
            } else {
                document.body.classList.remove('inline-mode');
                // Defer cleanup to ensure class removal processed? No, sync is fine.
                // Re-calculate ghosts for split mode
                cleanupGhosts();
            }
            scaleSlides();
            // Recalculate changes and rebuild MDX tabs because visibility changed
            initMdxTabs();
            scheduleLayoutRefresh();
            updateOverviewRulerVisibility();
            updateBreadcrumbs(leftPane, leftBreadcrumbs);
            persistViewState();
            updateBreadcrumbs(rightPane, rightBreadcrumbs);
        };

        const syncRulerToPane = (ruler, pane) => {
          const paneRect = pane.getBoundingClientRect();
          const rulerWidth = ruler.offsetWidth || 4;
          const paneStyle = getComputedStyle(pane);
          const borderWidth =
            parseFloat(paneStyle.borderLeftWidth || '0') +
            parseFloat(paneStyle.borderRightWidth || '0');
          const totalScrollbarGutter = Math.max(
            pane.offsetWidth - pane.clientWidth - borderWidth,
            0,
          );
          const gutterSides = paneStyle.scrollbarGutter.includes('both-edges') ? 2 : 1;
          const scrollbarTrackWidth = totalScrollbarGutter > 0
            ? totalScrollbarGutter / gutterSides
            : 0;
          const scrollbarTrackInset = scrollbarTrackWidth > 0
            ? scrollbarTrackWidth
            : 0;
          const scrollbarTrackLeft = paneRect.right - scrollbarTrackWidth;
          const centeredTrackLeft = scrollbarTrackLeft + Math.max((scrollbarTrackWidth - rulerWidth) / 2, 0);
          ruler.style.top = (paneRect.top + scrollbarTrackInset) + 'px';
          ruler.style.height = Math.max(paneRect.height - (scrollbarTrackInset * 2), 0) + 'px';
          ruler.style.left = (scrollbarTrackWidth > 0
            ? centeredTrackLeft
            : paneRect.right - rulerWidth) + 'px';
          ruler.style.right = 'auto';
        };

        const updateOverviewRulerVisibility = () => {
          if (isInline) {
            leftRuler.style.display = 'none';
            rightRuler.style.display = 'block';
            syncRulerToPane(rightRuler, rightPane);
          } else {
            leftRuler.style.display = 'block';
            rightRuler.style.display = 'block';
            syncRulerToPane(leftRuler, leftPane);
            syncRulerToPane(rightRuler, rightPane);
          }
        };
        
        /**
         * Re-initializes Mermaid diagrams that might have rendered improperly 
         * due to being hidden (zero dimensions).
         */
        const fixMermaid = (container) => {
             const mermaids = container.querySelectorAll('.mermaid[data-original-content]');
             noteRuntimeEvent('fix-mermaid', { count: mermaids.length });
             initializeMermaid();
             const visibleMermaids = Array.from(mermaids).filter(el => el.offsetParent !== null);

             if (visibleMermaids.length > 0) {
               renderMermaidDiagrams(container).finally(() => scheduleAsyncLayoutRefresh());
             }
        };
        
        const toggleFold = () => {
             if (!isRestoringViewState) {
               hasUserInteracted = true;
             }
             isFolded = !isFolded;
             noteRuntimeEvent('toggle-fold', { isFolded });
             const c1 = applyFolding(leftContent, isFolded, 'original');
             const c2 = applyFolding(rightContent, isFolded, 'modified');
             
             if (isFolded) {
                 statusMsg.textContent = t("Folded {0} (Original) / {1} (Modified) blocks", c1, c2);
             } else {

                 statusMsg.textContent = '';
             }
               scheduleAsyncLayoutRefresh();
              persistViewState();
        };

        function applyFolding(pane, enable, paneType, foldKeyPrefix = 'root') {
            // Remove existing placeholders (Only needed at top level really, but safe here)
            // Note: If recursing, parent already cleared *descendant* placeholders?
            // querySelectorAll is deep. So top level call clears everything.
            // But inner calls might try to clear again. Harmless.
            const placeholders = pane.querySelectorAll('.fold-placeholder');
            placeholders.forEach(el => el.remove());
            
            // Un-hide everything first
            const hidden = pane.querySelectorAll('.folded-region-item');
            hidden.forEach(el => {
                el.classList.remove('folded-region-item');
                el.style.display = '';
            });
            // Restore any temporary <ol> item value attributes set while folding
            pane.querySelectorAll('li[data-fold-temp-value="true"]').forEach(li => {
                li.removeAttribute('value');
                li.removeAttribute('data-fold-temp-value');
            });

            if (!enable) return 0;

            const children = Array.from(pane.children);
            let noChangeBlock = [];
            let totalFolded = 0;
            let foldGroupSeq = 0;

            // Snapshot original 1-based numbering for <ol> items before hiding/inserting placeholders
            let olItemNumbers = null;
            if (pane.tagName === 'OL') {
                olItemNumbers = new Map();
                const startAttr = Number.parseInt(pane.getAttribute('start') || '1', 10);
                let currentNum = Number.isNaN(startAttr) ? 1 : startAttr;
                children.forEach(ch => {
                    if (ch.tagName === 'LI') {
                        const explicitVal = ch.getAttribute('value');
                        if (explicitVal !== null) {
                            const parsed = Number.parseInt(explicitVal, 10);
                            if (!Number.isNaN(parsed)) currentNum = parsed;
                        }
                        olItemNumbers.set(ch, currentNum);
                        currentNum++;
                    }
                });
            }
            
            const hasContent = (el) => {
                if (el.querySelector('img, table, iframe, svg, canvas, .image-diff-block')) return true;
                // Use a regex that works inside the webview's script string
                const text = el.textContent.replace(/[\\s\\u00A0]+/g, '');
                return text.length > 0;
            };

            const isStronglyMeaningful = (el) => {
                return el.querySelector('img, table, iframe, svg, canvas, .image-diff-block');
            };

            const flushBlock = () => {
                if (noChangeBlock.length > 3) {
                    // Context preservation: keep the first and last contentful elements, 
                    // AND any strongly meaningful elements in between.
                    const contentfulSet = new Set();
                    noChangeBlock.forEach((el, idx) => {
                        if (hasContent(el)) contentfulSet.add(idx);
                    });

                    let startIdx = 0;
                    while (startIdx < noChangeBlock.length - 1 && !contentfulSet.has(startIdx)) {
                        startIdx++;
                    }
                    
                    let endIdx = noChangeBlock.length - 1;
                    while (endIdx > startIdx && !contentfulSet.has(endIdx)) {
                        endIdx--;
                    }

                    // We keep:
                    // 1. The startIdx element (if it exists)
                    // 2. The endIdx element (if it exists)
                    // 3. ANY element that is strongly meaningful (img, table, etc.)
                    const keptIndices = new Set([startIdx, endIdx]);
                    contentfulSet.forEach(idx => {
                        if (isStronglyMeaningful(noChangeBlock[idx])) {
                            keptIndices.add(idx);
                        }
                    });

                    const toHide = noChangeBlock.filter((_, idx) => !keptIndices.has(idx));
                    
                    if (toHide.length === 0) {
                        noChangeBlock = [];
                        return;
                    }

                    const visibleToHide = toHide.filter(el => {
                        if (hasContent(el)) return true;
                        // Changes are already filtered out logic-wise, but excluding valid change tags 
                        // from "unchanged block count" is safer for symmetric logic.
                        if (el.tagName === 'INS' || el.tagName === 'DEL') return false;
                        return false;
                    });

                    // Never emit a "0 unchanged blocks" placeholder when all candidates are empty/insignificant
                    if (visibleToHide.length === 0) {
                        noChangeBlock = [];
                        return;
                    }

                    const adjustedOlItems = [];
                    if (pane.tagName === 'OL' && olItemNumbers) {
                        const hiddenSet = new Set(toHide);
                        // Preserve original item numbers for every kept <li> appearing after the first hidden item
                        let seenHidden = false;
                        noChangeBlock.forEach(item => {
                            if (hiddenSet.has(item)) {
                                seenHidden = true;
                            } else if (seenHidden && item.tagName === 'LI' && olItemNumbers.has(item) && !item.hasAttribute('value')) {
                                item.setAttribute('value', String(olItemNumbers.get(item)));
                                item.setAttribute('data-fold-temp-value', 'true');
                                adjustedOlItems.push(item);
                            }
                        });
                        // Also preserve the first visible <li> after this block if none after hidden was in noChangeBlock
                        const lastBlockEl = noChangeBlock[noChangeBlock.length - 1];
                        let nextEl = lastBlockEl ? lastBlockEl.nextElementSibling : null;
                        while (nextEl && nextEl.tagName !== 'LI') {
                            nextEl = nextEl.nextElementSibling;
                        }
                        if (nextEl && olItemNumbers.has(nextEl) && !nextEl.hasAttribute('value')) {
                            nextEl.setAttribute('value', String(olItemNumbers.get(nextEl)));
                            nextEl.setAttribute('data-fold-temp-value', 'true');
                            adjustedOlItems.push(nextEl);
                        }
                    }

                    const firstHidden = toHide[0];
                    if (firstHidden) {
                        const isList = pane.tagName === 'UL' || pane.tagName === 'OL';
                        const placeholder = document.createElement(isList ? 'li' : 'div');
                        const foldKey = foldKeyPrefix + ':' + (foldGroupSeq++);
                        placeholder.className = 'fold-placeholder';
                        placeholder.setAttribute('data-fold-key', foldKey);
                        if (isList) {
                            placeholder.style.listStyle = 'none';
                            placeholder.style.counterIncrement = 'none';
                        }
                        placeholder.textContent = t("{0} unchanged blocks", visibleToHide.length);
                        placeholder.title = t("Click to expand");

                        const expandRegion = () => {
                            toHide.forEach(el => {
                                el.style.display = '';
                                el.classList.remove('folded-region-item');
                            });
                            adjustedOlItems.forEach(li => {
                                if (li.getAttribute('data-fold-temp-value') === 'true') {
                                    li.removeAttribute('value');
                                    li.removeAttribute('data-fold-temp-value');
                                }
                            });
                            placeholder.remove();
                        };
                        placeholder._expandFoldRegion = expandRegion;

                        placeholder.onclick = (e) => {
                            e.stopPropagation(); // Prevent parent clicks
                            expandRegion();
                            // Keep split panes symmetrically expanded so scroll-sync anchors stay aligned
                            const otherRoot = paneType === 'original' ? rightContent : leftContent;
                            if (otherRoot) {
                                const counterpart = otherRoot.querySelector('.fold-placeholder[data-fold-key="' + foldKey + '"]');
                                if (counterpart && typeof counterpart._expandFoldRegion === 'function') {
                                    counterpart._expandFoldRegion();
                                }
                            }
                            scheduleAsyncLayoutRefresh();
                        };
                        pane.insertBefore(placeholder, firstHidden);
                    }

                    toHide.forEach(el => {
                        el.style.display = 'none';
                        el.classList.add('folded-region-item');
                    });
                    totalFolded += visibleToHide.length;
                }
                noChangeBlock = [];
            };

            children.forEach((child, childIdx) => {
                // Check if child has changes RELEVANT to this pane
                let hasChange = false;
                
                // Helper to check if an element is a "meaningful" change tag
                const isRealChange = (tag, tagName) => {
                    const els = child.querySelectorAll(tag);
                    for (let el of els) {
                        // Aggressive trim: remove all whitespace including NBSP
                        const text = el.textContent.replace(/[\\s\\u00A0]+/g, '');
                        if (text.length > 0) return true;
                         // Check for images inside change
                        if (el.querySelector('img')) return true;
                         // Check for checkboxes inside change
                        if (el.querySelector('input[type="checkbox"]')) return true;
                    }
                    if (child.tagName === tagName) {
                        const text = child.textContent.replace(/[\\s\\u00A0]+/g, '');
                        if (text.length > 0) return true;
                        if (child.querySelector('img')) return true;
                        if (child.querySelector('input[type="checkbox"]')) return true;
                    }
                    return false;
                };

                // Symmetric Folding: Check for ANY change in the block (INS or DEL).
                // If there is an insertion OR deletion, we should NOT fold it, 
                // regardless of which pane we are showing.
                hasChange = isRealChange('del', 'DEL') || 
                            isRealChange('ins', 'INS') || 
                            child.classList.contains('image-diff-block') || 
                            child.querySelector('.image-diff-block') ||
                            child.classList.contains('fm-changed') || 
                            child.querySelector('.fm-changed');
                
                if (!hasChange) {
                    noChangeBlock.push(child);
                } else {
                    flushBlock();
                    // Recursion: Check for nested folding opportunities
                    const safeTags = ['DIV', 'SECTION', 'ARTICLE', 'BLOCKQUOTE', 'MAIN', 'UL', 'OL'];
                    if (safeTags.includes(child.tagName)) {
                        totalFolded += applyFolding(child, enable, paneType, foldKeyPrefix + '/' + childIdx);
                    }
                }
            });
            flushBlock(); // Flush end
            
            return totalFolded;
        }

        // --- Navigation Logic ---
        // --- Helper: Calculate Top relative to Pane ---
        const getRelativeTop = (el, pane) => {
            if (!el || !el.getBoundingClientRect) return 0;
            const elRect = el.getBoundingClientRect();
            const paneRect = pane.getBoundingClientRect();
            return elRect.top - paneRect.top + pane.scrollTop;
        };

        const getVisualChangeHeight = (el) => {
          if (!el || !el.getBoundingClientRect) return 0;
          return Math.max(el.getBoundingClientRect().height, el.offsetHeight || 0, 0);
        };

        const getChangeKind = (el) => {
          if (!el || !el.tagName) return null;
          if (el.classList?.contains('image-diff-block')) return 'mod';
          if (el.tagName === 'INS' || el.classList?.contains('fm-new') || el.classList?.contains('diffins')) return 'ins';
          if (el.tagName === 'DEL' || el.classList?.contains('fm-old') || el.classList?.contains('diffdel')) return 'del';
          return null;
        };

        const clearSelectedChangeClasses = (el) => {
          el.classList.remove('selected-change', 'selected-ins', 'selected-del', 'selected-mod');
        };

        const applySelectedGroupClasses = (group) => {
          if (!group || group.length === 0) return;
          const hasIns = group.some(item => item.kind === 'ins');
          const hasDel = group.some(item => item.kind === 'del');
          const hasMod = group.some(item => item.kind === 'mod');
          const selectedKindClass = (hasMod || (hasIns && hasDel))
            ? 'selected-mod'
            : hasIns
              ? 'selected-ins'
              : hasDel
                ? 'selected-del'
                : '';
          group.forEach(item => {
            const el = item.el || item;
            el.classList.add('selected-change');
            if (selectedKindClass) {
              el.classList.add(selectedKindClass);
            }
          });
        };

        // --- Navigation Logic ---
        function collectChanges() {
            try {
                // Helper to find data-line attribute by traversing up
                const getElementLine = (el) => {
                    if (!el) return null;
                    if (el.getAttribute && el.getAttribute('data-line')) {
                        return el.getAttribute('data-line');
                    }
                    return getElementLine(el.parentElement);
                };

                // Capture current selection state to preserve it across re-scans (e.g. after image loads)
                const oldSelectedGroup = currentChangeIndex >= 0 ? changeElements[currentChangeIndex] : null;
                const oldSelectedEl = (oldSelectedGroup && oldSelectedGroup.length > 0) ? (oldSelectedGroup[0].el || oldSelectedGroup[0]) : null;
                const oldSelectedPane = (oldSelectedGroup && oldSelectedGroup.length > 0) ? oldSelectedGroup[0].pane : null;
                const oldSelectedLine = oldSelectedEl ? getElementLine(oldSelectedEl) : null;

                changeElements = [];
                currentChangeIndex = -1;
                statusMsg.textContent = t("Scanning...");
                
                document.querySelectorAll('.selected-change, .selected-ins, .selected-del, .selected-mod').forEach(clearSelectedChangeClasses);
                
                const isMeaningfulChange = (el) => {
                     if (!el) return false;
                     if (el.tagName === 'IMG') return true;
                     if (el.classList && el.classList.contains('fm-changed')) return true;
                     if (el.classList && el.classList.contains('image-diff-block')) return true;
                     if (el.textContent && el.textContent.trim().length > 0) return true;
                     if (el.querySelector && el.querySelector('img')) return true;
                     if (el.querySelector && el.querySelector('.image-diff-block')) return true;
                     if (el.querySelector && el.querySelector('table')) return true;

                     // Explicitly allow checkboxes to be navigated to
                     if (el.tagName === 'INPUT' && el.type === 'checkbox') return true;
                     if (el.querySelector && el.querySelector('input[type="checkbox"]')) return true;

                     // Explicitly allow complex blocks
                     if (el.querySelector && (el.querySelector('pre') || el.querySelector('.mermaid') || el.querySelector('.katex-block'))) return true;
                     return false;
                };

                // Helper to promote inline changes to visual blocks that cannot be represented well
                // by their inner diff nodes alone.
                const getComplexContainer = (el) => {
                  // Case 1: The change is inside a complex visual block like Mermaid or KaTeX.
                  // Table and stable code-block diffs stay granular so the ruler and selection can stay local.
                  const ancestor = el.closest('.mermaid') || el.closest('.katex-block') || el.closest('svg') || el.closest('.code-block-wrapper');
                    if (ancestor) return ancestor;

                  // Case 2: The change wraps a complex visual block (e.g. a new code block or diagram added)
                  // We prefer the child container for highlighting as it's the visual element.
                    if (el.querySelector) {
                     let child = el.querySelector('.code-block-wrapper') || el.querySelector('pre') || el.querySelector('.mermaid') || el.querySelector('.katex-block');
                         if (!child) {
                             // Only treat SVG as complex if it's NOT an alert icon
                             const svg = el.querySelector('svg');
                             // Check if SVG is inside an alert title
                             if (svg && !svg.closest('.markdown-alert-title')) {
                                 child = svg;
                             }
                         }
                         if (child) return child;
                    }
                    return null;
                };

                // Track which visual containers have already been added per pane and change kind.
                const seenContainers = new WeakMap();

                const processNodeList = (nodes, pane) => {
                    const results = [];
                    const isMarpMode = document.body.classList.contains('marp-mode');
                    nodes.forEach(el => {
                        // In Marp mode, elements inside sections might have null offsetParent due to 
                        // scaling or transformations. Check visibility more leniently.
                        if (el.offsetParent === null) {
                            if (!isMarpMode || !el.closest('.marp-slide-wrapper')) return;
                        }
                        if (el.offsetParent === null) {
                            if (!isMarpMode || !el.closest('.marp-slide-wrapper')) return;
                        }
                        const kind = getChangeKind(el);
                        
                    // Check for visual containers (tables, Mermaid, math)
                        const container = getComplexContainer(el);
                        if (container) {
                      const paneKey = pane === leftPane ? 'left' : 'right';
                      const seenKeys = seenContainers.get(container) || new Set();
                      const seenKey = paneKey + ':' + (kind || 'change');
                      if (!seenKeys.has(seenKey)) {
                        seenKeys.add(seenKey);
                        seenContainers.set(container, seenKeys);
                                results.push({
                                    el: container,
                                    top: getRelativeTop(container, pane),
                                    ratio: getRatio(container, pane),
                          pane: pane,
                          kind: kind
                                });
                            }
                            return; // Skip individual element
                        }

                        if (isMeaningfulChange(el)) {
                            results.push({
                                el: el,
                                top: getRelativeTop(el, pane),
                                ratio: getRatio(el, pane),
                        pane: pane,
                        kind: kind
                            });
                        }
                    });
                    return results;
                };

                const getRatio = (el, pane) => {
                    const top = getRelativeTop(el, pane);
                    const height = pane.scrollHeight;
                    return height > 0 ? top / height : 0;
                };

                let all = [];

                if (isInline) {
                  const changes = rightContent.querySelectorAll('ins, del, .fm-new.fm-changed, .fm-old.fm-changed, .image-diff-block');
                    all = processNodeList(changes, rightPane);
                } else {
                    // Split Mode
                  const leftDels = leftContent.querySelectorAll('del, .fm-old.fm-changed, .image-diff-block');
                  const rightIns = rightContent.querySelectorAll('ins, .fm-new.fm-changed, .image-diff-block');
                    
                    all = [
                        ...processNodeList(leftDels, leftPane),
                        ...processNodeList(rightIns, rightPane)
                    ];
                }
                
                // Filter invisible items (height 0)
                all = all.filter(item => item.el.getBoundingClientRect().height > 0);

                all.sort((a, b) => {
                    if (isNaN(a.ratio) && isNaN(b.ratio)) return 0;
                    if (isNaN(a.ratio)) return 1;
                    if (isNaN(b.ratio)) return -1;

                    const diff = a.ratio - b.ratio;
                    if (Math.abs(diff) < 0.001) {
                        // Stable sort for close items
                        const samePane = a.pane === b.pane;
                        if (samePane) {
                            return a.top - b.top;
                        }
                        
                        const isAFm = a.el.classList.contains('fm-old') || a.el.classList.contains('fm-new');
                        const isBFm = b.el.classList.contains('fm-old') || b.el.classList.contains('fm-new');
                        if (isAFm && !isBFm) return -1;
                        if (!isAFm && isBFm) return 1;
                        return 0; 
                    }
                    return diff;
                });
                changeElements = all;
            
    
            // Grouping Logic
            // This entire block is inside the try-catch for safety
            
            if (changeElements.length > 0) {
                const groups = [];
                let currentGroup = [];
                
                changeElements.forEach((item, index) => {
                    if (index === 0) {
                        currentGroup.push(item);
                        return;
                    }
                    
                    const prev = changeElements[index - 1];
                    let isSameGroup = false;

                    // 1. Strict Pane Check
                    if (item.pane === prev.pane) {
                        const prevRect = prev.el.getBoundingClientRect();
                        const prevBottom = prev.top + prevRect.height;
                        const gap = item.top - prevBottom;
                        
                        // Strict check < 8px
                        if (gap < 8) {
                            isSameGroup = true;
                        }
                    }
                    
                    if (isSameGroup) {
                        currentGroup.push(item);
                    } else {
                        groups.push(currentGroup);
                        currentGroup = [item];
                    }
                });
                
                if (currentGroup.length > 0) groups.push(currentGroup);
                changeElements = groups;
                
                // Restore Selection
                if (oldSelectedLine) {
                    let newIndex = -1;
                    for (let i = 0; i < changeElements.length; i++) {
                        const match = changeElements[i].some(item => {
                            const el = item.el || item;
                            return item.pane === oldSelectedPane && getElementLine(el) === oldSelectedLine;
                        });
                        if (match) {
                            newIndex = i;
                            break;
                        }
                    }
                    // Fallback to strict DOM element comparison if line matching fails
                    if (newIndex === -1 && oldSelectedEl) {
                        for (let i = 0; i < changeElements.length; i++) {
                            if (changeElements[i].some(item => (item.el || item) === oldSelectedEl)) {
                                newIndex = i;
                                break;
                            }
                        }
                    }
                    if (newIndex >= 0) {
                        currentChangeIndex = newIndex;
                        // Re-apply highlight (including kind class) without scrolling
                        applySelectedGroupClasses(changeElements[currentChangeIndex]);
                        updateStatus();
                    } else {
                        statusMsg.textContent = t("Found {0} groups", changeElements.length);
                    }
                } else if (oldSelectedEl) {
                    let newIndex = -1;
                    for (let i = 0; i < changeElements.length; i++) {
                        if (changeElements[i].some(item => (item.el || item) === oldSelectedEl)) {
                            newIndex = i;
                            break;
                        }
                    }
                    if (newIndex >= 0) {
                        currentChangeIndex = newIndex;
                        // Re-apply highlight (including kind class) without scrolling
                        applySelectedGroupClasses(changeElements[currentChangeIndex]);
                        updateStatus();
                    } else {
                        statusMsg.textContent = t("Found {0} groups", changeElements.length);
                    }
                } else {
                    statusMsg.textContent = t("Found {0} groups", changeElements.length);
                }
                statusMsg.style.color = '';
            } else {
                statusMsg.textContent = t("No changes found");
            }
            } catch (e) {
                console.error(e);
                statusMsg.textContent = t("Error: {0}", e.message);
                statusMsg.style.color = 'red';
            }
            updateOverviewRuler();
        }

        const getItemTop = (item, pane) => {
          if (!item || !pane) return 0;
          const liveTop = item.el ? getRelativeTop(item.el, pane) : NaN;
          if (!Number.isNaN(liveTop) && liveTop > 0) {
            return liveTop;
          }

          return item.top || 0;
        };

        const getGroupPaneMetrics = (group, pane) => {
          const groupItems = Array.isArray(group) ? group : [group];
          const paneItems = groupItems.filter(item => item.pane === pane);
          if (paneItems.length === 0) return null;

          const tops = paneItems.map(item => getItemTop(item, pane));
          const bottoms = paneItems.map(item => getItemTop(item, pane) + getVisualChangeHeight(item.el));
          const top = Math.max(0, Math.min(...tops));
          const bottom = Math.min(pane.scrollHeight, Math.max(...bottoms));

          return {
            paneItems,
            top,
            bottom,
            height: Math.max(bottom - top, 0),
          };
        };

        const getGroupTargetScrollTop = (groupMetrics, pane) => {
          if (!groupMetrics || !pane) return 0;

          const paneHeight = pane.clientHeight;
          const scrollRange = Math.max(pane.scrollHeight - paneHeight, 0);
          const rawTargetScrollTop = groupMetrics.height >= paneHeight
            ? groupMetrics.top
            : groupMetrics.top - ((paneHeight - groupMetrics.height) / 2);

          return Math.min(Math.max(0, rawTargetScrollTop), scrollRange);
        };

        const getGroupIndicatorStartScrollTop = (groupMetrics, pane) => {
          if (!groupMetrics || !pane) return 0;

          const scrollRange = Math.max(pane.scrollHeight - pane.clientHeight, 0);
          const rawIndicatorScrollTop = Math.max(groupMetrics.top, 0);

          return Math.min(rawIndicatorScrollTop, scrollRange);
        };

        function updateOverviewRuler() {
          updateOverviewRulerVisibility();

          const drawRuler = (pane, ruler, groups) => {
                ruler.innerHTML = '';
                const paneHeight = pane.scrollHeight;
                if (paneHeight <= 0) return;

                const rulerHeight = ruler.clientHeight;
                if (rulerHeight === 0) return;

                const scrollRange = Math.max(paneHeight - pane.clientHeight, 0);
                const thumbHeightPx = scrollRange > 0
                  ? Math.max((pane.clientHeight / paneHeight) * rulerHeight, 0)
                  : rulerHeight;
                const thumbTravelPx = Math.max(rulerHeight - thumbHeightPx, 0);

                const getOverviewOffset = (offset) => {
                  const clampedOffset = Math.min(Math.max(offset, 0), scrollRange);
                  if (scrollRange > 0) {
                    return (clampedOffset / scrollRange) * thumbTravelPx;
                  }

                  return 0;
                };

                const getOverviewSpan = (span) => {
                  const maxSpan = scrollRange > 0 ? scrollRange : paneHeight;
                  if (maxSpan <= 0) return 0;

                  const clampedSpan = Math.min(Math.max(span, 0), maxSpan);
                  return scrollRange > 0
                    ? (clampedSpan / maxSpan) * thumbTravelPx
                    : (clampedSpan / maxSpan) * rulerHeight;
                };

                groups.forEach(group => {
                  const groupMetrics = getGroupPaneMetrics(group, pane);
                  if (!groupMetrics) return;
                  const { paneItems, height } = groupMetrics;

                  const hasIns = paneItems.some(item => item.kind === 'ins');
                  const hasDel = paneItems.some(item => item.kind === 'del');
                  const hasMod = paneItems.some(item => item.kind === 'mod');
                  const markerKind = (hasMod || (hasIns && hasDel)) ? 'mod' : hasIns ? 'ins' : hasDel ? 'del' : null;
                  if (!markerKind) return;

                  const markerHeightPx = Math.min(
                    Math.max(getOverviewSpan(height), 2),
                    rulerHeight,
                  );
                  const indicatorStartScrollTop = getGroupIndicatorStartScrollTop(groupMetrics, pane);
                  const markerTopPx = Math.min(
                    Math.max(getOverviewOffset(indicatorStartScrollTop), 0),
                    Math.max(rulerHeight - markerHeightPx, 0),
                  );

                  const marker = document.createElement('div');
                  marker.className = 'overview-marker ' + markerKind;
                  marker.style.top = markerTopPx + 'px';
                  marker.style.height = markerHeightPx + 'px';
                  ruler.appendChild(marker);
                });
            };

            if (isInline) {
              drawRuler(rightPane, rightRuler, changeElements);
            } else {
              drawRuler(leftPane, leftRuler, changeElements);
              drawRuler(rightPane, rightRuler, changeElements);
            }
        }

        const handleRulerClick = (e, pane) => {
            hasUserInteracted = true;
            const ruler = e.currentTarget;
            const rect = ruler.getBoundingClientRect();
            const clickY = e.clientY - rect.top;
            const scrollRange = Math.max(pane.scrollHeight - pane.clientHeight, 0);
            if (scrollRange <= 0) {
              pane.scrollTop = 0;
              return;
            }

            const thumbHeightPx = Math.max((pane.clientHeight / pane.scrollHeight) * rect.height, 0);
            const thumbTravelPx = Math.max(rect.height - thumbHeightPx, 0);
            const thumbTopY = Math.min(Math.max(clickY, 0), thumbTravelPx);
            pane.scrollTop = thumbTravelPx > 0
              ? (thumbTopY / thumbTravelPx) * scrollRange
              : 0;
        };

        leftRuler.addEventListener('click', (e) => handleRulerClick(e, leftPane));
        rightRuler.addEventListener('click', (e) => handleRulerClick(e, rightPane));

        ${blameScript}

        // --- Layout Stability ---
        let resizeTimeout;
        let layoutRefreshTimeout;
        let layoutStabilizeFrame = 0;
        let layoutRefreshQueued = false;
        let layoutRefreshRunning = false;
        let asyncLayoutRefreshShortTimeout;
        let asyncLayoutRefreshLongTimeout;
        const flushPaneLayout = (pane) => {
          void pane.scrollHeight;
          void pane.scrollWidth;
          pane.getBoundingClientRect();
        };
        const measureLayout = () => {
          return [
            leftPane.scrollHeight,
            leftPane.clientHeight,
            leftPane.scrollWidth,
            leftPane.clientWidth,
            leftContent.scrollHeight,
            leftContent.scrollWidth,
            rightPane.scrollHeight,
            rightPane.clientHeight,
            rightPane.scrollWidth,
            rightPane.clientWidth,
            rightContent.scrollHeight,
            rightContent.scrollWidth,
            document.documentElement.clientHeight,
            document.documentElement.clientWidth,
          ].join(':');
        };
        const refreshGhostLayout = () => {
          if (!isInline) {
            cleanupGhosts();
          }
        };
        const refreshLayout = () => {
          flushPaneLayout(leftPane);
          flushPaneLayout(rightPane);
          collectChanges();
        };
        const stabilizeLayout = () => {
          if (layoutRefreshRunning) {
            layoutRefreshQueued = true;
            noteRuntimeEvent('stabilize-queued');
            return;
          }

          layoutRefreshRunning = true;
          layoutRefreshQueued = false;
          noteRuntimeEvent('stabilize-start');

          flushPaneLayout(leftContent);
          flushPaneLayout(rightContent);
          if (layoutStabilizeFrame) {
            cancelAnimationFrame(layoutStabilizeFrame);
            layoutStabilizeFrame = 0;
          }

          let stableFrames = 0;
          let remainingFrames = 24;
          let previousMetrics = '';

          const step = () => {
            refreshLayout();
            const metrics = measureLayout();
            if (metrics === previousMetrics) {
              stableFrames += 1;
            } else {
              previousMetrics = metrics;
              stableFrames = 0;
            }

            remainingFrames -= 1;
            if (stableFrames >= 2 || remainingFrames <= 0) {
              layoutStabilizeFrame = 0;
              layoutRefreshRunning = false;
              noteRuntimeEvent('stabilize-complete', {
                stableFrames,
                remainingFrames,
              });
              emitRuntimeDiagnostics('stabilize-complete', {
                stableFrames,
                remainingFrames,
              });
              applySavedScrollPosition();
              if (layoutRefreshQueued) {
                layoutRefreshQueued = false;
                stabilizeLayout();
              }
              return;
            }

            layoutStabilizeFrame = requestAnimationFrame(step);
          };

          layoutStabilizeFrame = requestAnimationFrame(step);
        };
        const scheduleLayoutRefresh = (delay = 0) => {
          clearTimeout(layoutRefreshTimeout);
          noteRuntimeEvent('schedule-layout-refresh', { delay });
          layoutRefreshTimeout = setTimeout(() => {
            stabilizeLayout();
          }, delay);
        };
        const scheduleAsyncLayoutRefresh = () => {
          noteRuntimeEvent('schedule-async-layout-refresh');
          refreshGhostLayout();
          scaleSlides();
          scheduleLayoutRefresh();

          clearTimeout(asyncLayoutRefreshShortTimeout);
          clearTimeout(asyncLayoutRefreshLongTimeout);

          asyncLayoutRefreshShortTimeout = setTimeout(() => {
            refreshGhostLayout();
            scheduleLayoutRefresh();
          }, 180);
          asyncLayoutRefreshLongTimeout = setTimeout(() => {
            refreshGhostLayout();
            scheduleLayoutRefresh();
          }, 700);
        };
        const onResize = () => {
          clearTimeout(resizeTimeout);
          resizeTimeout = setTimeout(() => {
            scheduleLayoutRefresh();
          }, 120);
        };

        if (window.ResizeObserver) {
          const contentHeights = new WeakMap();
          const contentResizeObserver = new ResizeObserver((entries) => {
            const heightChanged = entries.some((entry) => {
              const nextHeight = entry.contentRect.height;
              const previousHeight = contentHeights.get(entry.target);
              contentHeights.set(entry.target, nextHeight);
              return previousHeight === undefined || Math.abs(previousHeight - nextHeight) > 0.5;
            });

            if (heightChanged) {
              noteRuntimeEvent('content-resize', { entries: entries.length });
              scheduleAsyncLayoutRefresh();
            }
          });
          contentResizeObserver.observe(leftContent);
          contentResizeObserver.observe(rightContent);
        }

        window.addEventListener('resize', onResize);

        const contentObserver = new MutationObserver((mutations) => {
          if (
            mutations.some(
              (mutation) =>
                (mutation.type === 'childList' &&
                  (mutation.addedNodes.length > 0 || mutation.removedNodes.length > 0)) ||
                mutation.type === 'attributes',
            )
          ) {
            noteRuntimeEvent('content-mutation', { count: mutations.length });
            scheduleLayoutRefresh();
          }
        });
        contentObserver.observe(leftContent, {
          attributes: true,
          attributeFilter: ['data-processed', 'height', 'src', 'viewBox', 'width'],
          childList: true,
          subtree: true,
        });
        contentObserver.observe(rightContent, {
          attributes: true,
          attributeFilter: ['data-processed', 'height', 'src', 'viewBox', 'width'],
          childList: true,
          subtree: true,
        });

        function initMdxTabs() {
            const containers = document.querySelectorAll('.mdx-tabs-container');
            containers.forEach((container) => {
                const existingTabBar = Array.from(container.children).find(
                    ch => ch.classList && ch.classList.contains('mdx-tab-bar'),
                );
                const prevActiveBtn = existingTabBar
                    ? existingTabBar.querySelector('.mdx-tab-button.active')
                    : null;
                const prevActiveVal = prevActiveBtn
                    ? prevActiveBtn.getAttribute('data-value')
                    : null;
                if (existingTabBar) {
                    existingTabBar.remove();
                }

                const allDirectContents = Array.from(container.querySelectorAll('.mdx-tab-content'))
                    .filter(el => el.closest('.mdx-tabs-container') === container);
                allDirectContents.forEach(c => c.classList.remove('active'));

                const isInlineMode = document.body.classList.contains('inline-mode');
                const ownerPane = getContainingPane(container);
                const contents = allDirectContents.filter(el => {
                    if (!isInlineMode) {
                        if (ownerPane === leftPane && el.closest('ins')) return false;
                        if (ownerPane === rightPane && el.closest('del')) return false;
                    }
                    return true;
                });
                if (contents.length === 0) return;

                const tabBar = document.createElement('div');
                tabBar.className = 'mdx-tab-bar';

                const hasPrevMatch = prevActiveVal !== null &&
                    contents.some((c, i) => (c.getAttribute('data-value') || String(i)) === prevActiveVal);
                const hasDefaultAttr = contents.some(c => c.getAttribute('data-default') === 'true');

                contents.forEach((content, contentIdx) => {
                    const label = content.getAttribute('data-label') || 'Tab';
                    const val = content.getAttribute('data-value') || String(contentIdx);
                    const isDefault = content.getAttribute('data-default') === 'true';

                    const button = document.createElement('button');
                    button.className = 'mdx-tab-button';
                    button.textContent = label;
                    button.setAttribute('data-value', val);

                    button.onclick = (e) => {
                        e.stopPropagation();
                        tabBar.querySelectorAll('.mdx-tab-button').forEach(btn => btn.classList.remove('active'));
                        contents.forEach(c => c.classList.remove('active'));

                        button.classList.add('active');
                        content.classList.add('active');

                        if (content.querySelector('.mermaid[data-original-content]')) {
                            requestAnimationFrame(() => fixMermaid(content));
                        }
                        scheduleAsyncLayoutRefresh();
                    };

                    tabBar.appendChild(button);

                    const shouldActivate = hasPrevMatch
                        ? val === prevActiveVal
                        : (isDefault || (contentIdx === 0 && !hasDefaultAttr));
                    if (shouldActivate) {
                        button.classList.add('active');
                        content.classList.add('active');
                    }
                });

                container.insertBefore(tabBar, container.firstChild);
            });
        }

        window.addEventListener('load', () => {
          noteRuntimeEvent('window-load');
          scheduleAsyncLayoutRefresh();
        });
        window.setTimeout(() => {
          noteRuntimeEvent('startup-watchdog');
          emitRuntimeDiagnostics('startup-watchdog', { timeoutMs: 1500 }, { force: true });
        }, 1500);

        function scrollToChange(index) {
            if (index < 0 || index >= changeElements.length) return;
            
            // Remove previous highlight
          document.querySelectorAll('.selected-change, .selected-ins, .selected-del, .selected-mod').forEach(clearSelectedChangeClasses);
            
            const group = changeElements[index];
            if (!group || group.length === 0) return;

            const firstItem = group[0];
            const targetPane = firstItem.pane || rightPane; // Default to right pane for inline
            const groupMetrics = getGroupPaneMetrics(group, targetPane);
            if (!groupMetrics) return;
            
            // Apply persistent highlight
            applySelectedGroupClasses(group);

            const targetScrollTop = getGroupTargetScrollTop(groupMetrics, targetPane);
            targetPane.scrollTop = targetScrollTop;

            // Sync the other pane using anchored block mapping to keep side-by-side aligned
            if (!isInline) {
                const otherPane = targetPane === leftPane ? rightPane : leftPane;
                const mappedTop = mapPaneScrollTop(targetPane, otherPane, targetPane.scrollTop);
                if (Math.abs(otherPane.scrollTop - mappedTop) > 0.5) {
                    otherPane.scrollTop = mappedTop;
                    markMirroredScroll(otherPane);
                }
            }

            // Force immediate breadcrumb update after jump
            updateBreadcrumbs(targetPane, targetPane === leftPane ? leftBreadcrumbs : rightBreadcrumbs);
            if (!isInline) {
                const otherPane = targetPane === leftPane ? rightPane : leftPane;
                updateBreadcrumbs(otherPane, otherPane === leftPane ? leftBreadcrumbs : rightBreadcrumbs);
            }
        }

        function goNext() {
            hasUserInteracted = true;
            if (!changeElements || changeElements.length === 0) collectChanges();
            if (changeElements.length === 0) return;

            currentChangeIndex++;
            if (currentChangeIndex >= changeElements.length) {
                currentChangeIndex = 0; 
            }
            scrollToChange(currentChangeIndex);
            updateStatus();
        }

        function goPrev() {
            hasUserInteracted = true;
            if (!changeElements || changeElements.length === 0) collectChanges();
            if (changeElements.length === 0) return;

            currentChangeIndex--;
            if (currentChangeIndex < 0) {
                currentChangeIndex = changeElements.length - 1;
            }
            scrollToChange(currentChangeIndex);
            updateStatus();
        }
        
        function updateStatus() {
             statusMsg.textContent = t("Change {0} of {1}", currentChangeIndex + 1, changeElements.length);
        }


        // --- Scroll Sync ---
        let activePane = null;
        let mirroredScrollStateClearFrame = 0;
        const mirroredScrollState = new WeakMap();

        const clearMirroredScrollState = () => {
          mirroredScrollState.delete(leftPane);
          mirroredScrollState.delete(rightPane);
        };

        const scheduleMirroredScrollStateClear = () => {
          if (mirroredScrollStateClearFrame) {
            cancelAnimationFrame(mirroredScrollStateClearFrame);
          }

          mirroredScrollStateClearFrame = requestAnimationFrame(() => {
            mirroredScrollStateClearFrame = requestAnimationFrame(() => {
              clearMirroredScrollState();
              mirroredScrollStateClearFrame = 0;
            });
          });
        };

        const markMirroredScroll = (pane) => {
          mirroredScrollState.set(pane, {
            top: pane.scrollTop,
            left: pane.scrollLeft,
          });
          scheduleMirroredScrollStateClear();
        };

        const shouldIgnoreMirroredScroll = (pane) => {
          const state = mirroredScrollState.get(pane);
          if (!state) {
            return false;
          }

          const sameVertical = Math.abs(pane.scrollTop - state.top) <= 0.5;
          const sameHorizontal = Math.abs(pane.scrollLeft - state.left) <= 0.5;

          if (!sameVertical || !sameHorizontal) {
            return false;
          }

          mirroredScrollState.delete(pane);
          return true;
        };

        let cachedScrollAnchorKey = '';
        let cachedScrollAnchors = [];

        const getScrollAnchorPairs = () => {
          const leftChildren = Array.from(leftContent.children).filter(
            el => !el.classList || !el.classList.contains('fold-placeholder'),
          );
          const rightChildren = Array.from(rightContent.children).filter(
            el => !el.classList || !el.classList.contains('fold-placeholder'),
          );
          const cacheKey = [
            leftPane.scrollHeight,
            rightPane.scrollHeight,
            leftPane.clientWidth,
            rightPane.clientWidth,
            leftChildren.length,
            rightChildren.length,
          ].join(':');
          if (cacheKey === cachedScrollAnchorKey) {
            return cachedScrollAnchors;
          }

          const pairs = [];
          const count = Math.min(leftChildren.length, rightChildren.length);

          for (let i = 0; i < count; i++) {
            const leftEl = leftChildren[i];
            const rightEl = rightChildren[i];
            if (leftEl.offsetHeight <= 0 || rightEl.offsetHeight <= 0) {
              continue;
            }
            const leftTop = getRelativeTop(leftEl, leftPane);
            const rightTop = getRelativeTop(rightEl, rightPane);
            const leftHeight = leftEl.getBoundingClientRect().height;
            const rightHeight = rightEl.getBoundingClientRect().height;
            if (leftHeight <= 0 || rightHeight <= 0) {
              continue;
            }
            pairs.push({
              leftTop,
              leftBottom: leftTop + leftHeight,
              rightTop,
              rightBottom: rightTop + rightHeight,
            });
          }

          cachedScrollAnchorKey = cacheKey;
          cachedScrollAnchors = pairs;
          return pairs;
        };

        const mapPaneScrollTop = (sourcePane, targetPane, sourceScrollTop) => {
          const sourceMax = sourcePane.scrollHeight - sourcePane.clientHeight;
          const targetMax = targetPane.scrollHeight - targetPane.clientHeight;
          if (sourceMax <= 0 || targetMax <= 0) {
            return targetPane.scrollTop;
          }
          if (sourceScrollTop <= 2) {
            return 0;
          }
          if (sourceScrollTop >= sourceMax - 2) {
            return targetMax;
          }

          const anchors = getScrollAnchorPairs();
          if (anchors.length === 0) {
            const percentage = sourceScrollTop / sourceMax;
            return percentage * targetMax;
          }

          const sourceIsLeft = sourcePane === leftPane;
          const points = [{ s: 0, t: 0 }];
          for (let i = 0; i < anchors.length; i++) {
            const a = anchors[i];
            const sTop = sourceIsLeft ? a.leftTop : a.rightTop;
            const tTop = sourceIsLeft ? a.rightTop : a.leftTop;
            const sBot = sourceIsLeft ? a.leftBottom : a.rightBottom;
            const tBot = sourceIsLeft ? a.rightBottom : a.leftBottom;

            const prev = points[points.length - 1];
            if (sTop >= prev.s && tTop >= prev.t) {
              points.push({ s: sTop, t: tTop });
            }
            const prev2 = points[points.length - 1];
            if (sBot > prev2.s && tBot >= prev2.t) {
              points.push({ s: sBot, t: tBot });
            }
          }
          const last = points[points.length - 1];
          if (sourceMax > last.s && targetMax >= last.t) {
            points.push({ s: sourceMax, t: targetMax });
          } else if (sourceMax >= last.s) {
            points[points.length - 1] = { s: sourceMax, t: targetMax };
          }

          let lo = 0;
          let hi = points.length - 2;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const p0 = points[mid];
            const p1 = points[mid + 1];
            if (sourceScrollTop < p0.s) {
              hi = mid - 1;
            } else if (sourceScrollTop > p1.s) {
              lo = mid + 1;
            } else {
              const span = p1.s - p0.s;
              const ratio = span > 0 ? (sourceScrollTop - p0.s) / span : 0;
              return Math.min(Math.max(0, p0.t + ratio * (p1.t - p0.t)), targetMax);
            }
          }

          const percentage = sourceScrollTop / sourceMax;
          return percentage * targetMax;
        };

        const syncScroll = (sourcePane, targetPane) => {
            // Only sync if the source is the one being actively scrolled by user
            if (!activePane) activePane = sourcePane; 
            if (activePane !== sourcePane) {
                return;
            }

              // Specialized sync for Marp slides
              if (document.body.classList.contains('marp-mode') && !isInline) {
                syncScrollMarp(sourcePane, targetPane);
                return;
            }

              const sourceMax = sourcePane.scrollHeight - sourcePane.clientHeight;
              const targetMax = targetPane.scrollHeight - targetPane.clientHeight;
              const sourceHorizontalMax = sourcePane.scrollWidth - sourcePane.clientWidth;
              const targetHorizontalMax = targetPane.scrollWidth - targetPane.clientWidth;
              let shouldMarkTargetScroll = false;

              if (sourceMax > 0 && targetMax > 0) {
                const targetScrollTop = mapPaneScrollTop(
                  sourcePane,
                  targetPane,
                  sourcePane.scrollTop,
                );

                if (Math.abs(targetPane.scrollTop - targetScrollTop) > 0.5) {
                  targetPane.scrollTop = targetScrollTop;
                  shouldMarkTargetScroll = true;
                }
              }

              if (sourceHorizontalMax > 0 && targetHorizontalMax > 0) {
                let targetScrollLeft = 0;
                if (sourcePane.scrollLeft <= 2) {
                  targetScrollLeft = 0;
                } else if (sourcePane.scrollLeft >= sourceHorizontalMax - 2) {
                  targetScrollLeft = targetHorizontalMax;
                } else {
                  const percentage = sourcePane.scrollLeft / sourceHorizontalMax;
                  targetScrollLeft = percentage * targetHorizontalMax;
                }

                if (Math.abs(targetPane.scrollLeft - targetScrollLeft) > 0.5) {
                  targetPane.scrollLeft = targetScrollLeft;
                  shouldMarkTargetScroll = true;
                }
              }

              if (shouldMarkTargetScroll) {
                markMirroredScroll(targetPane);
              }
        };

        const isVisibleMarpSection = (section, pane) => {
            if (!section || !section.isConnected) return false;
            if (section.classList.contains('footnotes')) return false;
            if (section.parentElement && section.parentElement.closest('section')) return false;
            if (!isInline && pane) {
                if (pane === leftPane && section.closest('ins')) return false;
                if (pane === rightPane && section.closest('del')) return false;
            }
            if (section.closest('.ghost-hidden, .folded-region-item')) return false;
            const style = window.getComputedStyle(section);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
            const rect = section.getBoundingClientRect();
            return rect.height > 0 && rect.width > 0;
        };

        const syncScrollMarp = (sourcePane, targetPane) => {
            const sourceSections = Array.from(sourcePane.querySelectorAll('section')).filter(s => isVisibleMarpSection(s, sourcePane));
            const targetSections = Array.from(targetPane.querySelectorAll('section')).filter(s => isVisibleMarpSection(s, targetPane));
            
            if (sourceSections.length === 0 || targetSections.length === 0) return;

            // Find the slide that is most visible at the top
            const sourceScrollTop = sourcePane.scrollTop;
            let currentSlideIndex = 0;
            const paneRect = sourcePane.getBoundingClientRect();
            
            for (let i = 0; i < sourceSections.length; i++) {
                const rect = sourceSections[i].getBoundingClientRect();
                const relativeTop = rect.top - paneRect.top;
                
                // If the slide center is below the top of the viewport, it's our current slide
                // Or if it's the last slide, we must pick it.
                if (relativeTop + rect.height / 2 > 0 || i === sourceSections.length - 1) {
                    currentSlideIndex = i;
                    break;
                }
            }

            // Sync to the matching (or clamped) visible slide index in target
            const targetSlideIndex = Math.min(Math.max(0, currentSlideIndex), targetSections.length - 1);
            if (currentSlideIndex >= 0 && targetSlideIndex >= 0 && targetSlideIndex < targetSections.length) {
                const sourceSlide = sourceSections[currentSlideIndex];
                const targetSlide = targetSections[targetSlideIndex];
                
                const sourceSlideTop = getRelativeTop(sourceSlide, sourcePane);
                const sourceRelativePosInSlide = sourceScrollTop - sourceSlideTop;
                
                const targetSlideTop = getRelativeTop(targetSlide, targetPane);
                const desiredScrollTop = targetSlideTop + sourceRelativePosInSlide;

                if (Math.abs(targetPane.scrollTop - desiredScrollTop) > 0.5) {
                    targetPane.scrollTop = desiredScrollTop;
                    markMirroredScroll(targetPane);
                }
            }
        };

        const scaleSlides = () => {
             const isMarp = document.body.classList.contains('marp-mode');
             if (isMarp) {
                 const panes = isInline ? [rightPane] : [leftPane, rightPane];
                 panes.forEach(pane => {
                     if (!pane || pane.clientWidth <= 0) return;
                     const sections = Array.from(pane.querySelectorAll('section')).filter(s => {
                         if (s.classList.contains('footnotes')) return false;
                         if (s.parentElement && s.parentElement.closest('section')) return false;
                         return true;
                     });
                     if (sections.length === 0) return;
                     
                     const containerWidth = Math.max(0, pane.clientWidth - 40); // Subtract padding
                     const baseWidth = 1280; // Marp default width
                     const scale = Math.max(0.05, Math.min(1, containerWidth / baseWidth));
                     
                     sections.forEach(s => {
                         s.style.width = baseWidth + 'px';
                         s.style.transform = 'scale(' + scale + ')';
                         
                         // Center the scaled slide
                         const scaledWidth = baseWidth * scale;
                         const offset = (pane.clientWidth - scaledWidth) / 2;
                         s.style.position = 'relative';
                         s.style.left = Math.max(0, offset) + 'px';
    
                         // Adjust container height to match scaled height for single-slide wrappers only
                         const scaledHeight = (baseWidth * 9/16) * scale;
                         const parent = s.parentElement;
                         if (
                             parent &&
                             !parent.classList.contains('marpit') &&
                             !parent.classList.contains('marp') &&
                             !parent.classList.contains('pane') &&
                             parent.id !== 'left-content' &&
                             parent.id !== 'right-content'
                         ) {
                             parent.style.height = (scaledHeight + 20) + 'px'; // + margin
                         }
                     });
                 });
             }

             // Ensure Playwright proceeds by setting the scaling status
             // This must be set if there is even a HINT that this is a Marp test
             document.body.setAttribute('data-marp-scaled', 'true');
        };

        const updateBreadcrumbs = (pane, container) => {
            if (document.body.classList.contains('marp-mode')) {
                container.style.display = 'none';
                return;
            }
            container.style.display = 'flex';
            
            const headings = Array.from(pane.querySelectorAll('h1, h2, h3, h4, h5, h6'))
                .filter(el => el.offsetParent !== null);
            
            if (headings.length === 0) {
                container.innerHTML = '<span class="breadcrumb-item">' + t("No headings") + '</span>';
                return;
            }

            let activeHeading = null;
            // Use a larger threshold (1/4 of viewport) so that if we jump to a diff
            // near a heading, it still picks up that heading context.
            const threshold = pane.clientHeight / 4; 
            
            for (let i = headings.length - 1; i >= 0; i--) {
                const el = headings[i];
                const top = getRelativeTop(el, pane);
                if (top - pane.scrollTop <= threshold) {
                    activeHeading = el;
                    break;
                }
            }

            if (!activeHeading) {
                // Before first heading
                container.innerHTML = '';
                const topItem = document.createElement('span');
                topItem.className = 'breadcrumb-item';
                topItem.textContent = t("Top");
                topItem.onclick = () => {
                    pane.scrollTop = 0;
                };
                container.appendChild(topItem);
                return;
            }

            // Build path
            const path = [activeHeading];
            const activeLevel = parseInt(activeHeading.tagName[1], 10);
            let currentLevel = activeLevel;

            // Search backwards for parents
            const headIdx = headings.indexOf(activeHeading);
            for (let i = headIdx - 1; i >= 0; i--) {
                const h = headings[i];
                const level = parseInt(h.tagName[1], 10);
                if (level < currentLevel) {
                    path.unshift(h);
                    currentLevel = level;
                }
                if (currentLevel === 1) break;
            }

            container.innerHTML = '';
            path.forEach((h, i) => {
                if (i > 0) {
                    const sep = document.createElement('span');
                    sep.className = 'breadcrumb-separator';
                    sep.textContent = '›';
                    container.appendChild(sep);
                }
                const item = document.createElement('span');
                item.className = 'breadcrumb-item';
                item.textContent = h.innerText.replace(/[\\n\\t]/g, ' ').trim();
                item.onclick = (e) => {
                    e.stopPropagation();
                    hasUserInteracted = true;
                    const targetTop = getRelativeTop(h, pane);
                    pane.scrollTop = targetTop - 5; 
                };
                container.appendChild(item);
            });
        };

        const setActive = (pane) => {
            activePane = pane;
        };
        
        // Track mouse/touch to determine which pane should be the 'Master'
        leftPane.addEventListener('mouseenter', () => setActive(leftPane));
        rightPane.addEventListener('mouseenter', () => setActive(rightPane));
        leftPane.addEventListener('pointerdown', () => setActive(leftPane));
        rightPane.addEventListener('pointerdown', () => setActive(rightPane));
        leftPane.addEventListener('touchstart', () => setActive(leftPane), { passive: true });
        rightPane.addEventListener('touchstart', () => setActive(rightPane), { passive: true });
        leftPane.addEventListener('wheel', () => setActive(leftPane), { passive: true });
        rightPane.addEventListener('wheel', () => setActive(rightPane), { passive: true });

        const markUserInteraction = () => {
            hasUserInteracted = true;
        };
        document.addEventListener('pointerdown', markUserInteraction, { passive: true });
        document.addEventListener('wheel', markUserInteraction, { passive: true });
        document.addEventListener('touchstart', markUserInteraction, { passive: true });
        document.addEventListener('keydown', markUserInteraction);

        leftPane.addEventListener('scroll', () => {
             if (!isInline) {
              if (shouldIgnoreMirroredScroll(leftPane)) return;
              syncScroll(leftPane, rightPane);
             }
             updateBreadcrumbs(leftPane, leftBreadcrumbs);
             if (hasUserInteracted || !pendingRestoreState) {
              persistViewState();
             }
        });

        rightPane.addEventListener('scroll', () => {
             if (!isInline) {
              if (shouldIgnoreMirroredScroll(rightPane)) return;
              syncScroll(rightPane, leftPane);
             }
             updateBreadcrumbs(rightPane, rightBreadcrumbs);
             if (hasUserInteracted || !pendingRestoreState) {
              persistViewState();
             }
        });

        let lastQuickEditStart = null;

        // Double Click to Open Source (Whole File)
        document.body.addEventListener('dblclick', (e) => {
            if (e.target.closest('.toolbar')) {
                return;
            }

            const overlayEl = e.target.closest('.block-editor-overlay');
            if (overlayEl) {
                // If single-click Quick Edit just opened (< 800ms ago), treat this as
                // a double-click on the modified pane to open the source file.
                if (
                    lastQuickEditStart &&
                    Date.now() - lastQuickEditStart.time <= 800
                ) {
                    const lineToOpen = lastQuickEditStart.lineStart;
                    lastQuickEditStart = null;
                    BlockEditor.close();
                    vscode.postMessage({
                        command: 'openSource',
                        side: 'modified',
                        line: lineToOpen,
                        doubleClick: true,
                    });
                }
                return;
            }

            const target = e.target;
            const pane = getContainingPane(target);
            if (!pane) return;

            lastQuickEditStart = null;
            BlockEditor.close();

            // Find closest element with data-line
            const lineEl = target.closest('[data-line]');
            if (!lineEl) return;

            // In Inline mode, <del> blocks live inside rightPane but carry original-side data-line.
            const side =
                pane === leftPane || (isInline && Boolean(lineEl.closest('del')))
                    ? 'original'
                    : 'modified';
            
            const lineStart = parseInt(lineEl.getAttribute('data-line'), 10);

            vscode.postMessage({ 
                command: 'openSource',
                side: side,
                line: lineStart,
                doubleClick: true
            });
        });

        // Single Click for Quick Edit (Modified Pane only)
        document.body.addEventListener('click', (e) => {
            // If there's active text selection, assume the user is trying to copy/select text and do not trigger click actions
            const selection = window.getSelection();
            if (selection && selection.toString().length > 0) {
                return;
            }

            // Wikilink Click
            const wikilinkEl = e.target.closest('.wikilink');
            if (wikilinkEl) {
                e.preventDefault();
                const page = wikilinkEl.getAttribute('data-page');
                if (page) {
                    const side = getContainingPane(wikilinkEl) === leftPane ? 'original' : 'modified';
                    vscode.postMessage({ command: 'openSource', side: side, page: page });
                    return;
                }
            }

            // Obsidian Tag Click
            const tagEl = e.target.closest('.obsidian-tag');
            if (tagEl) {
                const tag = tagEl.getAttribute('data-tag');
                if (tag) {
                    vscode.postMessage({ command: 'searchTag', tag: tag.startsWith('#') ? tag : '#' + tag });
                    return;
                }
            }

            // Obsidian Embed Click
            const embedEl = e.target.closest('.obsidian-embed');
            if (embedEl) {
                const page = embedEl.getAttribute('data-page');
                if (page) {
                    // Reuse openSource logic (modified side usually)
                    vscode.postMessage({ command: 'openSource', side: 'modified', page: page });
                    return;
                }
            }

            // Guard against interactive elements
            if (e.target.closest('.toolbar') || 
                e.target.closest('a') || 
                e.target.closest('button') || 
                e.target.closest('input') ||
                e.target.closest('.block-editor-overlay') ||
                e.target.closest('.image-diff-controls') ||
                e.target.closest('.breadcrumbs-bar')) {
                return;
            }

            const pane = getContainingPane(e.target);
            if (!pane || pane !== rightPane) {
                return;
            }

            // Quick Edit is only for v2 (Modified) content. 
            // In Inline mode, ignore clicks on deleted (v1-only) content to avoid mismatches.
            if (e.target.closest('del')) {
                return;
            }

            // Pick the alert container if present, otherwise the closest data-line
            const alertEl = e.target.closest('.markdown-alert');
            let lineEl = alertEl || e.target.closest('[data-line]');
            if (!lineEl) return;

            let lineAttr = lineEl.getAttribute('data-line');
            if (!lineAttr && alertEl) {
                // If alert container lacks data-line, try to find it in the clicked descendant or first child
                const targetLineEl = e.target.closest('[data-line]');
                const fallbackLineEl =
                    targetLineEl && alertEl.contains(targetLineEl)
                        ? targetLineEl
                        : alertEl.querySelector('[data-line]');
                if (fallbackLineEl) {
                    lineEl = fallbackLineEl;
                    lineAttr = fallbackLineEl.getAttribute('data-line');
                }
            }

            if (!lineAttr) return;

            const lineStart = parseInt(lineAttr, 10);
            const parsedLineEnd = parseInt(lineEl.getAttribute('data-line-end'), 10);
            const lineEnd = Number.isNaN(parsedLineEnd) ? lineStart + 1 : parsedLineEnd;

            lastQuickEditStart = {
                time: Date.now(),
                lineStart,
            };
            BlockEditor.start(lineEl, lineStart, lineEnd);
        });

        // --- Anchor, Footnote, File & External Link Navigation ---
        const escapeCssSelectorValue = (value) => {
            if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
                return CSS.escape(value);
            }
            return String(value).replace(/["\\\\]/g, '\\\\$&');
        };

        const slugifyHeadingText = (text) => {
            return String(text || '')
                .trim()
                .toLowerCase()
                .replace(/[^\\p{L}\\p{N}\\s-]/gu, '')
                .replace(/\\s+/g, '-');
        };

        const jumpToPaneAnchor = (pane, rawId) => {
            let targetId = rawId;
            try {
                targetId = decodeURIComponent(rawId);
            } catch {}

            const escaped = escapeCssSelectorValue(targetId);
            let target =
                pane.querySelector('[id="' + escaped + '"]') ||
                pane.querySelector('[name="' + escaped + '"]');

            if (!target) {
                const normalizedSlug = targetId.toLowerCase();
                const headings = pane.querySelectorAll('h1, h2, h3, h4, h5, h6');
                for (let i = 0; i < headings.length; i++) {
                    if (slugifyHeadingText(headings[i].textContent) === normalizedSlug) {
                        target = headings[i];
                        break;
                    }
                }
            }

            if (!target) {
                return false;
            }

            const paneHeight = pane.clientHeight;
            const elTop = getRelativeTop(target, pane);
            const elHeight = target.getBoundingClientRect().height || 20;
            const targetScrollTop = elTop - (paneHeight / 2) + (elHeight / 2);

            pane.scrollTop = Math.max(0, targetScrollTop);

            target.classList.add('jump-highlight');
            setTimeout(() => target.classList.remove('jump-highlight'), 1500);

            if (!isInline) {
                const otherPane = pane === leftPane ? rightPane : leftPane;
                const mappedTop = mapPaneScrollTop(pane, otherPane, pane.scrollTop);
                if (Math.abs(otherPane.scrollTop - mappedTop) > 0.5) {
                    otherPane.scrollTop = mappedTop;
                    markMirroredScroll(otherPane);
                }
            }
            return true;
        };

        document.body.addEventListener('click', (e) => {
            const anchor = e.target.closest('a');
            if (!anchor || anchor.classList.contains('wikilink')) return;

            const href = anchor.getAttribute('href');
            if (!href) return;

            const pane = getContainingPane(anchor);
            if (href.startsWith('#')) {
                if (pane) {
                    const jumped = jumpToPaneAnchor(pane, href.substring(1));
                    if (jumped) {
                        e.preventDefault();
                        e.stopPropagation();
                    }
                }
                return;
            }

            const lowerHref = href.trim().toLowerCase();
            if (
                lowerHref.startsWith('javascript:') ||
                lowerHref.startsWith('data:') ||
                lowerHref.startsWith('vbscript:') ||
                lowerHref.startsWith('command:')
            ) {
                e.preventDefault();
                return;
            }

            e.preventDefault();
            e.stopPropagation();
            const side = pane === leftPane ? 'original' : 'modified';
            vscode.postMessage({
                command: 'openLink',
                href,
                side,
            });
        });

        // --- Ghost Element Cleanup ---
        function cleanupGhosts() {
             resetGhosts();
             if (document.body.classList.contains('inline-mode')) return;


             const leftHidden = hideGhostsInPane(leftContent, 'INS');
             const rightHidden = hideGhostsInPane(rightContent, 'DEL');
             
             // Extra cleanup for complex blocks (Alerts, Pre, etc.)
             // Hide containers whose visible content is entirely the opposite diff type.
             const leftComplexHidden = hideEmptyContainers(leftContent, 'INS');
             const rightComplexHidden = hideEmptyContainers(rightContent, 'DEL');

        }

        function resetGhosts() {
            document.querySelectorAll('.ghost-hidden').forEach(el => el.classList.remove('ghost-hidden'));
        }

        function hideGhostsInPane(pane, hiddenTagName) {
            const candidates = pane.querySelectorAll('li, tr');
            let hiddenCount = 0;
            candidates.forEach(el => {
                if (isGraphicallyEmpty(el, hiddenTagName)) {
                    el.classList.add('ghost-hidden');
                    hiddenCount++;
                }
            });

            // Container-level cleanup (ul, ol, table)
            const containers = pane.querySelectorAll('ul, ol, table, thead, tbody');
            containers.forEach(el => {
                 const children = Array.from(el.children);
                 const allHidden = children.every(c => c.classList.contains('ghost-hidden') || c.style.display === 'none');
                 if (children.length > 0 && allHidden) {
                     el.classList.add('ghost-hidden');
                     hiddenCount++;
                 }
            });
            return hiddenCount;
        }

        // Targeted cleanup for complex blocks (Alerts, Code, Quotes)
        // Usually called for Left Pane (Original) to hide blocks that contain ONLY 'new' content (INS).
        function hideEmptyContainers(pane, hiddenTagName) {
             const complexSelectors = '.markdown-alert, pre, blockquote, .katex-block, .mermaid, .image-diff-block, .obsidian-tag, .obsidian-embed, .wikilink, h1, h2, h3, h4, h5, h6, p, dt, dd, hr';
             const candidates = pane.querySelectorAll(complexSelectors);
             
             let hiddenCount = 0;
             candidates.forEach(el => {
                 // Check if graphically empty, respecting hiddenTagName (e.g. INS)
                 if (isGraphicallyEmpty(el, hiddenTagName)) {
                     el.classList.add('ghost-hidden');
                     hiddenCount++;
                 }
             });
             return hiddenCount;
        }

        function isGraphicallyEmpty(el, hiddenTagName) {
             // HR is a void element that always renders a visible line.
             // It should never be considered "empty" — ins/del wrapping
             // is already handled by CSS display:none rules.
             if (el.tagName === 'HR') {
                 return false;
             }

             // Image diff blocks are complex and never "empty" in the traditional sense
             if (el.classList.contains('image-diff-block')) {
                 return false;
             }
             
             for (let i = 0; i < el.childNodes.length; i++) {
                const node = el.childNodes[i];
                if (node.nodeType === 3) {
                     if (node.textContent.trim().length > 0) return false;
                } else if (node.nodeType === 1) {
                     const tag = node.tagName;
                     if (tag === hiddenTagName) continue;
                     // Tags that are never "empty" because they render something even without direct text children
                     if (['IMG', 'BR', 'INPUT', 'IFRAME', 'VIDEO', 'CANVAS', 'SVG', 'MATH', 'HR'].indexOf(tag) !== -1) return false;
                     // Ignore footnote backref links when checking emptiness
                     if (tag === 'A' && node.classList.contains('footnote-backref')) continue;
                     if (node.style.display === 'none' || node.classList.contains('ghost-hidden')) continue;
                     if (!isGraphicallyEmpty(node, hiddenTagName)) return false;
                }
             }
             return true;
        }

        // --- Image Comparison Controls ---
        function initImageDiffs() {
            const blocks = document.querySelectorAll('.image-diff-block:not([data-initialized])');
            
            blocks.forEach(block => {
                block.setAttribute('data-initialized', 'true');
                
                const oldImg = block.querySelector('.diff-image-old img');
                const newImg = block.querySelector('.diff-image-new img');
                const wrapper = block.querySelector('.image-diff-wrapper');
                
                if (!oldImg || !newImg) return;

                // Create Controls
                const controls = document.createElement('div');
                controls.className = 'image-diff-controls';
                
                const tabs = document.createElement('div');
                tabs.className = 'image-diff-tabs';
                
                const modes = [
                    { id: 'side-by-side', label: t("Side-by-Side") },
                    { id: 'swipe', label: t("Swipe") },
                    { id: 'onion-skin', label: t("Onion Skin") }
                ];
                
                const sliderContainer = document.createElement('div');
                sliderContainer.className = 'image-diff-slider-container';
                
                const slider = document.createElement('input');
                slider.type = 'range';
                slider.min = '0';
                slider.max = '100';
                slider.value = '50';
                slider.className = 'image-diff-slider';
                
                const label = document.createElement('span');
                label.className = 'image-diff-label';
                label.textContent = '50%';
                
                sliderContainer.appendChild(slider);
                sliderContainer.appendChild(label);

                modes.forEach(mode => {
                    const tab = document.createElement('div');
                    tab.className = 'image-diff-tab';
                    if (mode.id === 'side-by-side') tab.classList.add('active');
                    tab.textContent = mode.label;
                    tab.onclick = (e) => {
                        e.stopPropagation();
                        tabs.querySelectorAll('.image-diff-tab').forEach(t => t.classList.remove('active'));
                        tab.classList.add('active');
                        setMode(block, mode.id, slider, label);
                    };
                    tabs.appendChild(tab);
                });
                
                controls.appendChild(tabs);
                controls.appendChild(sliderContainer);
                block.appendChild(controls);

                // Update logic
                const update = () => {
                    const mode = block.getAttribute('data-mode') || 'side-by-side';
                    const val = parseInt(slider.value, 10);
                    label.textContent = val + '%';
                    
                    if (mode === 'onion-skin') {
                        newImg.style.opacity = val / 100;
                        oldImg.style.opacity = 1 - (val / 100);
                        newImg.style.clipPath = 'none';
                        oldImg.style.clipPath = 'none';
                        
                        const divider = wrapper.querySelector('.image-diff-divider');
                        if (divider) divider.remove();
                    } else if (mode === 'swipe') {
                        const wrapperRect = wrapper.getBoundingClientRect();
                        const wrapperWidth = wrapperRect.width;
                        const dividerX = (val / 100) * wrapperWidth;
                        
                        // Use the wrapper's rect for consistent relative calculations
                        const newRect = newImg.getBoundingClientRect();
                        const oldRect = oldImg.getBoundingClientRect();
                        
                        const newLeft = newRect.left - wrapperRect.left;
                        const oldLeft = oldRect.left - wrapperRect.left;
                        
                        // New image: reveal from left (0 to dividerX)
                        // This means clipping the part of newImg that is to the RIGHT of dividerX
                        const newClipRight = Math.max(0, Math.min(newRect.width, newRect.width - (dividerX - newLeft)));
                        newImg.style.clipPath = \`inset(0 \${newClipRight}px 0 0)\`;
                        
                        // Old image: reveal from right (dividerX to wrapperWidth)
                        // This means clipping the part of oldImg that is to the LEFT of dividerX
                        const oldClipLeft = Math.max(0, Math.min(oldRect.width, dividerX - oldLeft));
                        oldImg.style.clipPath = \`inset(0 0 0 \${oldClipLeft}px)\`;

                        newImg.style.opacity = '1';
                        oldImg.style.opacity = '1';
                        
                        // Add visual divider line
                        let divider = wrapper.querySelector('.image-diff-divider');
                        if (!divider) {
                            divider = document.createElement('div');
                            divider.className = 'image-diff-divider';
                            wrapper.appendChild(divider);
                        }
                        divider.style.left = dividerX + 'px';
                    } else {
                        newImg.style.opacity = '1';
                        oldImg.style.opacity = '1';
                        newImg.style.clipPath = 'none';
                        oldImg.style.clipPath = 'none';
                        
                        const divider = wrapper.querySelector('.image-diff-divider');
                        if (divider) divider.remove();
                    }
                };

                slider.oninput = update;
                
                // Initial state
                block.setAttribute('data-mode', 'side-by-side');

                // Ensure images are loaded before calculating dimensions for Swipe
                const onImgLoad = () => {
                   if (oldImg.complete && newImg.complete) {
                       update();
                   }
                };
                oldImg.onload = onImgLoad;
                newImg.onload = onImgLoad;
            });
        }

        function setMode(block, mode, slider, label) {
             block.setAttribute('data-mode', mode);
             const sliderContainer = block.querySelector('.image-diff-slider-container');
             const newImg = block.querySelector('.diff-image-new img');
             const oldImg = block.querySelector('.diff-image-old img');
             const wrapper = block.querySelector('.image-diff-wrapper');

             // Reset styles to a clean state before mode-specific updates
             if (newImg) {
                 newImg.style.clipPath = 'none';
                 newImg.style.opacity = '1';
             }
             if (oldImg) {
                 oldImg.style.clipPath = 'none';
                 oldImg.style.opacity = '1';
             }

             if (mode === 'side-by-side') {
                sliderContainer.style.display = 'none';
                wrapper.style.height = 'auto';
            } else {
                sliderContainer.style.display = 'flex';
                
                // Fix height for overlay modes based on the taller image
                if (newImg && oldImg) {
                    const maxHeight = Math.max(newImg.naturalHeight || 0, oldImg.naturalHeight || 0, 100);
                    const maxWidth = Math.max(newImg.naturalWidth || 0, oldImg.naturalWidth || 0, 1);
                    
                    // Constrain by wrapper width (guard against hidden/narrow containers where clientWidth <= 40)
                    const rawWidth = wrapper.clientWidth - 40;
                    const displayWidth = rawWidth > 0 ? rawWidth : maxWidth;
                    const targetHeight = Math.max(
                        Math.min(maxHeight, (maxHeight / maxWidth) * displayWidth),
                        100,
                    );
                    
                    wrapper.style.height = (targetHeight + 40) + 'px';
                }
                
                if (mode === 'swipe') {
                    slider.value = '50';
                } else if (mode === 'onion-skin') {
                    slider.value = '50';
                }
            }
            
            // Trigger update
            slider.oninput();
        }

        // Initial cleanup & restore persisted view state across refreshes
        cleanupGhosts();
        initImageDiffs();
        isRestoringViewState = true;
        try {
            if (pendingRestoreState && typeof pendingRestoreState.isInline === 'boolean') {
                if (pendingRestoreState.isInline !== isInline) {
                    toggleInline();
                }
            }
            if (pendingRestoreState && typeof pendingRestoreState.isFolded === 'boolean') {
                if (pendingRestoreState.isFolded !== isFolded) {
                    toggleFold();
                }
            } else if (${defaultFoldUnchanged ? "true" : "false"}) {
                toggleFold();
            }
        } finally {
            isRestoringViewState = false;
        }

        // Listen for standard shortcut commands from Extension
        window.addEventListener('message', event => {
            const message = event.data;
            if (!message || typeof message !== 'object' || typeof message.command !== 'string') {
                return;
            }
            switch (message.command) {
                case 'toggleInline':
                    toggleInline();
                    break;
                case 'toggleFold':
                    toggleFold();
                    break;
                case 'nextChange':
                    goNext();
                    break;
                case 'prevChange':
                    goPrev();
                    break;
                case 'toggleCaret':
                    // Optional: could implement caret syncing or other features
                    break;
                case 'syncScroll': {
                    const ratio = message.ratio;
                    if (typeof ratio === 'number' && Number.isFinite(ratio) && leftPane && rightPane) {
                        hasUserInteracted = true;
                        const clampedRatio = Math.max(0, Math.min(1, ratio));
                        const leftTarget = clampedRatio * Math.max(0, leftPane.scrollHeight - leftPane.clientHeight);
                        const rightTarget = clampedRatio * Math.max(0, rightPane.scrollHeight - rightPane.clientHeight);
                        leftPane.scrollTop = leftTarget;
                        rightPane.scrollTop = rightTarget;
                        markMirroredScroll(leftPane);
                        markMirroredScroll(rightPane);
                    }
                    break;
                }
                case 'receiveBlockSource':
                    if (typeof message.content === 'string') {
                        BlockEditor.onSourceReceived(message.content, message.requestId, message.documentVersion);
                    }
                    break;
                case 'quickEditDisabled':
                    BlockEditor.close();
                    if (statusMsg) statusMsg.textContent = '';
                    break;
            }
        });

        // --- Quick Edit: BlockEditor ---
        const BlockEditor = {
            activeOverlay: null,
            activeInfo: null,
            nextRequestId: 1,

            start(el, lineStart, lineEnd) {
                this.close();
                const requestId = this.nextRequestId++;
                this.activeInfo = { el, lineStart, lineEnd, requestId, documentVersion: undefined };
                vscode.postMessage({
                    command: 'requestBlockSource',
                    requestId,
                    lineStart,
                    lineEnd
                });
                statusMsg.textContent = t("Loading source...");
            },

            onSourceReceived(content, requestId, documentVersion) {
                if (!this.activeInfo) return;
                if (
                    requestId !== undefined &&
                    requestId !== this.activeInfo.requestId
                ) {
                    return;
                }
                if (typeof documentVersion === 'number' && Number.isInteger(documentVersion)) {
                    this.activeInfo.documentVersion = documentVersion;
                }
                statusMsg.textContent = '';
                this.showOverlay(content);
            },

            showOverlay(content) {
                if (!this.activeInfo) return;
                if (this.activeOverlay) {
                    this.activeOverlay.remove();
                    this.activeOverlay = null;
                }
                const { el, lineStart, lineEnd, documentVersion } = this.activeInfo;
                const rect = el.getBoundingClientRect();
                const contentRect = rightContent.getBoundingClientRect();

                const overlay = document.createElement('div');
                overlay.className = 'block-editor-overlay';
                
                // Position overlay relative to rightContent (its offsetParent)
                overlay.style.top = (rect.top - contentRect.top) + 'px';
                overlay.style.left = '10px';
                overlay.style.right = '10px';
                overlay.style.width = 'calc(100% - 40px)';

                const textarea = document.createElement('textarea');
                textarea.className = 'block-editor-textarea';
                textarea.value = content;
                
                // Auto-resize
                const adjustHeight = () => {
                    textarea.style.height = 'auto';
                    textarea.style.height = (textarea.scrollHeight + 5) + 'px';
                };
                textarea.oninput = adjustHeight;

                const openInEditorBtn = document.createElement('button');
                openInEditorBtn.className = 'block-editor-btn block-editor-cancel'; // Use secondary style
                openInEditorBtn.textContent = t("Open in Editor");
                openInEditorBtn.onclick = () => {
                    vscode.postMessage({
                        command: 'openSource',
                        side: 'modified',
                        line: lineStart
                    });
                    this.close();
                };

                const actions = document.createElement('div');
                actions.className = 'block-editor-actions';

                const cancelBtn = document.createElement('button');
                cancelBtn.className = 'block-editor-btn block-editor-cancel';
                cancelBtn.textContent = t("Cancel");
                cancelBtn.onclick = () => this.close();

                const saveBtn = document.createElement('button');
                saveBtn.className = 'block-editor-btn block-editor-save';
                saveBtn.textContent = t("Save");
                saveBtn.onclick = () => {
                    const payload = {
                        command: 'applyEdit',
                        lineStart,
                        lineEnd,
                        newContent: textarea.value
                    };
                    if (typeof documentVersion === 'number' && Number.isInteger(documentVersion)) {
                        payload.documentVersion = documentVersion;
                    }
                    vscode.postMessage(payload);
                    this.close();
                    statusMsg.textContent = t("Saving...");
                };

                actions.appendChild(openInEditorBtn);
                actions.appendChild(document.createElement('div')).style.flex = "1"; // Spacer
                actions.appendChild(cancelBtn);
                actions.appendChild(saveBtn);
                overlay.appendChild(textarea);
                overlay.appendChild(actions);

                rightContent.appendChild(overlay);
                this.activeOverlay = overlay;

                textarea.focus();
                adjustHeight();

                // Close on Escape
                textarea.onkeydown = (e) => {
                    if (e.key === 'Escape') this.close();
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) saveBtn.click();
                };
            },

            close() {
                if (this.activeOverlay) {
                    this.activeOverlay.remove();
                    this.activeOverlay = null;
                }
                this.activeInfo = null;
                if (statusMsg.textContent === t("Loading source...")) {
                    statusMsg.textContent = '';
                }
            }
        };
        const getCssVar = (name, fallback = '') => {
          const bodyValue = getComputedStyle(document.body).getPropertyValue(name).trim();
          if (bodyValue) {
            return bodyValue;
          }

          const rootValue = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
          return rootValue || fallback;
        };

        const toMermaidHexColor = (value, fallback) => {
          const normalizedFallback = (fallback || '').trim().toLowerCase();
          const normalizedValue = (value || '').trim().toLowerCase();

          const expandShortHex = (hex) =>
            '#' + hex
              .slice(1)
              .split('')
              .map(char => char + char)
              .join('');

          const toHexByte = (component) => {
            const clamped = Math.max(0, Math.min(255, Math.round(component)));
            return clamped.toString(16).padStart(2, '0');
          };

          if (/^#[0-9a-f]{6}$/i.test(normalizedValue)) {
            return normalizedValue;
          }
          if (/^#[0-9a-f]{3}$/i.test(normalizedValue)) {
            return expandShortHex(normalizedValue);
          }
          if (/^#[0-9a-f]{8}$/i.test(normalizedValue)) {
            return '#' + normalizedValue.slice(1, 7);
          }

          const rgbParts = normalizedValue.match(/[\\d.]+/g);
          if (rgbParts && rgbParts.length >= 3) {
            return '#' + rgbParts.slice(0, 3).map(part => toHexByte(Number(part))).join('');
          }

          if (/^#[0-9a-f]{6}$/i.test(normalizedFallback)) {
            return normalizedFallback;
          }
          if (/^#[0-9a-f]{3}$/i.test(normalizedFallback)) {
            return expandShortHex(normalizedFallback);
          }

          return normalizedFallback || '#000000';
        };

        const mixMermaidHexColors = (baseColor, overlayColor, ratio) => {
          const clampRatio = Math.max(0, Math.min(1, ratio));
          const parseHexColor = (hex) => [1, 3, 5].map(index =>
            Number.parseInt(hex.slice(index, index + 2), 16),
          );
          const toHexColor = (channels) =>
            '#' + channels.map(channel => channel.toString(16).padStart(2, '0')).join('');

          const base = parseHexColor(baseColor);
          const overlay = parseHexColor(overlayColor);
          const mixed = base.map((value, index) =>
            Math.round(value + (overlay[index] - value) * clampRatio),
          );

          return toHexColor(mixed);
        };

        const mermaidStyleNonce = '${nonce}';

        const isDarkTheme = () => {
          const cls = document.body && document.body.classList;
          if (cls) {
            if (cls.contains('vscode-light') || cls.contains('vscode-high-contrast-light')) {
              return false;
            }
            if (cls.contains('vscode-dark') || cls.contains('vscode-high-contrast')) {
              return true;
            }
          }
          return typeof window.matchMedia === 'function' &&
            window.matchMedia('(prefers-color-scheme: dark)').matches;
        };

        const syncThemeStylesheets = () => {
          const cls = document.body && document.body.classList;
          const hasVscodeTheme = cls && (
            cls.contains('vscode-dark') ||
            cls.contains('vscode-light') ||
            cls.contains('vscode-high-contrast') ||
            cls.contains('vscode-high-contrast-light')
          );
          if (!hasVscodeTheme) return;
          const dark = isDarkTheme();
          const lightLink = document.getElementById('hljs-light-theme');
          const darkLink = document.getElementById('hljs-dark-theme');
          if (lightLink) lightLink.media = dark ? 'not all' : 'all';
          if (darkLink) darkLink.media = dark ? 'all' : 'not all';
        };

        syncThemeStylesheets();

        const createMermaidConfig = () => {
          const isDarkMode = isDarkTheme();
          const editorBackground = toMermaidHexColor(
            getCssVar('--vscode-editor-background', isDarkMode ? '#1e1e1e' : '#ffffff'),
            isDarkMode ? '#1e1e1e' : '#ffffff',
          );
          const foreground = toMermaidHexColor(
            getCssVar(
              '--markdown-foreground',
              getCssVar('--vscode-editor-foreground', isDarkMode ? '#d4d4d4' : '#333333'),
            ),
            isDarkMode ? '#d4d4d4' : '#333333',
          );
          const raisedBackground = mixMermaidHexColors(
            editorBackground,
            foreground,
            isDarkMode ? 0.16 : 0.05,
          );
          const clusteredBackground = mixMermaidHexColors(
            editorBackground,
            foreground,
            isDarkMode ? 0.08 : 0.025,
          );
          const border = toMermaidHexColor(
            getCssVar('--vscode-panel-border', isDarkMode ? '#454545' : '#cccccc'),
            isDarkMode ? '#454545' : '#cccccc',
          );
          const muted = toMermaidHexColor(
            getCssVar('--vscode-descriptionForeground', isDarkMode ? '#8b949e' : '#707070'),
            isDarkMode ? '#8b949e' : '#707070',
          );
          const fontFamily = getCssVar('--vscode-font-family', 'Segoe UI, sans-serif');

          return {
            startOnLoad: false,
            securityLevel: 'strict',
            nonce: mermaidStyleNonce,
            theme: 'base',
            themeVariables: {
              darkMode: isDarkMode,
              background: editorBackground,
              primaryColor: raisedBackground,
              primaryTextColor: foreground,
              primaryBorderColor: border,
              secondaryColor: clusteredBackground,
              secondaryTextColor: foreground,
              secondaryBorderColor: border,
              tertiaryColor: clusteredBackground,
              tertiaryTextColor: foreground,
              tertiaryBorderColor: border,
              mainBkg: raisedBackground,
              secondBkg: clusteredBackground,
              tertiaryBkg: clusteredBackground,
              textColor: foreground,
              lineColor: muted,
              defaultLinkColor: muted,
              edgeLabelBackground: editorBackground,
              clusterBkg: clusteredBackground,
              clusterBorder: border,
              titleColor: foreground,
              nodeBorder: border,
              nodeTextColor: foreground,
              actorBorder: border,
              actorBkg: raisedBackground,
              actorTextColor: foreground,
              actorLineColor: border,
              labelTextColor: foreground,
              labelColor: foreground,
              labelBoxBkgColor: editorBackground,
              labelBoxBorderColor: border,
              noteBkgColor: raisedBackground,
              noteBorderColor: border,
              noteTextColor: foreground,
              loopTextColor: foreground,
              signalColor: foreground,
              signalTextColor: foreground,
              sectionBkgColor: editorBackground,
              altSectionBkgColor: raisedBackground,
              gridColor: border,
              classText: foreground,
              cScale0: raisedBackground,
              cScale1: editorBackground,
              cScale2: raisedBackground,
              cScale3: editorBackground,
              cScale4: raisedBackground,
              cScale5: editorBackground,
              cScale6: raisedBackground,
              cScale7: editorBackground,
              cScale8: raisedBackground,
              cScale9: editorBackground,
              cScale10: raisedBackground,
              cScale11: editorBackground,
              cScalePeer1: raisedBackground,
              cScalePeer2: editorBackground,
              fontFamily,
            },
            themeCSS: [
              'svg { background-color: transparent; }',
              '.label text, .nodeLabel, .edgeLabel, .cluster-label text, .label, .messageText, .loopText, .noteText, text, tspan {',
              '  fill: ' + foreground + ' !important;',
              '  color: ' + foreground + ' !important;',
              '}',
              '.node rect, .node circle, .node ellipse, .node polygon, .node path, .label-container, .classBox, .actor {',
              '  fill: ' + raisedBackground + ' !important;',
              '  stroke: ' + border + ' !important;',
              '}',
              '.cluster rect, .cluster polygon, .cluster path, .cluster line {',
              '  fill: ' + clusteredBackground + ' !important;',
              '  stroke: ' + border + ' !important;',
              '}',
              '.edgePath .path, .flowchart-link, .relationshipLine, .messageLine0, .messageLine1 {',
              '  stroke: ' + muted + ' !important;',
              '  fill: none !important;',
              '}',
              '.marker path, .arrowheadPath {',
              '  stroke: ' + muted + ' !important;',
              '  fill: ' + muted + ' !important;',
              '}',
              '.edgeLabel rect, .labelBox {',
              '  fill: ' + editorBackground + ' !important;',
              '  stroke: ' + border + ' !important;',
              '}',
              '.edgeLabel .label, .labelBox {',
              '  background-color: ' + editorBackground + ' !important;',
              '  color: ' + foreground + ' !important;',
              '}',
              'foreignObject {',
              '  overflow: visible !important;',
              '}',
              '.labelBkg, .edgeLabel, .node .label, .cluster .label, foreignObject div, .nodeLabel, .nodeLabel p {',
              '  background-color: transparent !important;',
              '  color: ' + foreground + ' !important;',
              '  overflow: visible !important;',
              '  padding-right: 1px;',
              '  box-sizing: border-box;',
              '}',
              '.node .label[style*="color"] foreignObject div, .node .label[style*="color"] .nodeLabel, .node .label[style*="color"] .nodeLabel p, .node .label[style*="color"] text, .node .label[style*="color"] tspan {',
              '  color: inherit !important;',
              '  fill: currentColor !important;',
              '}',
            ].join('\\n'),
          };
        };

        const initializeMermaid = () => {
          if (typeof mermaid === 'undefined') {
            return;
          }

          mermaid.initialize(createMermaidConfig());
        };

        const setMermaidSvgContent = (container, svgMarkup) => {
          if (typeof svgMarkup !== 'string' || svgMarkup.trim() === '') {
            container.replaceChildren();
            return;
          }

          const template = document.createElement('template');
          template.innerHTML = svgMarkup.trim();
          template.content.querySelectorAll('style').forEach((styleEl) => {
            styleEl.setAttribute('nonce', mermaidStyleNonce);
          });
          container.replaceChildren(template.content.cloneNode(true));
        };

        const renderMermaidDiagrams = async (container = document) => {
          if (typeof mermaid === 'undefined') {
            return;
          }

          const mermaidBlocks = Array.from(
            container.querySelectorAll('.mermaid[data-original-content]'),
          );

          if (mermaidBlocks.length === 0) {
            return;
          }

          const adaptMermaidDiffColorsForTheme = (source, darkMode) => {
            if (darkMode) {
              return source;
            }
            const markerIdx = source.indexOf('%% Dynamic Diff Styles (');
            if (markerIdx === -1) {
              return source;
            }
            const body = source.slice(0, markerIdx);
            const diffStyles = source
              .slice(markerIdx)
              .replace(/#132a1c/gi, '#dafbe1')
              .replace(/#22c55e/gi, '#1a7f37')
              .replace(/#4ade80/gi, '#116329')
              .replace(/#2c1214/gi, '#ffebe9')
              .replace(/#ef4444/gi, '#cf222e')
              .replace(/#f87171/gi, '#82071e')
              .replace(/#2e2305/gi, '#fff8c5')
              .replace(/#f59e0b/gi, '#bf8700')
              .replace(/#fbbf24/gi, '#7d4e00');
            return body + diffStyles;
          };

          const darkMode = isDarkTheme();
          const renderJobs = mermaidBlocks.map((el, index) => {
            const rawOriginal = el.getAttribute('data-original-content');
            if (!rawOriginal) {
              return Promise.resolve();
            }

            el.removeAttribute('data-processed');
            const original = adaptMermaidDiffColorsForTheme(rawOriginal, darkMode);

            return Promise.resolve(
              mermaid.render('rich-markdown-diff-mermaid-' + Date.now() + '-' + index, original),
            )
              .then((result) => {
                if (typeof result === 'string') {
                  setMermaidSvgContent(el, result);
                  return;
                }

                setMermaidSvgContent(el, result.svg);
                if (typeof result.bindFunctions === 'function') {
                  result.bindFunctions(el);
                }
              })
              .catch((error) => {
                console.error('Mermaid render failed', error);
              });
          });

          await Promise.allSettled(renderJobs);
        };

        // Initialize MDX tabs BEFORE Mermaid rendering so default active tabs are visible
        // when Mermaid computes SVG dimensions.
        initMdxTabs();
        initializeMermaid();
        void renderMermaidDiagrams();

        if (typeof MutationObserver !== 'undefined' && document.body) {
          let lastDarkTheme = isDarkTheme();
          const themeObserver = new MutationObserver(() => {
            syncThemeStylesheets();
            const currentDarkTheme = isDarkTheme();
            if (currentDarkTheme !== lastDarkTheme) {
              lastDarkTheme = currentDarkTheme;
              initializeMermaid();
              void renderMermaidDiagrams().finally(() => scheduleAsyncLayoutRefresh());
            }
          });
          themeObserver.observe(document.body, {
            attributes: true,
            attributeFilter: ['class'],
          });
        }

        // Global resize listener to refresh image layouts
        window.addEventListener('resize', () => {
             document.querySelectorAll('.image-diff-block[data-mode="swipe"], .image-diff-block[data-mode="onion-skin"]').forEach(block => {
                 const slider = block.querySelector('.image-diff-slider');
                 if (slider) slider.oninput();
             });
        });

      scheduleAsyncLayoutRefresh();
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.finally(() => {
          scheduleAsyncLayoutRefresh();
        });
      }

      // Re-trigger layout stabilization when the webview tab becomes visible again.
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
      noteRuntimeEvent('visibility-visible');
        scheduleAsyncLayoutRefresh();
        }
    });

      const trackedImages = new WeakSet();
      const trackImageLayout = (image) => {
        if (!image || trackedImages.has(image)) {
          return;
        }

        trackedImages.add(image);

        const finalizeImageLayout = () => {
          noteRuntimeEvent('image-finalize-layout');
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              scheduleAsyncLayoutRefresh();
              // Also refresh image diffs if any
              initImageDiffs();
            });
          });
        };

        if (typeof image.decode === 'function') {
          Promise.resolve()
            .then(() => image.decode())
            .catch(() => undefined)
            .finally(() => noteRuntimeEvent('image-decode-finished'))
            .finally(finalizeImageLayout);
          return;
        }

        finalizeImageLayout();
      };

      document.querySelectorAll('img').forEach(trackImageLayout);

      // Listen for async image loads that may change scroll dimensions.
      document.addEventListener('load', event => {
        if (event.target && event.target.tagName === 'IMG') {
        noteRuntimeEvent('image-load');
        trackImageLayout(event.target);
        scheduleAsyncLayoutRefresh();
        }
      }, true);
      document.addEventListener('error', event => {
        if (event.target && event.target.tagName === 'IMG') {
        noteRuntimeEvent('image-error');
        scheduleAsyncLayoutRefresh();
        }
      }, true);

      // Initialize ruler visibility and breadcrumbs after all helpers are defined.
      updateOverviewRulerVisibility();
      updateBreadcrumbs(leftPane, leftBreadcrumbs);
      updateBreadcrumbs(rightPane, rightBreadcrumbs);
      applySavedScrollPosition();

      // IMMEDIATE SIGNAL FOR VRT (Ensure update-snapshots always proceeds)
      setTimeout(() => {
          document.body.setAttribute('data-marp-scaled', 'true');
      }, 500);
      window.__init_ok = true;
      try {
          window.vscode.postMessage({ command: 'ready' });
      } catch (e) {
          console.error('Failed to send ready signal:', e);
      }
    </script>
    <script nonce="${nonce}">/* VRT_SCRIPT_PLACEHOLDER */</script>
</body>
</html>`;
}
