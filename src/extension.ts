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

import * as vscode from "vscode";
import { ConflictEditorProvider } from "./conflictEditorProvider";
import { MarkdownDiffProvider } from "./markdownDiff";
import {
  describeComparisonSide,
  GitRepository,
  resolveSingleFileComparison,
  tryGetGitApi,
} from "./gitDiffResolver";
import { resolveBlameInfo } from "./gitBlameResolver";
import {
  CommandTarget,
  ComparisonUriPair,
  getActiveDiffTabUriPair,
  getActiveFilePairComparison,
  getActiveRevisionComparison,
  getCommandTarget,
  getFileUriFromCommandArg,
  getFilePairComparison,
  getRevisionComparison,
  refersToSameFile,
  toFileBackedUri,
} from "./commandTarget";
import * as path from "path";
import * as l10n from "@vscode/l10n";
import { isPathWithinAllowedRoots, prepareExportHtml } from "./exportHtml";

/**
 * Escapes HTML special characters to prevent XSS in webview content.
 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// We need to track active panels to dispatch commands to them
let activePanel: vscode.WebviewPanel | undefined;
const panelResourceRoots = new WeakMap<vscode.WebviewPanel, readonly vscode.Uri[]>();
let selectedForCompareUri: vscode.Uri | undefined;
let activeEditorRepositorySubscription: vscode.Disposable | undefined;
let activeEditorRepository: GitRepository | undefined;
let contextUpdateGeneration = 0;
let lastCanShowRenderedDiff: boolean | undefined;
let runtimeDiagnosticsChannel: vscode.OutputChannel | undefined;
let recommendLinkAssistantTimeout: NodeJS.Timeout | undefined;

const EDITABLE_QUICK_EDIT_SCHEMES = new Set([
  "file",
  "untitled",
  "vscode-remote",
]);

/**
 * Returns true if the given URI belongs to an editable document scheme supported by Quick Edit.
 */
export function isEditableQuickEditUri(
  uri: vscode.Uri | undefined,
): uri is vscode.Uri {
  return Boolean(uri && EDITABLE_QUICK_EDIT_SCHEMES.has(uri.scheme));
}

function affectsDiffConfiguration(e: vscode.ConfigurationChangeEvent): boolean {
  return (
    e.affectsConfiguration("rich-markdown-diff.showGutterMarkers") ||
    e.affectsConfiguration("rich-markdown-diff.showGitBlame") ||
    e.affectsConfiguration("rich-markdown-diff.lineHoverDelay") ||
    e.affectsConfiguration("rich-markdown-diff.insertedColor") ||
    e.affectsConfiguration("rich-markdown-diff.deletedColor") ||
    e.affectsConfiguration("rich-markdown-diff.defaultViewMode") ||
    e.affectsConfiguration("rich-markdown-diff.defaultFoldUnchanged")
  );
}
let isWebviewReadyForTesting = false; // Flag for health tests

const markdownExtensions = [
  ".md",
  ".markdown",
  ".mdown",
  ".mkdn",
  ".mdwn",
  ".mdtxt",
  ".mdtext",
];

interface DiffPanelState {
  originalUri?: vscode.Uri;
  modifiedUri?: vscode.Uri;
  leftLabel?: string;
  rightLabel?: string;
  watchUris: readonly vscode.Uri[];
  repository?: GitRepository;
  originalImageBaseUri?: vscode.Uri;
  modifiedImageBaseUri?: vscode.Uri;
  fallbackSourceUri: vscode.Uri;
  disableQuickEdit?: boolean;
}

interface RuntimeDiagnosticsPayload {
  reason: string;
  reportId?: number;
  metrics?: unknown;
  recentEvents?: unknown;
  extra?: unknown;
}

type DiffPanelUpdateTrigger = "initial" | "document" | "repository";
type ResolveDiffPanelState = (options?: {
  refreshComparisonStatus?: boolean;
  trigger?: DiffPanelUpdateTrigger;
}) => Promise<DiffPanelState>;

function getRuntimeDiagnosticsChannel() {
  runtimeDiagnosticsChannel ??= vscode.window.createOutputChannel(
    "Rich Markdown Diff Diagnostics",
  );
  return runtimeDiagnosticsChannel;
}

function appendRuntimeDiagnostics(
  panel: vscode.WebviewPanel,
  state: DiffPanelState | undefined,
  payload: RuntimeDiagnosticsPayload,
) {
  const channel = getRuntimeDiagnosticsChannel();
  const heading = [
    `[${new Date().toISOString()}] ${panel.title}`,
    state?.leftLabel && state?.rightLabel
      ? `${state.leftLabel} -> ${state.rightLabel}`
      : undefined,
    payload.reportId !== undefined ? `report #${payload.reportId}` : undefined,
    payload.reason,
  ]
    .filter(Boolean)
    .join(" | ");

  channel.appendLine(heading);
  channel.appendLine(
    JSON.stringify(
      {
        reason: payload.reason,
        metrics: payload.metrics,
        recentEvents: payload.recentEvents,
        extra: payload.extra,
      },
      null,
      2,
    ),
  );
  channel.appendLine("");
}

/**
 * Get minimal distinguishable paths for display in diff titles.
 * If filenames are different, returns just the basename.
 * If filenames are the same, includes parent directories to distinguish them.
 */
function getMinimalPathForDisplay(
  path1: string,
  path2: string,
): { left: string; right: string } {
  const base1 = path.basename(path1);
  const base2 = path.basename(path2);

  // If basenames are different, just use basenames
  if (base1 !== base2) {
    return { left: base1, right: base2 };
  }

  // If basenames are the same, include parent directories until they differ
  const parts1 = path1.split(path.sep).filter((p) => p);
  const parts2 = path2.split(path.sep).filter((p) => p);

  // Find the minimum number of segments needed to distinguish the paths
  let segmentsNeeded = 1;
  while (segmentsNeeded < Math.max(parts1.length, parts2.length)) {
    const suffix1 = parts1.slice(-segmentsNeeded).join(path.sep);
    const suffix2 = parts2.slice(-segmentsNeeded).join(path.sep);
    if (suffix1 !== suffix2) {
      return { left: suffix1, right: suffix2 };
    }
    segmentsNeeded++;
  }

  // Fallback: use full paths if we can't distinguish
  return { left: path1, right: path2 };
}

/**
 * Creates a function to resolve relative image paths to webview-compatible URIs.
 *
 * @param fileUri - The URI of the Markdown file being rendered.
 * @param webview - The webview panel where images will be displayed.
 * @returns A function that takes an image source and returns a resolved URI string.
 */
export function createImageResolver(fileUri: vscode.Uri, webview: vscode.Webview) {
  // Normalize to file-backed URI for resolution
  const baseUri = toFileBackedUri(fileUri);

  return (src: string) => {
    // Check if absolute or protocol-relative URL (http, https, data, //cdn..., etc.)
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith("//")) {
      return src;
    }

    try {
      // Separate optional query/fragment suffix (e.g. ?v=1 or #gh-dark-mode-only)
      const suffixIdx = src.search(/[?#]/);
      const rawPath = suffixIdx >= 0 ? src.slice(0, suffixIdx) : src;
      const suffix = suffixIdx >= 0 ? src.slice(suffixIdx) : "";
      if (!rawPath) {
        return src;
      }

      let decodedPath = rawPath;
      try {
        decodedPath = decodeURIComponent(rawPath);
      } catch {
        // Keep rawPath if percent-encoding is malformed
      }

      // Resolve path relative to the document or workspace root for root-relative paths
      let resolvedUri: vscode.Uri;
      if (decodedPath.startsWith("/")) {
        const workspaceFolder =
          vscode.workspace.getWorkspaceFolder(baseUri) ??
          vscode.workspace.workspaceFolders?.[0];
        const fsUri = vscode.Uri.file(decodedPath);
        if (workspaceFolder && !isPathInsideRoot(fsUri, baseUri)) {
          resolvedUri = vscode.Uri.joinPath(
            workspaceFolder.uri,
            decodedPath.replace(/^\/+/, ""),
          );
        } else {
          resolvedUri = fsUri;
        }
      } else {
        resolvedUri = vscode.Uri.joinPath(baseUri, "..", decodedPath);
      }
      return webview.asWebviewUri(resolvedUri).toString() + suffix;
    } catch (e) {
      console.warn("Failed to resolve image path:", src, e);
      return src;
    }
  };
}

export function getWebviewTranslations() {
  return {
    "Markdown Diff": l10n.t("Markdown Diff"),
    Original: l10n.t("Original"),
    Modified: l10n.t("Modified"),
    "Open in Editor": l10n.t("Open in Editor"),
    "Scanning...": l10n.t("Scanning..."),
    "Found {0} groups": l10n.t("Found {0} groups"),
    "No changes found": l10n.t("No changes found"),
    "Error: {0}": l10n.t("Error: {0}"),
    "Change {0} of {1}": l10n.t("Change {0} of {1}"),
    "Folded {0} (Original) / {1} (Modified) blocks": l10n.t(
      "Folded {0} (Original) / {1} (Modified) blocks",
    ),
    "{0} unchanged blocks": l10n.t("{0} unchanged blocks"),
    "Click to expand": l10n.t("Click to expand"),
    "No headings": l10n.t("No headings"),
    Top: l10n.t("Top"),
    "Side-by-Side": l10n.t("Side-by-Side"),
    Swipe: l10n.t("Swipe"),
    "Onion Skin": l10n.t("Onion Skin"),
    "Loading source...": l10n.t("Loading source..."),
    Cancel: l10n.t("Cancel"),
    Save: l10n.t("Save"),
    "Saving...": l10n.t("Saving..."),
  };
}

function getL10nBundleUri(context: vscode.ExtensionContext): vscode.Uri {
  const language = vscode.env.language.toLowerCase();

  if (language.startsWith("ja")) {
    return vscode.Uri.joinPath(
      context.extensionUri,
      "l10n",
      "bundle.l10n.ja.json",
    );
  }

  if (language === "zh-cn" || language.startsWith("zh-hans")) {
    return vscode.Uri.joinPath(
      context.extensionUri,
      "l10n",
      "bundle.l10n.zh-cn.json",
    );
  }

  return vscode.Uri.joinPath(context.extensionUri, "l10n", "bundle.l10n.json");
}

function getDiffConfiguration() {
  const config = vscode.workspace.getConfiguration("rich-markdown-diff");
  const showGutterMarkers = config.get<boolean>("showGutterMarkers", true);
  const showGitBlame = config.get<boolean>("showGitBlame", true);
  const rawLineHoverDelay = config.get<unknown>("lineHoverDelay", 500);
  const lineHoverDelay =
    typeof rawLineHoverDelay === "number" &&
    Number.isFinite(rawLineHoverDelay) &&
    rawLineHoverDelay >= 0
      ? rawLineHoverDelay
      : 500;
  const insertedColor = config.get<string>("insertedColor", "");
  const deletedColor = config.get<string>("deletedColor", "");
  const defaultViewMode = config.get<string>("defaultViewMode", "side-by-side");
  const defaultFoldUnchanged = config.get<boolean>("defaultFoldUnchanged", false);
  return {
    showGutterMarkers,
    showGitBlame,
    lineHoverDelay,
    insertedColor,
    deletedColor,
    defaultViewMode,
    defaultFoldUnchanged,
  };
}

function isMarkdownPath(fsPath: string): boolean {
  return markdownExtensions.includes(path.extname(fsPath).toLowerCase());
}

function ensureMarkdownUri(uri: vscode.Uri): boolean {
  if (!isMarkdownPath(uri.fsPath)) {
    const ext = path.extname(uri.fsPath).toLowerCase();
    vscode.window.showInformationMessage(
      l10n.t(
        "Markdown Diff only works for Markdown files (found '{0}').",
        ext,
      ),
    );
    return false;
  }
  return true;
}

function getParentDirectoryUris(
  uris: readonly (vscode.Uri | undefined)[],
): vscode.Uri[] {
  const seen = new Set<string>();
  const result: vscode.Uri[] = [];
  for (const uri of uris) {
    if (!uri) {
      continue;
    }
    const fileUri = toFileBackedUri(uri);
    if (fileUri.scheme !== "file" || !fileUri.fsPath) {
      continue;
    }
    const dirPath = path.dirname(path.resolve(fileUri.fsPath));
    const key = process.platform === "win32" ? dirPath.toLowerCase() : dirPath;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(vscode.Uri.file(dirPath));
    }
  }
  return result;
}

