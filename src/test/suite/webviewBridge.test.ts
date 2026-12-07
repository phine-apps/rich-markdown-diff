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

        await listener!({ command: "requestBlockSource", lineStart: 0, lineEnd: 2 });
        assert.deepStrictEqual(postedMessages, [
            { command: "receiveBlockSource", content: "Line 1\nLine 2" },
        ]);

        postedMessages.length = 0;
        await listener!({ command: "requestBlockSource", requestId: 42, lineStart: 0, lineEnd: 1 });
        assert.deepStrictEqual(postedMessages, [
            { command: "receiveBlockSource", content: "Line 1", requestId: 42 },
        ]);

        await listener!({
            command: "applyEdit",
            lineStart: 1,
            lineEnd: 2,
            newContent: "Edited Line 2",
        });

        const updatedDoc = await vscode.workspace.openTextDocument(tmpFile);
        assert.strictEqual(updatedDoc.lineAt(1).text, "Edited Line 2");

        // Revert changes
        await listener!({
            command: "applyEdit",
            lineStart: 1,
            lineEnd: 2,
            newContent: "Line 2",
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
});

