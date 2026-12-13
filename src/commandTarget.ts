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
import {
  getComparisonHintFromUris,
  getGitUriRef,
  GitComparisonHint,
  isRevisionRef,
  normalizeFsPath,
} from "./gitDiffResolver";

export interface CommandResourceLike {
  resourceUri?: vscode.Uri;
  multiDiffEditorOriginalUri?: vscode.Uri;
  multiFileDiffEditorModifiedUri?: vscode.Uri;
  leftUri?: vscode.Uri;
  rightUri?: vscode.Uri;
  originalUri?: vscode.Uri;
  modifiedUri?: vscode.Uri;
  command?: vscode.Command;
  contextValue?: string;
  resourceGroupType?: string | number;
  resourceGroup?: {
    contextValue?: string;
    id?: string;
    label?: string;
  };
}

export interface CommandTarget {
  targetUri: vscode.Uri;
  comparisonHint: GitComparisonHint;
  originalUri?: vscode.Uri;
  modifiedUri?: vscode.Uri;
}

/**
 * A comparison between two concrete sides, at least one of which names a
 * specific git revision. Both sides are kept verbatim - including their refs -
 * because the revision is exactly what the working tree and index comparison
 * modes cannot represent.
 */
export interface ComparisonUriPair {
  readonly originalUri: vscode.Uri;
  readonly modifiedUri: vscode.Uri;
}

const gitRefPathPattern = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const indexMarkers = ["index", "staged"];
const workingTreeMarkers = [
  "working",
  "modified",
  "unstaged",
  "changes",
  "untracked",
];

export function toFileBackedUri(uri: vscode.Uri): vscode.Uri {
  if (uri.scheme !== "git") {
    return uri;
  }

  try {
    const parsed = JSON.parse(uri.query) as { path?: string };
    if (typeof parsed.path === "string" && parsed.path.length > 0) {
      return vscode.Uri.file(parsed.path);
    }
  } catch {
    // Fall through and return the original URI.
  }

  return uri;
}

function appendUriIfPresent(value: unknown, uris: vscode.Uri[]) {
  if (value instanceof vscode.Uri) {
    uris.push(value);
  }
}

function collectUris(value: unknown, uris: vscode.Uri[], depth = 0) {
  if (depth > 3 || value === undefined || value === null) {
    return;
  }

  if (value instanceof vscode.Uri) {
    uris.push(value);
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item) => collectUris(item, uris, depth + 1));
    return;
  }

  if (typeof value !== "object") {
    return;
  }

  const candidate = value as CommandResourceLike;
  appendUriIfPresent(candidate.multiDiffEditorOriginalUri, uris);
  appendUriIfPresent(candidate.leftUri, uris);
  appendUriIfPresent(candidate.originalUri, uris);
  appendUriIfPresent(candidate.multiFileDiffEditorModifiedUri, uris);
  appendUriIfPresent(candidate.rightUri, uris);
  appendUriIfPresent(candidate.modifiedUri, uris);

  if (candidate.command?.arguments) {
    collectUris(candidate.command.arguments, uris, depth + 1);
  }
}