function getDiffPanelOptions(
  context: vscode.ExtensionContext,
  extraResourceRoots: readonly vscode.Uri[] = [],
) {
  const seen = new Set<string>();
  const localResourceRoots: vscode.Uri[] = [];
  const candidates = [
    vscode.Uri.joinPath(context.extensionUri, "media"),
    vscode.Uri.joinPath(context.extensionUri, "data"),
    ...(vscode.workspace.workspaceFolders?.map((folder) => folder.uri) ?? []),
    ...extraResourceRoots,
  ];
  for (const root of candidates) {
    const key =
      process.platform === "win32"
        ? root.fsPath.toLowerCase()
        : root.fsPath;
    if (!seen.has(key)) {
      seen.add(key);
      localResourceRoots.push(root);
    }
  }
  return {
    enableScripts: true,
    enableFindWidget: true,
    localResourceRoots,
  };
}

function attachPanelTracking(panel: vscode.WebviewPanel) {
  panel.onDidChangeViewState((e) => {
    if (e.webviewPanel.active) {
      activePanel = e.webviewPanel;
      vscode.commands.executeCommand(
        "setContext",
        "rich-markdown-diff.isDiffActive",
        true,
      );
    } else if (activePanel === e.webviewPanel) {
      activePanel = undefined;
      vscode.commands.executeCommand(
        "setContext",
        "rich-markdown-diff.isDiffActive",
        false,
      );
    }
  });

  panel.onDidDispose(() => {
    if (activePanel === panel) {
      activePanel = undefined;
      vscode.commands.executeCommand(
        "setContext",
        "rich-markdown-diff.isDiffActive",
        false,
      );
    }
  });

  if (panel.active) {
    activePanel = panel;
    vscode.commands.executeCommand(
      "setContext",
      "rich-markdown-diff.isDiffActive",
      true,
    );
  }
}

function getWebviewAssetUris(
  panel: vscode.WebviewPanel,
  extensionUri: vscode.Uri,
) {
  return {
    katexCssUri: panel.webview.asWebviewUri(
      vscode.Uri.joinPath(extensionUri, "media", "katex", "katex.min.css"),
    ),
    katexFontBaseUri: panel.webview.asWebviewUri(
      vscode.Uri.joinPath(extensionUri, "media", "katex", "fonts"),
    ),
    mermaidJsUri: panel.webview.asWebviewUri(
      vscode.Uri.joinPath(extensionUri, "media", "mermaid", "mermaid.min.js"),
    ),
    hljsLightCssUri: panel.webview.asWebviewUri(
      vscode.Uri.joinPath(extensionUri, "media", "highlight", "github.min.css"),
    ),
    hljsDarkCssUri: panel.webview.asWebviewUri(
      vscode.Uri.joinPath(
        extensionUri,
        "media",
        "highlight",
        "github-dark.min.css",
      ),
    ),
  };
}

