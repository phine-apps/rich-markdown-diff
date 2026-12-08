/*
 * MIT License
 *
 * Copyright (c) 2026 Rich Markdown Diff Authors
 */

import * as crypto from "crypto";
import * as vscode from "vscode";
import { MarkdownDiffProvider } from "./markdownDiff";
import {
  parseConflictBlocks,
  reconstructDocument,
  DocBlock,
  getConflictResolverShellHtml,
  renderConflictBlocks,
} from "./markdown/conflictParser";

export class ConflictEditorProvider implements vscode.CustomTextEditorProvider {
  public static readonly viewType = "rich-markdown-diff.conflictResolver";
  private readonly diffProvider = new MarkdownDiffProvider();

  constructor(private readonly context: vscode.ExtensionContext) {}

  public static register(context: vscode.ExtensionContext): vscode.Disposable {
    const provider = new ConflictEditorProvider(context);
    return vscode.window.registerCustomEditorProvider(
      ConflictEditorProvider.viewType,
      provider,
      {
        webviewOptions: {
          retainContextWhenHidden: true,
        },
        supportsMultipleEditorsPerDocument: false,
      }
    );
  }

  public async resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken
  ): Promise<void> {
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, "media"),
      ],
    };

    // [SEC-01] Generate a per-session nonce for CSP (same approach as webviewTemplate.ts)
    const nonce = crypto.randomBytes(16).toString("hex");

    // [UX-01] Set the shell HTML only once. Subsequent updates are sent via postMessage
    // to avoid a full Webview reload, which previously caused scroll-position race conditions.
    webviewPanel.webview.html = this.getShellHtml(
      nonce,
      webviewPanel.webview.cspSource,
    );

    let isDisposed = false;
    let isResolving = false;
    let updateGeneration = 0;

    const sendUpdate = async () => {
      const generation = ++updateGeneration;
      await this.diffProvider.waitForReady();
      if (isDisposed || generation !== updateGeneration) {
        return;
      }
      const text = document.getText();
      const documentVersion = document.version;
      const blocks = parseConflictBlocks(text);
      const content = this.renderBlocksContent(blocks);
      webviewPanel.webview.postMessage({
        command: "update",
        content,
        documentVersion,
      });
    };

    const changeDocumentSubscription = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() === document.uri.toString()) {
        void sendUpdate();
      }
    });

    // [SEC-02] Allowlist for valid conflict resolution choices
    const VALID_CHOICES = ["mine", "theirs", "both"] as const;
    type ValidChoice = typeof VALID_CHOICES[number];

    const receiveMessageSubscription = webviewPanel.webview.onDidReceiveMessage(async (message) => {
      if (isDisposed || !message || typeof message !== "object") {
        return;
      }

      if (message.command === "resolveConflict") {
        if (isResolving) {
          return;
        }
        const { blockId, choice, documentVersion } = message as {
          blockId?: unknown;
          choice?: unknown;
          documentVersion?: unknown;
        };

        if (typeof blockId !== "string" || blockId.length === 0) {
          return;
        }

        // Validate choice against allowlist before applying
        if (typeof choice !== "string" || !VALID_CHOICES.includes(choice as ValidChoice)) {
          console.warn(`[ConflictEditorProvider] Rejected invalid choice: ${String(choice)}`);
          return;
        }

        // Reject stale clicks originating from an older rendered version of the document
        if (
          documentVersion !== undefined &&
          (typeof documentVersion !== "number" ||
            !Number.isInteger(documentVersion) ||
            documentVersion !== document.version)
        ) {
          return;
        }

        isResolving = true;
        try {
          const text = document.getText();
          const blocks = parseConflictBlocks(text);

          const targetBlock = blocks.find(
            (b) => b.type === "conflict" && b.id === blockId
          );
          if (targetBlock && targetBlock.type === "conflict") {
            targetBlock.choice = choice as ValidChoice;
            const newText = reconstructDocument(blocks);

            const edit = new vscode.WorkspaceEdit();
            const fullRange = new vscode.Range(
              document.positionAt(0),
              document.positionAt(text.length)
            );
            edit.replace(document.uri, fullRange, newText);
            await vscode.workspace.applyEdit(edit);
          }
        } finally {
          isResolving = false;
        }
      } else if (message.command === "ready") {
        // [UX-01] Webview signals that it is ready to receive content.
        // Send the initial content only after the Webview JS is fully initialised,
        // so the scroll-restore logic runs AFTER the DOM is populated.
        await sendUpdate();
      }
    });

    webviewPanel.onDidDispose(() => {
      isDisposed = true;
      changeDocumentSubscription.dispose();
      receiveMessageSubscription.dispose();
    });

    // Do NOT call sendUpdate() here. The Webview JS fires "ready" once mounted,
    // which triggers sendUpdate() at the correct time.
  }

  /**
   * Returns the static shell HTML: styles + script only, no content.
   * This is set on the webview exactly once and never replaced afterwards.
   */
  public getShellHtml(nonce: string, cspSource?: string): string {
    return getConflictResolverShellHtml(nonce, cspSource);
  }

  /**
   * Renders blocks to an HTML string for injection into #content via postMessage.
   * Does NOT include <html>/<head>/<body> wrappers.
   */
  public renderBlocksContent(blocks: DocBlock[]): string {
    return renderConflictBlocks(blocks, this.diffProvider);
  }
}