function dedupeUris(uris: readonly vscode.Uri[]): vscode.Uri[] {
  const seen = new Set<string>();
  return uris.filter((uri) => {
    const key = uri.toString();
    if (seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}

function extractComparisonUris(resource: CommandResourceLike): {
  originalUri?: vscode.Uri;
  modifiedUri?: vscode.Uri;
} {
  const directOriginal =
    resource.multiDiffEditorOriginalUri ??
    resource.leftUri ??
    resource.originalUri;
  const directModified =
    resource.multiFileDiffEditorModifiedUri ??
    resource.rightUri ??
    resource.modifiedUri;

  if (directOriginal || directModified) {
    return {
      originalUri: directOriginal,
      modifiedUri: directModified,
    };
  }

  const uris: vscode.Uri[] = [];
  collectUris(resource.command?.arguments, uris);
  const uniqueUris = dedupeUris(uris);

  return {
    originalUri: uniqueUris[0],
    modifiedUri: uniqueUris[1],
  };
}

function includesAnyMarker(
  value: unknown,
  markers: readonly string[],
) {
  if (typeof value !== "string" || value.length === 0) {
    return false;
  }

  const normalized = value.toLowerCase();
  return markers.some((marker) => normalized.includes(marker));
}

function inferComparisonHint(
  resource: CommandResourceLike,
  originalUri?: vscode.Uri,
  modifiedUri?: vscode.Uri,
): GitComparisonHint {
  const fromUris = getComparisonHintFromUris(originalUri, modifiedUri);
  if (fromUris !== "auto") {
    return fromUris;
  }

  // VS Code's built-in Git extension sets numeric ResourceGroupType values:
  // 0 = Merge, 1 = Index, 2 = WorkingTree, 3 = Untracked.
  if (resource.resourceGroupType === 1) {
    return "index";
  }
  if (resource.resourceGroupType === 2 || resource.resourceGroupType === 3) {
    return "workingTree";
  }

  const contextCandidates = [
    resource.contextValue,
    resource.resourceGroupType,
    resource.resourceGroup?.contextValue,
    resource.resourceGroup?.id,
    resource.resourceGroup?.label,
    resource.command?.title,
  ];

  if (
    contextCandidates.some((value) => includesAnyMarker(value, indexMarkers))
  ) {
    return "index";
  }

  if (
    contextCandidates.some((value) =>
      includesAnyMarker(value, workingTreeMarkers),
    )
  ) {
    return "workingTree";
  }

  return "auto";
}

function isExactSameUri(a: vscode.Uri, b: vscode.Uri): boolean {
  return (
    a.scheme === b.scheme &&
    a.query === b.query &&
    normalizeFsPath(a.fsPath) === normalizeFsPath(b.fsPath)
  );
}

export function getCommandTarget(arg: unknown): CommandTarget | undefined {
  if (arg instanceof vscode.Uri) {
    const activePair = getActiveDiffTabUriPair();
    if (
      activePair &&
      (isExactSameUri(activePair.originalUri, arg) ||
        isExactSameUri(activePair.modifiedUri, arg))
    ) {
      return {
        targetUri: toFileBackedUri(arg),
        comparisonHint: getComparisonHintFromUris(
          activePair.originalUri,
          activePair.modifiedUri,
        ),
        originalUri: activePair.originalUri,
        modifiedUri: activePair.modifiedUri,
      };
    }

    const ref = getGitUriRef(arg);
    const comparisonHint: GitComparisonHint =
      ref === "" ? "index" : ref === "~" ? "workingTree" : "auto";

    return {
      targetUri: toFileBackedUri(arg),
      comparisonHint,
    };
  }

  if (Array.isArray(arg)) {
    for (const item of arg) {
      const commandTarget = getCommandTarget(item);
      if (commandTarget) {
        return commandTarget;
      }
    }

    return undefined;
  }

  if (!arg || typeof arg !== "object") {
    return undefined;
  }

  const resource = arg as CommandResourceLike;
  const { originalUri, modifiedUri } = extractComparisonUris(resource);
  const targetUri = resource.resourceUri ?? modifiedUri ?? originalUri;

  if (!targetUri) {
    return undefined;
  }

  return {
    targetUri: toFileBackedUri(targetUri),
    comparisonHint: inferComparisonHint(resource, originalUri, modifiedUri),
    originalUri,
    modifiedUri,
  };
}

export function getFileUriFromCommandArg(arg: unknown): vscode.Uri | undefined {
  return getCommandTarget(arg)?.targetUri;
}

/**
 * Detects a comparison that names a specific git revision on at least one side,
 * such as the commit-to-commit diff opened from the Source Control Graph.
 *
 * Comparisons that only involve HEAD, the index, or the working tree are left
 * alone so that {@link getCommandTarget}'s existing hints keep handling them.
 *
 * @param originalUri - The left side of the comparison, if known.
 * @param modifiedUri - The right side of the comparison, if known.
 * @returns Both sides when a revision is involved, otherwise undefined.
 */
export function getRevisionComparison(
  originalUri: vscode.Uri | undefined,
  modifiedUri: vscode.Uri | undefined,
): ComparisonUriPair | undefined {
  if (!originalUri || !modifiedUri) {
    return undefined;
  }

  const namesRevision =
    isRevisionRef(getGitUriRef(originalUri)) ||
    isRevisionRef(getGitUriRef(modifiedUri));

  return namesRevision ? { originalUri, modifiedUri } : undefined;
}

/**
 * Reports whether two URIs refer to the same underlying file, ignoring whether
 * each one addresses the working tree copy or a git revision of it.
 *
 * @param candidate - The URI to test.
 * @param targetUri - The file the command is acting on.
 * @returns True when both address the same path.
 */
export function refersToSameFile(
  candidate: vscode.Uri,
  targetUri: vscode.Uri,
): boolean {
  return (
    normalizeFsPath(toFileBackedUri(candidate).fsPath) ===
    normalizeFsPath(toFileBackedUri(targetUri).fsPath)
  );
}

/**
 * Reads both sides of the diff editor that currently has focus.
 *
 * The editor title bar passes the command only the active resource, so when the
 * diff was opened from a commit the counterpart revision has to come from the
 * tab itself.
 *
 * @returns Both sides of the active diff tab, or undefined when the active tab
 *   is not a text diff editor.
 */
export function getActiveDiffTabUriPair(): ComparisonUriPair | undefined {
  const input = vscode.window.tabGroups.activeTabGroup?.activeTab?.input;

  if (input instanceof vscode.TabInputTextDiff) {
    return { originalUri: input.original, modifiedUri: input.modified };
  }

  return undefined;
}

/**
 * Reports the revision comparison shown by the diff editor that currently has
 * focus, if it is one.
 *
 * This is what lets the editor context menu offer the rendered diff while a
 * committed revision diff is open: unlike the working tree and index, a commit
 * cannot be recovered from the file on disk, so it has to be read from the tab.
 *
 * @returns The two sides when the active tab is a revision diff, otherwise
 *   undefined.
 */
export function getActiveRevisionComparison(): ComparisonUriPair | undefined {
  const pair = getActiveDiffTabUriPair();

  if (!pair) {
    return undefined;
  }

  return getRevisionComparison(pair.originalUri, pair.modifiedUri);
}

/**
 * Detects a comparison between two different files on disk, such as the diff
 * `code --diff a.md b.md` opens. Neither side names a git revision, so the
 * working tree and index modes cannot represent it; the two files are
 * rendered as they are.
 *
 * @param originalUri - The left side of the comparison, if known.
 * @param modifiedUri - The right side of the comparison, if known.
 * @returns Both sides when they are two distinct `file:` URIs, otherwise
 *   undefined.
 */
export function getFilePairComparison(
  originalUri: vscode.Uri | undefined,
  modifiedUri: vscode.Uri | undefined,
): ComparisonUriPair | undefined {
  if (
    !originalUri ||
    !modifiedUri ||
    originalUri.scheme !== "file" ||
    modifiedUri.scheme !== "file" ||
    refersToSameFile(originalUri, modifiedUri)
  ) {
    return undefined;
  }

  return { originalUri, modifiedUri };
}

/**
 * Reports the two-file comparison shown by the diff editor that currently has
 * focus, if it is one.
 *
 * @returns The two files when the active tab diffs two distinct files on
 *   disk, otherwise undefined.
 */
export function getActiveFilePairComparison(): ComparisonUriPair | undefined {
  const pair = getActiveDiffTabUriPair();

  if (!pair) {
    return undefined;
  }

  return getFilePairComparison(pair.originalUri, pair.modifiedUri);
}

export const __test__ = {
  extractComparisonUris,
  inferComparisonHint,
  toFileBackedUri,
  gitRefPathPattern,
};