async function buildKatexCssInline(
  extensionUri: vscode.Uri,
  fontBaseUri: vscode.Uri,
): Promise<string> {
  const cssPath = vscode.Uri.joinPath(
    extensionUri,
    "media",
    "katex",
    "katex.min.css",
  );
  const cssBytes = await vscode.workspace.fs.readFile(cssPath);
  const cssText = Buffer.from(cssBytes).toString("utf8");
  return cssText.replace(/url\(fonts\//g, `url(${fontBaseUri.toString()}/`);
}

function isMarkdownDocument(document: vscode.TextDocument): boolean {
  return (
    document.languageId === "markdown" || isMarkdownPath(document.uri.fsPath)
  );
}

async function tryOpenMarkdownDocument(
  uri: vscode.Uri | undefined,
  sourceLabel: string,
): Promise<vscode.TextDocument | undefined> {
  if (!uri) {
    return undefined;
  }

  try {
    return await vscode.workspace.openTextDocument(uri);
  } catch (error) {
    console.error(`Failed to open document from ${sourceLabel}:`, error);
    return undefined;
  }
}

async function resolveMarkdownDocument(
  uri?: vscode.Uri,
): Promise<vscode.TextDocument | undefined> {
  let document = await tryOpenMarkdownDocument(uri, "URI");

  if (!document) {
    const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab;
    if (activeTab) {
      if (
        activeTab.input instanceof vscode.TabInputCustom &&
        activeTab.input.viewType === "vscode.markdown.preview.editor"
      ) {
        document = await tryOpenMarkdownDocument(
          activeTab.input.uri,
          "Preview Tab",
        );
      } else if (activeTab.input instanceof vscode.TabInputText) {
        document = await tryOpenMarkdownDocument(
          activeTab.input.uri,
          "Text Tab",
        );
      }
    }
  }

  if (!document && vscode.window.activeTextEditor) {
    document = vscode.window.activeTextEditor.document;
  }

  if (!document) {
    const visibleMarkdown = vscode.window.visibleTextEditors.find((editor) =>
      isMarkdownDocument(editor.document),
    );
    if (visibleMarkdown) {
      document = visibleMarkdown.document;
    }
  }

  if (!document) {
    document = vscode.workspace.textDocuments.find((openDocument) =>
      isMarkdownDocument(openDocument),
    );
  }

  return document && isMarkdownDocument(document) ? document : undefined;
}

async function readDocumentText(uri?: vscode.Uri): Promise<string> {
  if (!uri) {
    return "";
  }

  if (uri.scheme === "file") {
    const openDoc = vscode.workspace.textDocuments.find(
      (doc) => doc.uri.toString() === uri.toString(),
    );
    if (openDoc && openDoc.isDirty) {
      return openDoc.getText();
    }
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      return new TextDecoder("utf-8").decode(bytes);
    } catch {
      // Fall back to openTextDocument if direct disk read fails
    }
  }

  try {
    const document = await vscode.workspace.openTextDocument(uri);
    return document.getText();
  } catch (error) {
    console.warn(
      "Failed to read document for Markdown diff:",
      uri.toString(),
      error,
    );
    return "";
  }
}

function toDiffPanelState(
  comparison: Awaited<ReturnType<typeof resolveSingleFileComparison>>,
): DiffPanelState {
  return {
    originalUri: comparison.originalUri,
    modifiedUri: comparison.modifiedUri,
    leftLabel: comparison.originalLabel,
    rightLabel: comparison.modifiedLabel,
    watchUris: comparison.watchUris,
    repository: comparison.repository,
    originalImageBaseUri: comparison.originalUri ?? comparison.targetUri,
    modifiedImageBaseUri: comparison.modifiedUri ?? comparison.targetUri,
    fallbackSourceUri: comparison.targetUri,
  };
}

function isDocumentDirty(uri: vscode.Uri): boolean {
  return vscode.workspace.textDocuments.some(
    (document) =>
      document.uri.toString() === uri.toString() && document.isDirty,
  );
}

function isActionableSingleFileComparison(
  comparison: Awaited<ReturnType<typeof resolveSingleFileComparison>>,
  isDirty = false,
): boolean {
  if (comparison.kind === "fileOnly") {
    return isDirty;
  }

  return comparison.kind !== "cleanHeadToWorkingTree" || isDirty;
}

/**
 * Sets the `canShowRenderedDiff` context key, but only when the value actually
 * changed and this update has not been superseded by a newer one.
 *
 * @param canShow - Whether the rendered diff command should be offered.
 * @param generation - The generation this update belongs to; a mismatch means a
 *   later update already ran, so this one is dropped.
 */
async function setCanShowRenderedDiff(
  canShow: boolean,
  generation: number,
): Promise<void> {
  if (generation !== contextUpdateGeneration) {
    return;
  }

  if (lastCanShowRenderedDiff === canShow) {
    return;
  }

  lastCanShowRenderedDiff = canShow;
  await vscode.commands.executeCommand(
    "setContext",
    "rich-markdown-diff.canShowRenderedDiff",
    canShow,
  );
}

async function updateRenderedDiffContext(
  editor: vscode.TextEditor | undefined = vscode.window.activeTextEditor,
) {
  const myGen = ++contextUpdateGeneration;

  if (
    !editor ||
    (!isMarkdownPath(editor.document.uri.fsPath) &&
      !isMarkdownDocument(editor.document))
  ) {
    // Keep canShowRenderedDiff true if any visible text editor has a markdown
    // file, so the diff icon stays available when switching between the source
    // editor and its preview panel (e.g. "Open Preview to the Side").
    const hasVisibleMarkdownEditor = vscode.window.visibleTextEditors.some(
      (e) =>
        isMarkdownPath(e.document.uri.fsPath) || isMarkdownDocument(e.document),
    );

    if (myGen !== contextUpdateGeneration) {
      return;
    }

    if (!hasVisibleMarkdownEditor) {
      activeEditorRepositorySubscription?.dispose();
      activeEditorRepositorySubscription = undefined;
      activeEditorRepository = undefined;
      await setCanShowRenderedDiff(false, myGen);
    } else if (!lastCanShowRenderedDiff) {
      // A markdown editor is visible but context was previously disabled or
      // uninitialized — re-evaluate by finding the visible markdown editor.
      const mdEditor = vscode.window.visibleTextEditors.find(
        (e) =>
          isMarkdownPath(e.document.uri.fsPath) ||
          isMarkdownDocument(e.document),
      );
      if (mdEditor) {
        void updateRenderedDiffContext(mdEditor);
      }
    }
    return;
  }

  // A committed revision diff (opened from the Source Control Graph, say) is
  // renderable, but the comparison resolved below only sees the working tree
  // and index and would classify the file as unchanged. Detect it from the
  // active diff tab so the editor context menu offers the command too, matching
  // the title bar button that the diff editor already shows. The markdown check
  // stops a non-markdown diff in another editor group from enabling the key.
  // A diff of two Markdown files on disk (`code --diff a.md b.md`) is just as
  // renderable and invisible to the git-based comparison below, so it enables
  // the key the same way.
  const activeRevision = getActiveRevisionComparison();
  const activeFilePair = getActiveFilePairComparison();
  if (
    (activeRevision &&
      (isMarkdownPath(toFileBackedUri(activeRevision.modifiedUri).fsPath) ||
        isMarkdownPath(toFileBackedUri(activeRevision.originalUri).fsPath))) ||
    (activeFilePair &&
      isMarkdownPath(activeFilePair.originalUri.fsPath) &&
      isMarkdownPath(activeFilePair.modifiedUri.fsPath))
  ) {
    activeEditorRepositorySubscription?.dispose();
    activeEditorRepositorySubscription = undefined;
    activeEditorRepository = undefined;
    await setCanShowRenderedDiff(true, myGen);
    return;
  }

  // Normalize git: / vscode-userdata: URIs to file: URIs so the git API
  // can locate the repository (e.g. when the built-in diff editor is focused).
  const editorUri = editor.document.uri;
  const resolvedUri =
    editorUri.scheme !== "file" && editorUri.fsPath
      ? vscode.Uri.file(editorUri.fsPath)
      : editorUri;

  const comparison = await resolveSingleFileComparison(
    resolvedUri,
    "auto",
    undefined,
    { refreshStatus: false },
  );
  if (myGen !== contextUpdateGeneration) {
    return;
  }

  const canShow = isActionableSingleFileComparison(
    comparison,
    editor.document.isDirty,
  );
  await setCanShowRenderedDiff(canShow, myGen);

  if (myGen !== contextUpdateGeneration) {
    return;
  }

  const gitApi = await tryGetGitApi();
  if (myGen !== contextUpdateGeneration) {
    return;
  }

  const repository = gitApi?.getRepository(resolvedUri) ?? undefined;
  if (repository === activeEditorRepository && activeEditorRepositorySubscription) {
    return;
  }

  activeEditorRepositorySubscription?.dispose();
  activeEditorRepositorySubscription = undefined;
  activeEditorRepository = repository;

  if (!repository) {
    return;
  }

  activeEditorRepositorySubscription = repository.state.onDidChange(() => {
    void updateRenderedDiffContext(vscode.window.activeTextEditor);
  });
}

async function renderDiffPanel(
  panel: vscode.WebviewPanel,
  context: vscode.ExtensionContext,
  diffProvider: MarkdownDiffProvider,
  state: DiffPanelState,
  lastContentKey?: string,
): Promise<string> {
  const originalContent = await readDocumentText(state.originalUri);
  const modifiedContent = await readDocumentText(state.modifiedUri);

  const contentKey = `${originalContent}\0${modifiedContent}\0${state.leftLabel}\0${state.rightLabel}`;
  if (lastContentKey !== undefined && contentKey === lastContentKey) {
    return contentKey;
  }

  const {
    showGutterMarkers,
    showGitBlame,
    lineHoverDelay,
    insertedColor,
    deletedColor,
    defaultViewMode,
    defaultFoldUnchanged,
  } = getDiffConfiguration();

  // Only resolve git blame when content actually changed, blame is enabled, and the
  // URI itself is file-backed (avoiding working-tree blame on git: revision/staged sides).
  const [originalBlame, modifiedBlame] = showGitBlame
    ? await Promise.all([
        state.originalUri ? resolveBlameInfo(state.originalUri) : Promise.resolve(undefined),
        state.modifiedUri ? resolveBlameInfo(state.modifiedUri) : Promise.resolve(undefined),
      ])
    : [undefined, undefined];

  await diffProvider.waitForReady();

  const originalResolver = state.originalImageBaseUri
    ? createImageResolver(state.originalImageBaseUri, panel.webview)
    : undefined;
  const modifiedResolver = state.modifiedImageBaseUri
    ? createImageResolver(state.modifiedImageBaseUri, panel.webview)
    : undefined;

  const {
    html: diffHtml,
    marpCss,
    marpJs,
  } = diffProvider.computeDiff(
    originalContent,
    modifiedContent,
    modifiedResolver,
    originalResolver,
  );
  const assets = getWebviewAssetUris(panel, context.extensionUri);
  const katexCssInline = await buildKatexCssInline(
    context.extensionUri,
    assets.katexFontBaseUri,
  );

  const html = diffProvider.getWebviewContent(
    diffHtml,
    katexCssInline,
    assets.mermaidJsUri.toString(),
    assets.hljsLightCssUri.toString(),
    assets.hljsDarkCssUri.toString(),
    state.leftLabel,
    state.rightLabel,
    panel.webview.cspSource,
    getWebviewTranslations(),
    marpCss,
    marpJs,
    {
      original: originalBlame,
      modified: modifiedBlame,
    },
    showGutterMarkers,
    showGitBlame,
    lineHoverDelay,
    insertedColor,
    deletedColor,
    defaultViewMode,
    defaultFoldUnchanged,
  );
  panel.webview.html = html;

  return contentKey;
}

/**
 * Attaches the shared Webview message handler for diff panels (used by both
 * git/file diff panels and the clipboard diff panel).
 */
export function attachDiffWebviewMessageHandler(
  panel: vscode.WebviewPanel,
  getState: () => DiffPanelState | undefined,
  options?: { originalUnavailableMessage?: string },
): vscode.Disposable {
  return panel.webview.onDidReceiveMessage(async (rawMessage: unknown) => {
    if (!rawMessage || typeof rawMessage !== "object") {
      return;
    }
    const message = rawMessage as Record<string, any>;
    if (message.command === "ready") {
      isWebviewReadyForTesting = true;
      return;
    }

    const currentState = getState();

    if (message.command === "runtimeDiagnostics") {
      if (
        message.payload &&
        typeof message.payload === "object" &&
        typeof message.payload.reason === "string"
      ) {
        appendRuntimeDiagnostics(
          panel,
          currentState,
          message.payload as RuntimeDiagnosticsPayload,
        );
      }
      return;
    }

    if (message.command === "searchTag") {
      if (typeof message.tag !== "string") {
        return;
      }
      vscode.commands.executeCommand("workbench.action.findInFiles", {
        query: message.tag,
        triggerSearch: true,
        isCaseSensitive: false,
        isRegex: false,
      });
      return;
    }

    if (message.command === "requestBlockSource" && currentState) {
      if (currentState.disableQuickEdit) {
        panel.webview.postMessage({ command: "quickEditDisabled" });
        vscode.window.showInformationMessage(
          l10n.t("Quick Edit is disabled when comparing a text selection."),
        );
        return;
      }
      const uri = currentState.modifiedUri ?? currentState.fallbackSourceUri;
      if (!isEditableQuickEditUri(uri)) {
        panel.webview.postMessage({ command: "quickEditDisabled" });
        vscode.window.showInformationMessage(
          l10n.t("Quick Edit is only available for editable files."),
        );
        return;
      }
      const start = message.lineStart;
      const end = message.lineEnd;
      if (
        typeof start !== "number" ||
        typeof end !== "number" ||
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 0 ||
        end < start
      ) {
        panel.webview.postMessage({ command: "quickEditDisabled" });
        return;
      }
      try {
        const document = await vscode.workspace.openTextDocument(uri);
        const clampedEnd = Math.min(end, document.lineCount);
        let content = "";
        for (let i = start; i < clampedEnd; i++) {
          content += document.lineAt(i).text + (i < clampedEnd - 1 ? "\n" : "");
        }
        const response: {
          command: "receiveBlockSource";
          content: string;
          documentVersion: number;
          requestId?: number | string;
        } = {
          command: "receiveBlockSource",
          content,
          documentVersion: document.version,
        };
        if (
          typeof message.requestId === "number" ||
          typeof message.requestId === "string"
        ) {
          response.requestId = message.requestId;
        }
        panel.webview.postMessage(response);
      } catch (e) {
        panel.webview.postMessage({ command: "quickEditDisabled" });
        console.error("Failed to read block source:", e);
      }
      return;
    }

    if (message.command === "applyEdit" && currentState) {
      if (currentState.disableQuickEdit) {
        panel.webview.postMessage({ command: "quickEditDisabled" });
        vscode.window.showInformationMessage(
          l10n.t("Quick Edit is disabled when comparing a text selection."),
        );
        return;
      }
      const uri = currentState.modifiedUri ?? currentState.fallbackSourceUri;
      const start = message.lineStart;
      const end = message.lineEnd;
      const newContent = message.newContent;

      if (!isEditableQuickEditUri(uri)) {
        panel.webview.postMessage({ command: "quickEditDisabled" });
        vscode.window.showInformationMessage(
          l10n.t("Quick Edit is only available for editable files."),
        );
        return;
      }

      if (
        typeof start !== "number" ||
        typeof end !== "number" ||
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        typeof newContent !== "string" ||
        start < 0 ||
        end < start
      ) {
        panel.webview.postMessage({ command: "quickEditDisabled" });
        return;
      }

      try {
        const document = await vscode.workspace.openTextDocument(uri);
        if (
          message.documentVersion !== undefined &&
          (typeof message.documentVersion !== "number" ||
            !Number.isInteger(message.documentVersion) ||
            message.documentVersion !== document.version)
        ) {
          panel.webview.postMessage({ command: "quickEditDisabled" });
          vscode.window.showWarningMessage(
            l10n.t(
              "The document has changed since Quick Edit opened. Please try again after the diff refreshes.",
            ),
          );
          return;
        }

        if (start >= document.lineCount) {
          panel.webview.postMessage({ command: "quickEditDisabled" });
          vscode.window.showWarningMessage(
            l10n.t(
              "Quick Edit target lines are out of range. Please try again after the diff refreshes.",
            ),
          );
          return;
        }

        const edit = new vscode.WorkspaceEdit();

        // Construct range. end is exclusive line in markdown-it,
        // but in VS Code Range, (start, 0) to (end, 0) means lines [start, end-1].
        // To replace full lines including trailing newline of the last line:
        const range = new vscode.Range(
          new vscode.Position(start, 0),
          document.validatePosition(new vscode.Position(end, 0)),
        );

        // Ensure non-empty newContent ends with newline if we replaced full lines
        let text = newContent;
        if (text.length > 0 && end < document.lineCount && !text.endsWith("\n")) {
          text += "\n";
        }

        edit.replace(uri, range, text);
        const applied = await vscode.workspace.applyEdit(edit);
        if (!applied) {
          panel.webview.postMessage({ command: "quickEditDisabled" });
        }
      } catch (e) {
        panel.webview.postMessage({ command: "quickEditDisabled" });
        vscode.window.showErrorMessage(
          l10n.t("Failed to apply edit: {0}", String(e)),
        );
      }
      return;
    }

    if (message.command === "openLink" && currentState) {
      if (typeof message.href !== "string" || message.href.trim().length === 0) {
        return;
      }
      const rawHref = message.href.trim();
      const lowerHref = rawHref.toLowerCase();
      if (
        lowerHref.startsWith("http://") ||
        lowerHref.startsWith("https://") ||
        lowerHref.startsWith("mailto:") ||
        /^\/\/[^/\s]/.test(rawHref)
      ) {
        const externalHref = rawHref.startsWith("//")
          ? `https:${rawHref}`
          : rawHref;
        try {
          await vscode.env.openExternal(vscode.Uri.parse(externalHref, true));
        } catch (error) {
          vscode.window.showErrorMessage(
            l10n.t("Could not open link: {0}", String(error)),
          );
        }
        return;
      }

      // Reject any other explicit URI scheme (e.g. javascript:, data:, command:, file:)
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawHref)) {
        return;
      }

      const baseSideUri =
        message.side === "original"
          ? (currentState.originalUri ?? currentState.fallbackSourceUri)
          : (currentState.modifiedUri ?? currentState.fallbackSourceUri);
      if (!baseSideUri) {
        return;
      }

      const hashIndex = rawHref.indexOf("#");
      const beforeHash = hashIndex >= 0 ? rawHref.slice(0, hashIndex) : rawHref;
      const fragment = hashIndex >= 0 ? rawHref.slice(hashIndex + 1) : "";
      const queryIndex = beforeHash.indexOf("?");
      const rawPathPart =
        queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
      if (!rawPathPart) {
        return;
      }

      let decodedPath: string;
      try {
        decodedPath = decodeURIComponent(rawPathPart);
      } catch {
        return;
      }

      if (decodedPath.includes("\0") || /^[a-zA-Z]:[\\/]/.test(decodedPath)) {
        return;
      }

      const cleanBase = toFileBackedUri(baseSideUri);
      let targetUri: vscode.Uri;
      if (decodedPath.startsWith("/")) {
        const workspaceFolder =
          vscode.workspace.getWorkspaceFolder(cleanBase) ??
          vscode.workspace.workspaceFolders?.[0];
        if (!workspaceFolder) {
          return;
        }
        targetUri = vscode.Uri.joinPath(
          workspaceFolder.uri,
          decodedPath.replace(/^\/+/, ""),
        );
      } else {
        targetUri = vscode.Uri.joinPath(cleanBase, "..", decodedPath);
      }

      if (!isPathInsideRoot(targetUri, cleanBase)) {
        return;
      }

      try {
        const doc = await vscode.workspace.openTextDocument(targetUri);
        const editor = await vscode.window.showTextDocument(doc, {
          preserveFocus: false,
        });
        const lineMatch = /^L(\d+)(?:-L?(\d+))?$/i.exec(fragment);
        if (lineMatch) {
          const startLine = Math.max(0, parseInt(lineMatch[1], 10) - 1);
          const endLine = lineMatch[2]
            ? Math.max(startLine, parseInt(lineMatch[2], 10) - 1)
            : startLine;
          const range = new vscode.Range(startLine, 0, endLine, 0);
          editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
          editor.selection = new vscode.Selection(range.start, range.end);
        }
      } catch (error) {
        vscode.window.showErrorMessage(
          l10n.t("Could not open file: {0}", String(error)),
        );
      }
      return;
    }

    if (message.command !== "openSource" || !currentState) {
      return;
    }

    // Only a double-click honors `doubleClickAction`; wikilinks/embeds and the
    // explicit "Open in Editor" button always open their own target.
    if (
      message.doubleClick === true &&
      !message.page &&
      vscode.workspace
        .getConfiguration("rich-markdown-diff")
        .get<string>("doubleClickAction", "openSource") === "openModifiedBeside"
    ) {
      const modifiedUri = currentState.modifiedUri ?? currentState.fallbackSourceUri;
      if (modifiedUri) {
        await openModifiedBeside(modifiedUri, message.line);
        return;
      }
    }

    const uriToOpen =
      message.side === "original"
        ? currentState.originalUri
        : (currentState.modifiedUri ?? currentState.fallbackSourceUri);

    if (!uriToOpen) {
      vscode.window.showInformationMessage(
        message.side === "original" && options?.originalUnavailableMessage
          ? options.originalUnavailableMessage
          : l10n.t("No source is available for this side of the diff."),
      );
      return;
    }

    if (typeof message.page === "string" && message.page.length > 0) {
      const resolvedUri = await resolveWikilinkUri(message.page, uriToOpen);
      if (resolvedUri) {
        try {
          const document = await vscode.workspace.openTextDocument(resolvedUri);
          await vscode.window.showTextDocument(document, {
            viewColumn: vscode.ViewColumn.One,
            preserveFocus: false,
          });
        } catch (error) {
          vscode.window.showErrorMessage(
            l10n.t("Could not open file: {0}", String(error)),
          );
        }
      } else {
        vscode.window.showWarningMessage(
          l10n.t("Wikilink target not found: {0}", message.page),
        );
      }
      return;
    }

    try {
      const document = await vscode.workspace.openTextDocument(uriToOpen);
      const editor = await vscode.window.showTextDocument(document, {
        viewColumn: vscode.ViewColumn.One,
        preserveFocus: false,
      });

      if (
        typeof message.line === "number" &&
        Number.isInteger(message.line) &&
        message.line >= 0
      ) {
        const range = new vscode.Range(message.line, 0, message.line, 0);
        editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
        editor.selection = new vscode.Selection(range.start, range.start);
      }
    } catch (error) {
      if (message.side === "original") {
        vscode.window.showWarningMessage(
          l10n.t(
            "Could not open the original version. Opening the current file instead.",
          ),
        );

        try {
          const fallbackDocument = await vscode.workspace.openTextDocument(
            currentState.fallbackSourceUri,
          );
          const editor = await vscode.window.showTextDocument(fallbackDocument, {
            viewColumn: vscode.ViewColumn.One,
          });

          if (
            typeof message.line === "number" &&
            Number.isInteger(message.line) &&
            message.line >= 0
          ) {
            const range = new vscode.Range(message.line, 0, message.line, 0);
            editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
            editor.selection = new vscode.Selection(range.start, range.start);
          }
        } catch (fallbackError) {
          vscode.window.showErrorMessage(
            l10n.t("Could not open file: {0}", String(fallbackError)),
          );
        }
      } else {
        vscode.window.showErrorMessage(
          l10n.t("Could not open file: {0}", String(error)),
        );
      }
    }
  });
}

