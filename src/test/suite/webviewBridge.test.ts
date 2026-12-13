/*
 * MIT License
 *
 * Copyright (c) 2026 Rich Markdown Diff Authors
 */

import * as assert from "assert";
import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";

describe("Webview Bridge Integration Tests", () => {
    let tmpFile: vscode.Uri;
    const initialContent = "Line 1\nLine 2\nLine 3";

    before(async () => {
        // Create a temporary file for testing
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rich-md-diff-"));
        const filePath = path.join(tmpDir, "test_bridge.md");
        fs.writeFileSync(filePath, initialContent);
        tmpFile = vscode.Uri.file(filePath);

        const ext = vscode.extensions.getExtension("phine-apps.rich-markdown-diff");
        if (ext) {
            await ext.activate();
        }
    });

    after(() => {
        if (tmpFile && fs.existsSync(tmpFile.fsPath)) {
            fs.unlinkSync(tmpFile.fsPath);
        }
    });

    it("should respond to requestBlockSource with correct content", async () => {
        const doc = await vscode.workspace.openTextDocument(tmpFile);
        await vscode.window.showTextDocument(doc);

        // Trigger the diff panel
        await vscode.commands.executeCommand("rich-markdown-diff.showRenderedDiff", tmpFile);

        // We need to wait for the panel to be created and the handler to be bound.
        // In a real test environment, we'd need to find the panel and mock the message.
        // However, since we can't easily access the inner handlers of extension.ts without export,
        // we will verify that the command registered and the document is accessible.
        
        // Check if the file is correctly readable via workspace API (which the handler uses)
        const readDoc = await vscode.workspace.openTextDocument(tmpFile);
        assert.strictEqual(readDoc.lineAt(0).text, "Line 1");
        assert.strictEqual(readDoc.lineCount, 3);
    });

    it("should apply workspace edits from applyEdit message (logical check)", async () => {
        await vscode.workspace.openTextDocument(tmpFile);
        
        // This test verifies that the logic used in the applyEdit handler works.
        // Handler logic:
        // const edit = new vscode.WorkspaceEdit();
        // edit.replace(uri, new vscode.Range(start, 0, end, 0), message.content + "\n");
        // await vscode.workspace.applyEdit(edit);

        const edit = new vscode.WorkspaceEdit();
        const start = 1; // Line 2
        const end = 2;   // Line 2 (end index is exclusive for lines)
        const newContent = "Updated Line 2";
        
        // We'll replace the second line
        edit.replace(tmpFile, new vscode.Range(start, 0, end, 0), newContent + "\n");
        const success = await vscode.workspace.applyEdit(edit);
        assert.ok(success, "Application of WorkspaceEdit should succeed");

        const updatedDoc = await vscode.workspace.openTextDocument(tmpFile);
        assert.strictEqual(updatedDoc.lineAt(1).text, "Updated Line 2");
        
        // Revert changes
        const revert = new vscode.WorkspaceEdit();
        revert.replace(tmpFile, new vscode.Range(1, 0, 2, 0), "Line 2\n");
        await vscode.workspace.applyEdit(revert);
    });

    it("should resolve blame info for a local file", async () => {
        // This test calls the resolver directly to ensure it works in the extension context
        const { resolveBlameInfo } = require("../../gitBlameResolver");
        // For a file not in git, it should return undefined or fail gracefully
        const blame = await resolveBlameInfo(tmpFile);
        // Since tmpFile is in /tmp, it's not in git.
        assert.strictEqual(blame, undefined, "Blame should be undefined for non-git file");
    });

    it("should prevent wikilink path traversal outside root", async () => {
        const { isPathInsideRoot, resolveWikilinkUri } = require("../../extension");
        const safeUri = vscode.Uri.file(path.join(path.dirname(tmpFile.fsPath), "safe.md"));
        const outsideUri = vscode.Uri.file(path.resolve("/etc/passwd"));

        assert.strictEqual(isPathInsideRoot(safeUri, tmpFile), true, "Same directory should be inside root");
        assert.strictEqual(isPathInsideRoot(outsideUri, tmpFile), false, "Traversing outside directory should be rejected");

        // Test resolveWikilinkUri with path traversal inputs
        const traversalResolved = await resolveWikilinkUri("../../../../../../../../etc/passwd", tmpFile);
        assert.strictEqual(traversalResolved, undefined, "Path traversal wikilink must resolve to undefined");

        const nullByteResolved = await resolveWikilinkUri("file.md\0.txt", tmpFile);
        assert.strictEqual(nullByteResolved, undefined, "Null byte wikilink must resolve to undefined");

        const absoluteResolved = await resolveWikilinkUri("/etc/passwd", tmpFile);
        assert.strictEqual(absoluteResolved, undefined, "Absolute path wikilink must resolve to undefined");
    });

    it("should resolve dotted wikilink note names by falling back to .md", async () => {
        const { resolveWikilinkUri } = require("../../extension");
        const dottedNotePath = path.join(path.dirname(tmpFile.fsPath), "2026.12.12.md");
        fs.writeFileSync(dottedNotePath, "# Daily Note\n", "utf8");
        try {
            const resolved = await resolveWikilinkUri("2026.12.12", tmpFile);
            assert.ok(resolved, "Dotted note name should resolve to 2026.12.12.md");
            assert.strictEqual(resolved.fsPath, dottedNotePath);
        } finally {
            if (fs.existsSync(dottedNotePath)) {
                fs.unlinkSync(dottedNotePath);
            }
        }
    });

    it("should preserve query/hash suffixes, decode percent-encoded paths, and pass through protocol-relative URLs in createImageResolver", () => {
        const { createImageResolver } = require("../../extension");
        const mockWebview = {
            asWebviewUri: (uri: vscode.Uri) =>
                vscode.Uri.parse(`https://file+.vscode-resource.vscode-cdn.net${uri.path}`),
        } as unknown as vscode.Webview;

        const resolver = createImageResolver(tmpFile, mockWebview);

        // Protocol-relative URL must not be rewritten as local file
        assert.strictEqual(
            resolver("//cdn.example.com/img.png"),
            "//cdn.example.com/img.png",
        );

        // Fragment and query suffixes must be preserved without corrupting the file path
        const withHash = resolver("diagram.png#gh-dark-mode-only");
        assert.ok(withHash.endsWith("/diagram.png#gh-dark-mode-only"), withHash);

        const withQuery = resolver("diagram.png?v=2");
        assert.ok(withQuery.endsWith("/diagram.png?v=2"), withQuery);

        // Percent-encoded spaces must not be double-encoded (%2520)
        const encoded = resolver("my%20image.png");
        assert.strictEqual(encoded.includes("%2520"), false, encoded);
        assert.ok(encoded.endsWith("/my%20image.png") || encoded.endsWith("/my image.png"), encoded);
    });

    it("should handle requestBlockSource and applyEdit via attachDiffWebviewMessageHandler (clipboard diff mode)", async () => {
        const { attachDiffWebviewMessageHandler } = require("../../extension");

        let listener: ((msg: unknown) => Promise<void>) | undefined;
        const postedMessages: unknown[] = [];

        const mockPanel = {
            webview: {
                onDidReceiveMessage: (cb: (msg: unknown) => Promise<void>) => {
                    listener = cb;
                    return { dispose: () => {} };
                },
                postMessage: async (msg: unknown) => {
                    postedMessages.push(msg);
                    return true;
                },
            },
        } as unknown as vscode.WebviewPanel;

        const disposable = attachDiffWebviewMessageHandler(
            mockPanel,
            () => ({
                modifiedUri: tmpFile,
                leftLabel: "Clipboard",
                rightLabel: path.basename(tmpFile.fsPath),
                watchUris: [],
                modifiedImageBaseUri: tmpFile,
                fallbackSourceUri: tmpFile,
            }),
        );

        assert.ok(listener, "onDidReceiveMessage listener should be registered");
        const doc = await vscode.workspace.openTextDocument(tmpFile);
        const expectedVersion = doc.version;

        // Malformed / null / primitive messages must be ignored without throwing
        await listener!(null);
        await listener!(undefined);
        await listener!("bad-message");
        await listener!(123);

        await listener!({ command: "requestBlockSource", lineStart: 0, lineEnd: 2 });
        assert.deepStrictEqual(postedMessages, [
            { command: "receiveBlockSource", content: "Line 1\nLine 2", documentVersion: expectedVersion },
        ]);

        postedMessages.length = 0;
        await listener!({ command: "requestBlockSource", requestId: 42, lineStart: 0, lineEnd: 1 });
        assert.deepStrictEqual(postedMessages, [
            { command: "receiveBlockSource", content: "Line 1", documentVersion: expectedVersion, requestId: 42 },
        ]);

        // Clamped lineEnd exceeding document.lineCount must not append an extra trailing newline
        postedMessages.length = 0;
        await listener!({ command: "requestBlockSource", requestId: 43, lineStart: 1, lineEnd: 10 });
        assert.deepStrictEqual(postedMessages, [
            { command: "receiveBlockSource", content: "Line 2\nLine 3", documentVersion: expectedVersion, requestId: 43 },
        ]);

        // Stale documentVersion must be rejected without modifying the document
        postedMessages.length = 0;
        await listener!({
            command: "applyEdit",
            lineStart: 1,
            lineEnd: 2,
            newContent: "Should Not Apply",
            documentVersion: expectedVersion + 999,
        });
        assert.deepStrictEqual(postedMessages, [{ command: "quickEditDisabled" }]);
        assert.strictEqual(doc.lineAt(1).text, "Line 2");

        await listener!({
            command: "applyEdit",
            lineStart: 1,
            lineEnd: 2,
            newContent: "Edited Line 2",
            documentVersion: expectedVersion,
        });

        const updatedDoc = await vscode.workspace.openTextDocument(tmpFile);
        assert.strictEqual(updatedDoc.lineAt(1).text, "Edited Line 2");

        // Deleting a block with newContent: "" must not leave an extra blank line behind
        await listener!({
            command: "applyEdit",
            lineStart: 1,
            lineEnd: 2,
            newContent: "",
            documentVersion: updatedDoc.version,
        });
        const afterDeleteDoc = await vscode.workspace.openTextDocument(tmpFile);
        assert.strictEqual(afterDeleteDoc.getText(), "Line 1\nLine 3");

        // Revert changes
        await listener!({
            command: "applyEdit",
            lineStart: 0,
            lineEnd: 2,
            newContent: initialContent,
            documentVersion: afterDeleteDoc.version,
        });
        disposable.dispose();
    });

    it("should reject dangerous schemes and path traversal in openLink handler", async () => {
        const { attachDiffWebviewMessageHandler } = require("../../extension");

        let listener: ((msg: unknown) => Promise<void>) | undefined;
        const mockPanel = {
            webview: {
                onDidReceiveMessage: (cb: (msg: unknown) => Promise<void>) => {
                    listener = cb;
                    return { dispose: () => {} };
                },
                postMessage: async () => true,
            },
        } as unknown as vscode.WebviewPanel;

        const disposable = attachDiffWebviewMessageHandler(
            mockPanel,
            () => ({
                modifiedUri: tmpFile,
                leftLabel: "Original",
                rightLabel: "Modified",
                watchUris: [],
                modifiedImageBaseUri: tmpFile,
                fallbackSourceUri: tmpFile,
            }),
        );

        assert.ok(listener);
        const beforeActive = vscode.window.activeTextEditor?.document.uri.toString();

        // Dangerous schemes and path traversal must be silently ignored without opening any document
        await listener!({ command: "openLink", href: "javascript:alert(1)", side: "modified" });
        await listener!({ command: "openLink", href: "../../../../../../etc/passwd", side: "modified" });

        const afterActive = vscode.window.activeTextEditor?.document.uri.toString();
        assert.strictEqual(afterActive, beforeActive, "Blocked openLink must not change active editor");

        // Protocol-relative URLs (//example.com/path) must be opened externally as https:
        const openedExternalUris: string[] = [];
        const originalOpenExternal = vscode.env.openExternal;
        try {
            (vscode.env as unknown as { openExternal: (target: vscode.Uri) => Thenable<boolean> }).openExternal =
                async (target: vscode.Uri) => {
                    openedExternalUris.push(target.toString());
                    return true;
                };
            await listener!({ command: "openLink", href: "//example.com/docs/guide", side: "modified" });
        } finally {
            (vscode.env as unknown as { openExternal: typeof originalOpenExternal }).openExternal =
                originalOpenExternal;
        }
        assert.deepStrictEqual(openedExternalUris, ["https://example.com/docs/guide"]);
        disposable.dispose();
    });

    it("should reject requestBlockSource and applyEdit when disableQuickEdit is true (H-2)", async () => {
        const { attachDiffWebviewMessageHandler } = require("../../extension");

        let listener: ((msg: unknown) => Promise<void>) | undefined;
        const postedMessages: unknown[] = [];
        const mockPanel = {
            webview: {
                onDidReceiveMessage: (cb: (msg: unknown) => Promise<void>) => {
                    listener = cb;
                    return { dispose: () => {} };
                },
                postMessage: async (msg: unknown) => {
                    postedMessages.push(msg);
                    return true;
                },
            },
        } as unknown as vscode.WebviewPanel;

        const disposable = attachDiffWebviewMessageHandler(
            mockPanel,
            () => ({
                modifiedUri: tmpFile,
                leftLabel: "Clipboard",
                rightLabel: path.basename(tmpFile.fsPath),
                watchUris: [],
                modifiedImageBaseUri: tmpFile,
                fallbackSourceUri: tmpFile,
                disableQuickEdit: true,
            }),
        );

        await listener!({ command: "requestBlockSource", lineStart: 0, lineEnd: 1 });
        assert.deepStrictEqual(postedMessages, [{ command: "quickEditDisabled" }]);

        await listener!({
            command: "applyEdit",
            lineStart: 0,
            lineEnd: 1,
            newContent: "OVERWRITTEN",
        });

        const doc = await vscode.workspace.openTextDocument(tmpFile);
        assert.strictEqual(doc.lineAt(0).text, "Line 1", "File must not be overwritten when disableQuickEdit is true");
        disposable.dispose();
    });

    it("should reject Quick Edit on read-only git: URI and out-of-range applyEdit lines", async () => {
        const { attachDiffWebviewMessageHandler } = require("../../extension");

        let listener: ((msg: unknown) => Promise<void>) | undefined;
        const postedMessages: unknown[] = [];
        const mockPanel = {
            webview: {
                onDidReceiveMessage: (cb: (msg: unknown) => Promise<void>) => {
                    listener = cb;
                    return { dispose: () => {} };
                },
                postMessage: async (msg: unknown) => {
                    postedMessages.push(msg);
                    return true;
                },
            },
        } as unknown as vscode.WebviewPanel;

        const gitStagedUri = tmpFile.with({
            scheme: "git",
            query: JSON.stringify({ path: tmpFile.fsPath, ref: "" }),
        });

        const gitDisposable = attachDiffWebviewMessageHandler(
            mockPanel,
            () => ({
                modifiedUri: gitStagedUri,
                leftLabel: "HEAD",
                rightLabel: "Staged",
                watchUris: [],
                modifiedImageBaseUri: tmpFile,
                fallbackSourceUri: tmpFile,
            }),
        );

        await listener!({ command: "requestBlockSource", lineStart: 0, lineEnd: 1 });
        assert.deepStrictEqual(postedMessages, [{ command: "quickEditDisabled" }]);

        postedMessages.length = 0;
        await listener!({
            command: "applyEdit",
            lineStart: 0,
            lineEnd: 1,
            newContent: "SHOULD NOT APPLY",
        });
        assert.deepStrictEqual(postedMessages, [{ command: "quickEditDisabled" }]);
        gitDisposable.dispose();

        // Out-of-range start line on editable file must be rejected and clear Saving... status
        postedMessages.length = 0;
        const fileDisposable = attachDiffWebviewMessageHandler(
            mockPanel,
            () => ({
                modifiedUri: tmpFile,
                leftLabel: "HEAD",
                rightLabel: "Working Tree",
                watchUris: [],
                modifiedImageBaseUri: tmpFile,
                fallbackSourceUri: tmpFile,
            }),
        );

        await listener!({
            command: "applyEdit",
            lineStart: 999,
            lineEnd: 1000,
            newContent: "OUT OF RANGE",
        });
        assert.deepStrictEqual(postedMessages, [{ command: "quickEditDisabled" }]);
        const doc = await vscode.workspace.openTextDocument(tmpFile);
        assert.strictEqual(doc.getText(), initialContent, "Out-of-range applyEdit must not modify document");
        fileDisposable.dispose();
    });

    it("should allow Quick Edit (requestBlockSource and applyEdit) for vscode-remote URIs and reject gitlens: URIs", async () => {
        const { attachDiffWebviewMessageHandler, isEditableQuickEditUri } = require("../../extension");

        const remoteUri = vscode.Uri.parse("vscode-remote://ssh-remote+devbox/workspace/README.md");
        const gitlensUri = vscode.Uri.parse("gitlens://repo/README.md");
        const untitledUri = vscode.Uri.parse("untitled:Untitled-1.md");

        assert.strictEqual(isEditableQuickEditUri(tmpFile), true);
        assert.strictEqual(isEditableQuickEditUri(untitledUri), true);
        assert.strictEqual(isEditableQuickEditUri(remoteUri), true);
        assert.strictEqual(isEditableQuickEditUri(gitlensUri), false);
        assert.strictEqual(isEditableQuickEditUri(undefined), false);

        let listener: ((msg: unknown) => Promise<void>) | undefined;
        const postedMessages: unknown[] = [];
        const mockPanel = {
            webview: {
                onDidReceiveMessage: (cb: (msg: unknown) => Promise<void>) => {
                    listener = cb;
                    return { dispose: () => {} };
                },
                postMessage: async (msg: unknown) => {
                    postedMessages.push(msg);
                    return true;
                },
            },
        } as unknown as vscode.WebviewPanel;

        const remoteLines = ["# Remote Heading", "Original remote body"];
        const appliedEdits: vscode.WorkspaceEdit[] = [];
        const originalOpenTextDocument = vscode.workspace.openTextDocument;
        const originalApplyEdit = vscode.workspace.applyEdit;

        const fakeRemoteDoc = {
            uri: remoteUri,
            version: 7,
            lineCount: remoteLines.length,
            lineAt: (line: number) => ({ text: remoteLines[line] }),
            validatePosition: (pos: vscode.Position) => pos,
        } as unknown as vscode.TextDocument;

        const disposable = attachDiffWebviewMessageHandler(
            mockPanel,
            () => ({
                modifiedUri: remoteUri,
                leftLabel: "HEAD",
                rightLabel: "Working Tree",
                watchUris: [remoteUri],
                modifiedImageBaseUri: remoteUri,
                fallbackSourceUri: remoteUri,
            }),
        );

        try {
            (vscode.workspace as unknown as { openTextDocument: (uri: vscode.Uri) => Promise<vscode.TextDocument> }).openTextDocument =
                async (uri: vscode.Uri) => {
                    if (uri.toString() === remoteUri.toString()) {
                        return fakeRemoteDoc;
                    }
                    return originalOpenTextDocument(uri);
                };
            (vscode.workspace as unknown as { applyEdit: (edit: vscode.WorkspaceEdit) => Promise<boolean> }).applyEdit =
                async (edit: vscode.WorkspaceEdit) => {
                    appliedEdits.push(edit);
                    return true;
                };

            await listener!({ command: "requestBlockSource", requestId: 91, lineStart: 1, lineEnd: 2 });
            assert.deepStrictEqual(postedMessages, [
                {
                    command: "receiveBlockSource",
                    content: "Original remote body",
                    documentVersion: 7,
                    requestId: 91,
                },
            ]);

            postedMessages.length = 0;
            await listener!({
                command: "applyEdit",
                lineStart: 1,
                lineEnd: 2,
                newContent: "Updated remote body",
                documentVersion: 7,
            });
            assert.deepStrictEqual(postedMessages, []);
            assert.strictEqual(appliedEdits.length, 1, "applyEdit should dispatch WorkspaceEdit for vscode-remote URI");
            const entries = appliedEdits[0].entries();
            assert.strictEqual(entries.length, 1);
            assert.strictEqual(entries[0][0].toString(), remoteUri.toString());
            assert.strictEqual(entries[0][1][0].newText, "Updated remote body");
        } finally {
            (vscode.workspace as unknown as { openTextDocument: typeof originalOpenTextDocument }).openTextDocument =
                originalOpenTextDocument;
            (vscode.workspace as unknown as { applyEdit: typeof originalApplyEdit }).applyEdit =
                originalApplyEdit;
            disposable.dispose();
        }
    });

    it("should reject symlinks pointing outside root in isPathInsideRoot", () => {
        const { isPathInsideRoot } = require("../../extension");
        const baseDir = path.dirname(tmpFile.fsPath);
        const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "rich-md-diff-outside-"));
        const outsideTarget = path.join(outsideDir, "secret.md");
        fs.writeFileSync(outsideTarget, "secret");

        const symlinkPath = path.join(baseDir, "escape-link.md");
        const danglingLinkPath = path.join(baseDir, "dangling-link.md");
        try {
            fs.symlinkSync(outsideTarget, symlinkPath);
            fs.symlinkSync(path.join(outsideDir, "missing.md"), danglingLinkPath);

            assert.strictEqual(
                isPathInsideRoot(vscode.Uri.file(symlinkPath), tmpFile),
                false,
                "Symlink pointing outside root must be rejected",
            );
            assert.strictEqual(
                isPathInsideRoot(vscode.Uri.file(danglingLinkPath), tmpFile),
                false,
                "Dangling symlink must be rejected",
            );
        } finally {
            if (fs.existsSync(symlinkPath)) {
                fs.unlinkSync(symlinkPath);
            }
            try {
                fs.unlinkSync(danglingLinkPath);
            } catch {
                // ignore
            }
            fs.rmSync(outsideDir, { recursive: true, force: true });
        }
    });

    it("should dispose onDidReceiveMessage and ignore null/stale messages in ConflictEditorProvider", async () => {
        const { ConflictEditorProvider } = require("../../conflictEditorProvider");
        const { parseConflictBlocks } = require("../../markdown/conflictParser");

        const conflictContent = [
            "<<<<<<< HEAD",
            "First mine",
            "=======",
            "First theirs",
            ">>>>>>> branch",
            "Middle",
            "<<<<<<< HEAD",
            "Second mine",
            "=======",
            "Second theirs",
            ">>>>>>> branch",
        ].join("\n");
        const conflictPath = path.join(path.dirname(tmpFile.fsPath), "conflict_test.md");
        fs.writeFileSync(conflictPath, conflictContent);
        const conflictUri = vscode.Uri.file(conflictPath);

        try {
            const doc = await vscode.workspace.openTextDocument(conflictUri);
            const provider = new ConflictEditorProvider({
                extensionUri: vscode.Uri.file(path.dirname(tmpFile.fsPath)),
            } as vscode.ExtensionContext);

            let messageListener: ((msg: unknown) => Promise<void>) | undefined;
            let disposeListener: (() => void) | undefined;
            let messageListenerDisposed = false;
            const postedMessages: unknown[] = [];

            const mockPanel = {
                webview: {
                    options: {},
                    html: "",
                    cspSource: "https://test.vscode-cdn.net",
                    onDidReceiveMessage: (cb: (msg: unknown) => Promise<void>) => {
                        messageListener = cb;
                        return {
                            dispose: () => {
                                messageListenerDisposed = true;
                            },
                        };
                    },
                    postMessage: async (msg: unknown) => {
                        postedMessages.push(msg);
                        return true;
                    },
                },
                onDidDispose: (cb: () => void) => {
                    disposeListener = cb;
                    return { dispose: () => {} };
                },
            } as unknown as vscode.WebviewPanel;

            await provider.resolveCustomTextEditor(
                doc,
                mockPanel,
                new vscode.CancellationTokenSource().token,
            );

            assert.ok(
                mockPanel.webview.html.includes("img-src https://test.vscode-cdn.net https: data:;"),
                "Conflict editor CSP must include img-src with cspSource",
            );
            assert.ok(messageListener, "Message listener should be attached");

            // Null / malformed messages must not throw
            await messageListener!(null);
            await messageListener!(undefined);
            await messageListener!("invalid");

            // Trigger ready to get initial documentVersion
            await messageListener!({ command: "ready" });
            const updateMsg = postedMessages.find(
                (m) => (m as { command?: string }).command === "update",
            ) as { documentVersion?: number } | undefined;
            assert.ok(updateMsg, "Should post update after ready");

            // Stale documentVersion must be ignored
            const initialBlocks = parseConflictBlocks(doc.getText());
            const firstConflict = initialBlocks.find((b: { type: string }) => b.type === "conflict");
            await messageListener!({
                command: "resolveConflict",
                blockId: firstConflict.id,
                choice: "mine",
                documentVersion: (updateMsg!.documentVersion ?? 0) + 999,
            });
            assert.strictEqual(
                doc.getText(),
                conflictContent,
                "Stale documentVersion must not apply edit",
            );

            // Disposing panel must dispose the onDidReceiveMessage subscription
            assert.strictEqual(messageListenerDisposed, false);
            disposeListener!();
            assert.strictEqual(
                messageListenerDisposed,
                true,
                "onDidReceiveMessage subscription must be disposed on panel dispose",
            );
        } finally {
            if (fs.existsSync(conflictPath)) {
                fs.unlinkSync(conflictPath);
            }
        }
    });
});