/**
 * Opens the modified file as a text editor in the group beside the rendered
 * diff, with the cursor on the double-clicked block's line. It uses the default
 * text editor even where `workbench.editorAssociations` maps Markdown to a
 * custom editor (e.g. the Markdown preview), so text-editor features such as
 * comment threads stay available while the rendered diff remains open.
 *
 * @param uri - The modified file to open.
 * @param line - Zero-based line to reveal; ignored unless a non-negative integer.
 */
async function openModifiedBeside(uri: vscode.Uri, line: unknown) {
  const options: vscode.TextDocumentShowOptions = {
    viewColumn: vscode.ViewColumn.Beside,
    preview: false,
  };
  if (typeof line === "number" && Number.isInteger(line) && line >= 0) {
    const position = new vscode.Position(line, 0);
    options.selection = new vscode.Range(position, position);
  }
  try {
    await vscode.commands.executeCommand(
      "vscode.openWith",
      uri,
      "default",
      options,
    );
    const editor = vscode.window.activeTextEditor;
    if (editor && options.selection) {
      editor.revealRange(
        options.selection,
        vscode.TextEditorRevealType.InCenter,
      );
    }
  } catch (error) {
    vscode.window.showErrorMessage(
      l10n.t("Could not open file: {0}", String(error)),
    );
  }
}

async function bindDiffPanel(
  panel: vscode.WebviewPanel,
  context: vscode.ExtensionContext,
  resolveState: ResolveDiffPanelState,
) {
  attachPanelTracking(panel);

  const diffProvider = new MarkdownDiffProvider();
  const debounceDelay = 300;
  let timeout: NodeJS.Timeout | undefined;
  let currentState: DiffPanelState | undefined;
  let repositorySubscription: vscode.Disposable | undefined;
  let currentRepository: GitRepository | undefined;
  let fileWatcherDisposables: vscode.Disposable[] = [];
  let watchedFileKey = "";
  let isDisposed = false;
  let isUpdating = false;
  let queuedTrigger: DiffPanelUpdateTrigger | undefined;
  let lastContentKey: string | undefined;

  const disposeFileWatchers = () => {
    for (const d of fileWatcherDisposables) {
      d.dispose();
    }
    fileWatcherDisposables = [];
    watchedFileKey = "";
  };

  const syncFileWatchers = (watchUris: readonly vscode.Uri[]) => {
    const fileUris = watchUris.filter(
      (uri) => uri.scheme === "file" || uri.scheme === "vscode-remote",
    );
    const nextKey = fileUris
      .map((uri) => uri.toString())
      .sort()
      .join("\0");
    if (nextKey === watchedFileKey) {
      return;
    }
    disposeFileWatchers();
    watchedFileKey = nextKey;

    for (const uri of fileUris) {
      const dirUri =
        uri.scheme === "file"
          ? vscode.Uri.file(path.dirname(uri.fsPath))
          : vscode.Uri.joinPath(uri, "..");
      const fileName =
        uri.scheme === "file"
          ? path.basename(uri.fsPath)
          : path.posix.basename(uri.path);
      const pattern = new vscode.RelativePattern(dirUri, fileName);
      const watcher = vscode.workspace.createFileSystemWatcher(pattern);
      const onDiskChange = () => scheduleUpdate("document");
      fileWatcherDisposables.push(
        watcher,
        watcher.onDidChange(onDiskChange),
        watcher.onDidCreate(onDiskChange),
        watcher.onDidDelete(onDiskChange),
      );
    }
  };

  const scheduleUpdate = (trigger: DiffPanelUpdateTrigger) => {
    if (isDisposed) {
      return;
    }
    if (timeout) {
      clearTimeout(timeout);
    }

    timeout = setTimeout(
      () => {
        timeout = undefined;
        void update(trigger);
      },
      trigger === "initial" ? 0 : debounceDelay,
    );
  };

  const queueUpdate = (trigger: DiffPanelUpdateTrigger) => {
    if (!queuedTrigger) {
      queuedTrigger = trigger;
      return;
    }

    if (trigger === "document" || queuedTrigger === "initial") {
      queuedTrigger = trigger;
      return;
    }

    if (trigger === "repository" && queuedTrigger !== "document") {
      queuedTrigger = trigger;
    }
  };


  const update = async (trigger: DiffPanelUpdateTrigger) => {
    if (isDisposed) {
      return;
    }

    if (isUpdating) {
      queueUpdate(trigger);
      return;
    }

    isUpdating = true;
    try {
      const nextState = await resolveState({
        refreshComparisonStatus: trigger !== "repository",
        trigger,
      });

      if (isDisposed) {
        return;
      }

      currentState = nextState;
      const extraRoots = getParentDirectoryUris([
        nextState.originalImageBaseUri,
        nextState.modifiedImageBaseUri,
        nextState.fallbackSourceUri,
        nextState.originalUri,
        nextState.modifiedUri,
      ]);
      panelResourceRoots.set(panel, extraRoots);
      panel.webview.options = getDiffPanelOptions(context, extraRoots);
      syncFileWatchers(nextState.watchUris);

      if (currentRepository !== nextState.repository) {
        repositorySubscription?.dispose();
        currentRepository = nextState.repository;
        repositorySubscription = nextState.repository?.state.onDidChange(() => {
          scheduleUpdate("repository");
        });
      }

      lastContentKey = await renderDiffPanel(
        panel,
        context,
        diffProvider,
        nextState,
        lastContentKey,
      );

      if (isDisposed) {
        return;
      }
    } catch (error) {
      if (!isDisposed) {
        panel.webview.html = `<h1>${escapeHtml(l10n.t("Error reading file: {0}", String(error)))}</h1>`;
      }
    } finally {
      isUpdating = false;

      if (queuedTrigger) {
        const nextTrigger = queuedTrigger;
        queuedTrigger = undefined;
        if (!isDisposed) {
          scheduleUpdate(nextTrigger);
        }
      }
    }
  };

  const configSubscription = vscode.workspace.onDidChangeConfiguration((e) => {
    if (affectsDiffConfiguration(e)) {
      lastContentKey = undefined; // Force re-render
      scheduleUpdate("document");
    }
  });

  const documentSubscription = vscode.workspace.onDidChangeTextDocument((e) => {
    if (!currentState) {
      return;
    }

    const watchedUris = currentState.watchUris.filter((uri) =>
      isEditableQuickEditUri(uri),
    );
    if (
      watchedUris.some((uri) => uri.toString() === e.document.uri.toString())
    ) {
      scheduleUpdate("document");
    }
  });

  const messageDisposable = attachDiffWebviewMessageHandler(
    panel,
    () => currentState,
  );

  panel.onDidDispose(() => {
    isDisposed = true;
    messageDisposable.dispose();
    documentSubscription.dispose();
    configSubscription.dispose();
    repositorySubscription?.dispose();
    disposeFileWatchers();
    if (timeout) {
      clearTimeout(timeout);
    }
  });

  await update("initial");
}

async function createAndBindDiffPanel(
  title: string,
  context: vscode.ExtensionContext,
  resolveState: ResolveDiffPanelState,
) {
  const panel = vscode.window.createWebviewPanel(
    "markdownDiff",
    title,
    vscode.ViewColumn.Active,
    getDiffPanelOptions(context),
  );

  context.subscriptions.push(panel);
  panel.onDidDispose(() => {
    const idx = context.subscriptions.indexOf(panel);
    if (idx > -1) {
      context.subscriptions.splice(idx, 1);
    }
  });

  await bindDiffPanel(panel, context, resolveState);
  return panel;
}

/**
 * Activates the extension.
 * Sets up commands, custom editors, and context keys.
 *
 * @param context - The extension context provided by VS Code.
 */
export function activate(context: vscode.ExtensionContext) {
  l10n.config({
    uri: getL10nBundleUri(context).toString(),
  });

  // Initialize Context Key
  vscode.commands.executeCommand(
    "setContext",
    "rich-markdown-diff.hasSelectedForCompare",
    false,
  );
  vscode.commands.executeCommand(
    "setContext",
    "rich-markdown-diff.canShowRenderedDiff",
    false,
  );

  context.subscriptions.push(
    ConflictEditorProvider.register(context),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      void updateRenderedDiffContext(editor);
    }),
    vscode.window.onDidChangeVisibleTextEditors(() => {
      void updateRenderedDiffContext();
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      const activeEditor = vscode.window.activeTextEditor;
      if (
        activeEditor?.document.uri.toString() === event.document.uri.toString()
      ) {
        // Once a dirty Markdown editor has already enabled canShowRenderedDiff,
        // subsequent keystrokes cannot disable it until save/revert.
        if (
          event.contentChanges.length > 0 &&
          event.document.isDirty &&
          lastCanShowRenderedDiff === true &&
          isMarkdownDocument(event.document)
        ) {
          return;
        }
        void updateRenderedDiffContext(activeEditor);
      }
    }),
    new vscode.Disposable(() => {
      activeEditorRepositorySubscription?.dispose();
      activeEditorRepositorySubscription = undefined;
      activeEditorRepository = undefined;
    }),
  );
  void updateRenderedDiffContext();
  vscode.commands.executeCommand(
    "setContext",
    "rich-markdown-diff.isDiffActive",
    false,
  );

  // Recommend Markdown Link Assistant extension once
  const recommendKey = "rich-markdown-diff.recommendLinkAssistant";
  const assistantId = "phine-apps.markdown-link-assistant";

  if (
    !vscode.extensions.getExtension(assistantId) &&
    !context.globalState.get(recommendKey)
  ) {
    if (recommendLinkAssistantTimeout) {
      clearTimeout(recommendLinkAssistantTimeout);
    }
    recommendLinkAssistantTimeout = setTimeout(() => {
      recommendLinkAssistantTimeout = undefined;
      vscode.window
        .showInformationMessage(
          l10n.t(
            "Enjoying Rich Markdown Diff? Try 'Markdown Link Assistant' to manage your links effortlessly.",
          ),
          l10n.t("Show Details"),
          l10n.t("Later"),
        )
        .then((selection) => {
          if (selection === l10n.t("Show Details")) {
            vscode.commands.executeCommand("extension.open", assistantId).then(
              undefined,
              () => {
                void vscode.env.openExternal(
                  vscode.Uri.parse(
                    `https://marketplace.visualstudio.com/items?itemName=${assistantId}`,
                  ),
                );
              },
            );
          }
          if (selection !== undefined) {
            void context.globalState.update(recommendKey, true);
          }
        });
    }, 5000);
  }

  // Register Commands

  // Register Navigation Commands
  context.subscriptions.push(
    vscode.commands.registerCommand("rich-markdown-diff.nextChange", () => {
      activePanel?.webview.postMessage({ command: "nextChange" });
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("rich-markdown-diff.prevChange", () => {
      activePanel?.webview.postMessage({ command: "prevChange" });
    }),
    vscode.commands.registerCommand(
      "rich-markdown-diff.getTestStatus",
      (key: string) => {
        if (key === "webviewReady") {
          return isWebviewReadyForTesting;
        }
        return false;
      },
    ),
    vscode.commands.registerCommand("rich-markdown-diff.exportHtml", async () => {
      const targetPanel = activePanel;
      if (!targetPanel) {
        vscode.window.showWarningMessage(
          l10n.t("No active diff panel found to export."),
        );
        return;
      }

      const initialHtml = targetPanel.webview.html;
      let isTargetDisposed = false;
      const disposeSubscription = targetPanel.onDidDispose(() => {
        isTargetDisposed = true;
      });

      let cleanTitle = targetPanel.title
        .replace(/[\/\\:\*\?"<>\|]/g, "_")
        .trim();
      cleanTitle = cleanTitle.replace(/\.[a-zA-Z0-9]+$/i, "");
      if (!cleanTitle.endsWith("-diff.html")) {
        cleanTitle += "-diff.html";
      }

      const defaultUri = vscode.workspace.workspaceFolders?.[0]
        ? vscode.Uri.joinPath(
            vscode.workspace.workspaceFolders[0].uri,
            cleanTitle,
          )
        : undefined;

      try {
        const saveUri = await vscode.window.showSaveDialog({
          defaultUri,
          filters: {
            "HTML Files": ["html"],
          },
          saveLabel: l10n.t("Export HTML"),
        });

        if (!saveUri) {
          return;
        }

        const rawHtml = isTargetDisposed ? initialHtml : targetPanel.webview.html;
        const allowedRoots = [
          vscode.Uri.joinPath(context.extensionUri, "media").fsPath,
          vscode.Uri.joinPath(context.extensionUri, "data").fsPath,
          ...(vscode.workspace.workspaceFolders?.map((folder) => folder.uri.fsPath) ?? []),
          ...(panelResourceRoots.get(targetPanel)?.map((uri) => uri.fsPath) ?? []),
        ];
        const htmlContent = await prepareExportHtml(rawHtml, {
          allowedRoots,
          readFile: async (fsPath: string) => {
            return await vscode.workspace.fs.readFile(vscode.Uri.file(fsPath));
          },
        });

        await vscode.workspace.fs.writeFile(
          saveUri,
          Buffer.from(htmlContent, "utf8"),
        );

        const openOption = l10n.t("Open File");
        const selected = await vscode.window.showInformationMessage(
          l10n.t("Exported Markdown diff to {0}", path.basename(saveUri.fsPath)),
          openOption,
        );

        if (selected === openOption) {
          await vscode.env.openExternal(saveUri);
        }
      } catch (error) {
        vscode.window.showErrorMessage(
          l10n.t("Failed to export HTML: {0}", String(error)),
        );
      } finally {
        disposeSubscription.dispose();
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(
      "rich-markdown-diff.toggleInlineView",
      () => {
        if (activePanel) {
          activePanel.webview.postMessage({ command: "toggleInline" });
        } else {
          vscode.window.showWarningMessage(
            l10n.t("No active diff panel found."),
          );
        }
      },
    ),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(
      "rich-markdown-diff.toggleFoldUnchanged",
      () => {
        activePanel?.webview.postMessage({ command: "toggleFold" });
      },
    ),
  );

  const disposableDiff = vscode.commands.registerCommand(
    "rich-markdown-diff.diffClipboard",
    async (uri?: vscode.Uri) => {
      const document = await resolveMarkdownDocument(uri);

      if (!document) {
        vscode.window.showErrorMessage(
          l10n.t(
            "Could not determine the active Markdown file. Please open or focus a Markdown file.",
          ),
        );
        return;
      }

      if (document.languageId !== "markdown") {
        vscode.window.showErrorMessage(
          l10n.t(
            "Compare with Clipboard is only available for Markdown files.",
          ),
        );
        return;
      }

      let docText = document.getText();
      const editor = vscode.window.activeTextEditor;
      const hasSelection = !!(
        editor &&
        editor.document === document &&
        !editor.selection.isEmpty
      );
      const selectionLineOffset = hasSelection
        ? editor.selection.start.line
        : 0;
      if (hasSelection) {
        docText = document.getText(editor.selection);
      }
      const clipboardText = await vscode.env.clipboard.readText();

      const diffProvider = new MarkdownDiffProvider();
      await diffProvider.waitForReady();

      const clipboardResourceRoots = getParentDirectoryUris([document.uri]);
      const panel = vscode.window.createWebviewPanel(
        "markdownDiff",
        "Markdown Diff",
        vscode.ViewColumn.Active,
        getDiffPanelOptions(context, clipboardResourceRoots),
      );
      panelResourceRoots.set(panel, clipboardResourceRoots);

      let isDisposed = false;
      let refreshTimeout: NodeJS.Timeout | undefined;
      const panelDisposables: {
        message?: vscode.Disposable;
        changeDoc?: vscode.Disposable;
        config?: vscode.Disposable;
      } = {};
      attachPanelTracking(panel);
      context.subscriptions.push(panel);
      const disposeSubscription = panel.onDidDispose(() => {
        isDisposed = true;
        if (refreshTimeout) {
          clearTimeout(refreshTimeout);
          refreshTimeout = undefined;
        }
        panelDisposables.message?.dispose();
        panelDisposables.changeDoc?.dispose();
        panelDisposables.config?.dispose();
        disposeSubscription.dispose();
        const idx = context.subscriptions.indexOf(panel);
        if (idx > -1) {
          context.subscriptions.splice(idx, 1);
        }
      });

      const resolver = createImageResolver(document.uri, panel.webview);
      const katexFontBaseUri = panel.webview.asWebviewUri(
        vscode.Uri.joinPath(context.extensionUri, "media", "katex", "fonts"),
      );
      const katexCssInline = await buildKatexCssInline(
        context.extensionUri,
        katexFontBaseUri,
      );
      if (isDisposed) {
        return;
      }
      const mermaidJsUri = panel.webview.asWebviewUri(
        vscode.Uri.joinPath(
          context.extensionUri,
          "media",
          "mermaid",
          "mermaid.min.js",
        ),
      );
      const hljsLightCssUri = panel.webview.asWebviewUri(
        vscode.Uri.joinPath(
          context.extensionUri,
          "media",
          "highlight",
          "github.min.css",
        ),
      );
      const hljsDarkCssUri = panel.webview.asWebviewUri(
        vscode.Uri.joinPath(
          context.extensionUri,
          "media",
          "highlight",
          "github-dark.min.css",
        ),
      );

      let latestDocText = docText;
      const renderClipboardDiff = (currentDocText: string) => {
        if (isDisposed) {
          return;
        }
        latestDocText = currentDocText;
        const { html: diffHtml, marpCss, marpJs } = diffProvider.computeDiff(
          clipboardText,
          currentDocText,
          resolver,
          undefined,
          { newLineOffset: selectionLineOffset },
        );
        const {
          showGutterMarkers,
          showGitBlame,
          lineHoverDelay,
          insertedColor,
          deletedColor,
          defaultViewMode,
          defaultFoldUnchanged,
        } = getDiffConfiguration();

        panel.webview.html = diffProvider.getWebviewContent(
          diffHtml,
          katexCssInline,
          mermaidJsUri.toString(),
          hljsLightCssUri.toString(),
          hljsDarkCssUri.toString(),
          "Clipboard",
          path.basename(document.fileName),
          panel.webview.cspSource,
          getWebviewTranslations(),
          marpCss,
          marpJs,
          undefined,
          showGutterMarkers,
          showGitBlame,
          lineHoverDelay,
          insertedColor,
          deletedColor,
          defaultViewMode,
          defaultFoldUnchanged,
        );
      };

      renderClipboardDiff(docText);

      const clipboardPanelState: DiffPanelState = {
        modifiedUri: document.uri,
        leftLabel: "Clipboard",
        rightLabel: path.basename(document.fileName),
        watchUris: hasSelection ? [] : [document.uri],
        modifiedImageBaseUri: document.uri,
        fallbackSourceUri: document.uri,
        disableQuickEdit: hasSelection,
      };

      if (!hasSelection) {
        const targetUriString = document.uri.toString();
        const changeDocDisposable = vscode.workspace.onDidChangeTextDocument(
          (event) => {
            if (isDisposed || event.document.uri.toString() !== targetUriString) {
              return;
            }
            if (refreshTimeout) {
              clearTimeout(refreshTimeout);
            }
            refreshTimeout = setTimeout(() => {
              refreshTimeout = undefined;
              renderClipboardDiff(event.document.getText());
            }, 300);
          },
        );
        panelDisposables.changeDoc = changeDocDisposable;
        if (isDisposed) {
          changeDocDisposable.dispose();
        }
      }

      const configDisposable = vscode.workspace.onDidChangeConfiguration((e) => {
        if (isDisposed || !affectsDiffConfiguration(e)) {
          return;
        }
        renderClipboardDiff(latestDocText);
      });
      panelDisposables.config = configDisposable;
      if (isDisposed) {
        configDisposable.dispose();
      }

      const messageDisposable = attachDiffWebviewMessageHandler(
        panel,
        () => clipboardPanelState,
        {
          originalUnavailableMessage: l10n.t(
            "Original source is the clipboard content and cannot be opened as a file.",
          ),
        },
      );
      panelDisposables.message = messageDisposable;
      if (isDisposed) {
        messageDisposable.dispose();
      }
    },
  );

  context.subscriptions.push(disposableDiff);

  // Custom Editor Provider
  const provider = new DiffEditorProvider(context);
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(
      DiffEditorProvider.viewType,
      provider,
      {
        webviewOptions: {
          enableFindWidget: true,
        },
      },
    ),
  );

  const showDiff = async (...args: any[]) => {
    // 1. Check for 2-file selection from Explorer (Compare Selected)
    if (
      args &&
      args.length === 2 &&
      args[0] instanceof vscode.Uri &&
      Array.isArray(args[1]) &&
      args[1].length === 2 &&
      args[1].every((item): item is vscode.Uri => item instanceof vscode.Uri)
    ) {
      const selectedUris = args[1] as vscode.Uri[];
      const clickedUri = args[0] as vscode.Uri;
      const modifiedUri = clickedUri;
      const originalUri =
        selectedUris.find((u) => u.toString() !== clickedUri.toString()) ||
        selectedUris[0];

      if (originalUri && modifiedUri) {
        if (!ensureMarkdownUri(originalUri) || !ensureMarkdownUri(modifiedUri)) {
          return;
        }
        showTwoFilesDiff(originalUri, modifiedUri, context);
        return;
      }
    }

    // 2. Resolve single target URI
    const commandTarget =
      args && args.length > 0 ? getCommandTarget(args[0]) : undefined;
    let targetUri = commandTarget?.targetUri;
    const comparisonHint = commandTarget?.comparisonHint ?? "auto";

    if (!targetUri) {
      const targetDocument = await resolveMarkdownDocument();
      targetUri = targetDocument?.uri;
    }

    if (!targetUri) {
      vscode.window.showErrorMessage(
        l10n.t("No file selected for Markdown Diff."),
      );
      return;
    }

    // --- Graceful Validation ---
    if (!ensureMarkdownUri(targetUri)) {
      return;
    }
    // ---------------------------

    // A comparison between two revisions - the commit diff opened from the
    // Source Control Graph, for instance - carries its refs in the URIs. The
    // working tree and index modes below cannot express those, so render the
    // two revisions directly.
    const revisionComparison = resolveRevisionComparison(
      commandTarget,
      targetUri,
    );

    if (revisionComparison) {
      await showRevisionDiff(revisionComparison, context);
      return;
    }

    // A diff of two files on disk names no git ref, so git status would call
    // the modified file unchanged. Render the two files the focused diff tab
    // shows instead.
    const filePair = resolveFilePairComparison(targetUri);
    if (filePair) {
      await showTwoFilesDiff(filePair.originalUri, filePair.modifiedUri, context);
      return;
    }

    const initialComparison = await resolveSingleFileComparison(
      targetUri,
      comparisonHint,
    );
    if (
      !isActionableSingleFileComparison(
        initialComparison,
        isDocumentDirty(targetUri),
      )
    ) {
      vscode.window.showInformationMessage(
        l10n.t("No Markdown changes are available for this file."),
      );
      return;
    }

    let initialStateConsumed = false;
    await createAndBindDiffPanel(
      `${l10n.t("Markdown Diff")}: ${path.basename(targetUri.fsPath)}`,
      context,
      async (options) => {
        if (!initialStateConsumed) {
          initialStateConsumed = true;
          return toDiffPanelState(initialComparison);
        }

        const comparison = await resolveSingleFileComparison(
          targetUri,
          comparisonHint,
          undefined,
          { refreshStatus: options?.refreshComparisonStatus },
        );
        return toDiffPanelState(comparison);
      },
    );
  };

  const disposableGitDiff = vscode.commands.registerCommand(
    "rich-markdown-diff.showRenderedDiff",
    showDiff,
  );

  context.subscriptions.push(disposableGitDiff);

  // Select for Compare
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "rich-markdown-diff.selectForCompare",
      (uri: unknown) => {
        let targetUri = getFileUriFromCommandArg(uri);
        if (!targetUri && vscode.window.activeTextEditor) {
          targetUri = vscode.window.activeTextEditor.document.uri;
        }
        if (!targetUri) {
          vscode.window.showErrorMessage(
            l10n.t("No file selected for comparison."),
          );
          return;
        }
        selectedForCompareUri = targetUri;
        vscode.commands.executeCommand(
          "setContext",
          "rich-markdown-diff.hasSelectedForCompare",
          true,
        );

        vscode.window.setStatusBarMessage(
          l10n.t(
            "Selected '{0}' for Markdown diff.",
            path.basename(targetUri.fsPath),
          ),
          5000,
        );
      },
    ),
  );

  // Compare with Selected
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "rich-markdown-diff.compareWithSelected",
      (uri: unknown) => {
        let targetUri = getFileUriFromCommandArg(uri);
        if (!targetUri && vscode.window.activeTextEditor) {
          targetUri = vscode.window.activeTextEditor.document.uri;
        }
        if (!targetUri) {
          vscode.window.showErrorMessage(
            l10n.t("No file selected for comparison."),
          );
          return;
        }

        if (!selectedForCompareUri) {
          vscode.window.showErrorMessage(
            l10n.t(
              "Please first select a file using 'Select for Markdown Diff'.",
            ),
          );
          return;
        }

        if (selectedForCompareUri.toString() === targetUri.toString()) {
          vscode.window.showInformationMessage(
            l10n.t("You are comparing the same file."),
          );
          return;
        }

        if (
          !ensureMarkdownUri(selectedForCompareUri) ||
          !ensureMarkdownUri(targetUri)
        ) {
          return;
        }

        void showTwoFilesDiff(selectedForCompareUri, targetUri, context);

        // Reset state
        selectedForCompareUri = undefined;
        vscode.commands.executeCommand(
          "setContext",
          "rich-markdown-diff.hasSelectedForCompare",
          false,
        );
      },
    ),
  );
}

/**
 * Finds a comparison that names a specific git revision for this invocation.
 *
 * The SCM views pass both sides as command arguments. The editor title bar
 * passes only the active resource, so a diff opened from a commit is recovered
 * from the focused tab instead - but only when that tab really shows the file
 * the command is acting on.
 *
 * @param commandTarget - The resolved command argument, if there was one.
 * @param targetUri - The file the command is acting on.
 * @returns The revision comparison to render, or undefined when the existing
 *   working tree and index modes should handle the invocation.
 */
function resolveRevisionComparison(
  commandTarget: CommandTarget | undefined,
  targetUri: vscode.Uri,
): ComparisonUriPair | undefined {
  const fromArgument = getRevisionComparison(
    commandTarget?.originalUri,
    commandTarget?.modifiedUri,
  );

  if (fromArgument) {
    return fromArgument;
  }

  const activePair = getActiveDiffTabUriPair();

  if (
    !activePair ||
    !(
      refersToSameFile(activePair.modifiedUri, targetUri) ||
      refersToSameFile(activePair.originalUri, targetUri)
    )
  ) {
    return undefined;
  }

  return getRevisionComparison(activePair.originalUri, activePair.modifiedUri);
}

/**
 * Finds a comparison of two Markdown files on disk for this invocation.
 *
 * Only the focused diff tab can supply it: the editor title bar passes the
 * command just the active resource. The tab must show the file the command is
 * acting on on either side, and both of its sides must be Markdown.
 *
 * @param targetUri - The file the command is acting on.
 * @returns The two files to render, or undefined when the working tree and
 *   index modes should handle the invocation.
 */
function resolveFilePairComparison(
  targetUri: vscode.Uri,
): ComparisonUriPair | undefined {
  const activePair = getActiveDiffTabUriPair();

  // Unlike a revision diff, neither side of a two-file diff is the primary
  // one, so the command may be invoked from the original or modified editor.
  if (
    !activePair ||
    !(
      refersToSameFile(activePair.modifiedUri, targetUri) ||
      refersToSameFile(activePair.originalUri, targetUri)
    )
  ) {
    return undefined;
  }

  const filePair = getFilePairComparison(
    activePair.originalUri,
    activePair.modifiedUri,
  );

  return filePair &&
    isMarkdownPath(filePair.originalUri.fsPath) &&
    isMarkdownPath(filePair.modifiedUri.fsPath)
    ? filePair
    : undefined;
}

/**
 * Shows the rendered diff between two git revisions of the same document.
 *
 * @param comparison - The two sides to render.
 * @param context - The extension context.
 */
async function showRevisionDiff(
  comparison: ComparisonUriPair,
  context: vscode.ExtensionContext,
) {
  const { originalUri, modifiedUri } = comparison;
  const leftLabel = describeComparisonSide(originalUri);
  const rightLabel = describeComparisonSide(modifiedUri);
  const fileUri = toFileBackedUri(modifiedUri);

  await createAndBindDiffPanel(
    `${l10n.t("Markdown Diff")}: ${path.basename(fileUri.fsPath)} (${leftLabel} ↔ ${rightLabel})`,
    context,
    async () => ({
      originalUri,
      modifiedUri,
      leftLabel,
      rightLabel,
      // Committed blobs never change, so only a working tree side is watched.
      watchUris: [originalUri, modifiedUri].filter(
        (uri) => uri.scheme === "file",
      ),
      originalImageBaseUri: originalUri,
      modifiedImageBaseUri: modifiedUri,
      fallbackSourceUri: fileUri,
    }),
  );
}

/**
 * Shows a diff between two specific Markdown files in a webview panel.
 *
 * @param originalUri - The URI of the original (left) file.
 * @param modifiedUri - The URI of the modified (right) file.
 * @param _context - The extension context.
 */
async function showTwoFilesDiff(
  originalUri: vscode.Uri | undefined,
  modifiedUri: vscode.Uri | undefined,
  _context: vscode.ExtensionContext,
) {
  const imageBaseUri = modifiedUri ?? originalUri;
  if (!imageBaseUri) {
    vscode.window.showErrorMessage(
      l10n.t("No file selected for Markdown Diff."),
    );
    return;
  }

  const minimalPaths =
    originalUri && modifiedUri
      ? getMinimalPathForDisplay(originalUri.fsPath, modifiedUri.fsPath)
      : {
        left: originalUri
          ? path.basename(originalUri.fsPath)
          : l10n.t("Empty"),
        right: modifiedUri
          ? path.basename(modifiedUri.fsPath)
          : l10n.t("Empty"),
      };

  await createAndBindDiffPanel(
    `Diff: ${minimalPaths.left} ↔ ${minimalPaths.right}`,
    _context,
    async () => ({
      originalUri,
      modifiedUri,
      leftLabel: minimalPaths.left,
      rightLabel: minimalPaths.right,
      watchUris: [originalUri, modifiedUri].filter(
        (uri): uri is vscode.Uri => !!uri && uri.scheme === "file",
      ),
      originalImageBaseUri: originalUri,
      modifiedImageBaseUri: modifiedUri,
      fallbackSourceUri: imageBaseUri,
    }),
  );
}

/**
 * Custom editor provider for Markdown Diff previews.
 * Handles opening and rendering differences for a given Markdown file compared to its base revision.
 */
class DiffEditorProvider implements vscode.CustomReadonlyEditorProvider {
  public static readonly viewType = "rich-markdown-diff.diffPreview";

  constructor(private readonly context: vscode.ExtensionContext) { }

  /**
   * Creates a custom document for the given URI.
   *
   * @param uri - The URI of the document to open.
   * @returns A custom document object.
   */
  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return { uri, dispose: () => { } };
  }

  /**
   * Resolves the custom editor by setting up the webview and its content.
   *
   * @param document - The custom document to resolve.
   * @param webviewPanel - The webview panel to render the editor in.
   * @param _token - A cancellation token.
   */
  async resolveCustomEditor(
    document: vscode.CustomDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken,
  ): Promise<void> {
    const customEditorRoots = getParentDirectoryUris([document.uri]);
    panelResourceRoots.set(webviewPanel, customEditorRoots);
    webviewPanel.webview.options = getDiffPanelOptions(
      this.context,
      customEditorRoots,
    );

    await bindDiffPanel(webviewPanel, this.context, async (options) => {
      const comparison = await resolveSingleFileComparison(
        document.uri,
        "auto",
        undefined,
        { refreshStatus: options?.refreshComparisonStatus },
      );
      return toDiffPanelState(comparison);
    });
  }
}

/**
 * Verifies that a target URI resolves to a filesystem path strictly within
 * the allowed workspace folders (or the base file directory if no workspace folder is open).
 * Prevents path traversal vulnerabilities (CWE-22) when navigating Wikilinks.
 */
export function isPathInsideRoot(targetUri: vscode.Uri, baseUri: vscode.Uri): boolean {
  try {
    const targetPath = path.resolve(targetUri.fsPath);
    if (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
      const roots = vscode.workspace.workspaceFolders.map((folder) =>
        path.resolve(folder.uri.fsPath),
      );
      return isPathWithinAllowedRoots(targetPath, roots);
    }

    const baseDir = path.dirname(path.resolve(baseUri.fsPath));
    return isPathWithinAllowedRoots(targetPath, [baseDir]);
  } catch {
    return false;
  }
}

export async function resolveWikilinkUri(
  page: string,
  baseUri: vscode.Uri,
): Promise<vscode.Uri | undefined> {
  if (!page || page.includes("\0")) {
    return undefined;
  }

  // Strip optional Obsidian heading / block anchor (e.g. [[Note#Section]] or ![[Note#^block]])
  const hashIndex = page.indexOf("#");
  const targetPage = (hashIndex >= 0 ? page.slice(0, hashIndex) : page).trim();
  const fragment = hashIndex >= 0 ? page.slice(hashIndex + 1).trim() : "";

  // Same-file Obsidian heading / block link (e.g. [[#Section]] or ![[#^block]])
  if (hashIndex >= 0 && !targetPage && fragment) {
    return toFileBackedUri(baseUri);
  }

  // Reject empty or absolute path strings to prevent path traversal
  if (
    !targetPage ||
    path.isAbsolute(targetPage) ||
    /^[a-zA-Z]:[\\/]/.test(targetPage)
  ) {
    return undefined;
  }

  const cleanBase = toFileBackedUri(baseUri);
  const ext = path.extname(targetPage).toLowerCase();
  // For notes containing dots (e.g. [[2026.12.12]], [[v1.2 Release]], [[Node.js]]),
  // try the exact target first and fall back to appending `.md`.
  const candidatePages = !ext
    ? [`${targetPage}.md`]
    : ext === ".md"
      ? [targetPage]
      : [targetPage, `${targetPage}.md`];

  // 1. Try relative to the base file directory
  for (const candidatePage of candidatePages) {
    const targetUri = vscode.Uri.joinPath(cleanBase, "..", candidatePage);
    if (isPathInsideRoot(targetUri, cleanBase)) {
      try {
        await vscode.workspace.fs.stat(targetUri);
        return targetUri;
      } catch {
        // Ignore error, file does not exist at relative path
      }
    }
  }

  // 2. Try relative to workspace folders
  if (vscode.workspace.workspaceFolders) {
    for (const folder of vscode.workspace.workspaceFolders) {
      for (const candidatePage of candidatePages) {
        const rootTargetUri = vscode.Uri.joinPath(folder.uri, candidatePage);
        if (isPathInsideRoot(rootTargetUri, cleanBase)) {
          try {
            await vscode.workspace.fs.stat(rootTargetUri);
            return rootTargetUri;
          } catch {
            // Ignore error, file does not exist at workspace root
          }
        }
      }
    }
  }

  // 3. Search globally in the workspace for shortest path matching
  // Only allow basename searching without path traversal segments
  const basename = path.basename(targetPage);
  if (
    basename &&
    !targetPage.includes("..") &&
    !targetPage.includes("/") &&
    !targetPage.includes("\\")
  ) {
    for (const candidatePage of candidatePages) {
      const expectedName = path.basename(candidatePage);
      const escapedBasename = expectedName.replace(/([*?[\]{}])/g, "[$1]");
      const globPattern = `**/${escapedBasename}`;
      try {
        const files = await vscode.workspace.findFiles(
          globPattern,
          "**/node_modules/**",
          5,
        );
        const matched = files.find((f) => {
          const candidateName = path.basename(f.fsPath);
          const matchesName =
            candidateName === expectedName ||
            (process.platform === "win32" &&
              candidateName.toLowerCase() === expectedName.toLowerCase());
          return matchesName && isPathInsideRoot(f, cleanBase);
        });
        if (matched) {
          return matched;
        }
      } catch (err) {
        console.error("findFiles failed:", err);
      }
    }
  }

  return undefined;
}

export function deactivate() {
  if (recommendLinkAssistantTimeout) {
    clearTimeout(recommendLinkAssistantTimeout);
    recommendLinkAssistantTimeout = undefined;
  }
  runtimeDiagnosticsChannel?.dispose();
  runtimeDiagnosticsChannel = undefined;
}
