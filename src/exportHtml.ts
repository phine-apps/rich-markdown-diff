import * as fs from "fs";
import * as path from "path";
import { findClosing } from "./markdown/domUtils";

/**
 * Maps common file extensions to their corresponding MIME types.
 */
const MIME_TYPES: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject",
};

function safeDecodeUriComponent(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

/**
 * Extracts a local filesystem path from a VS Code Webview URI or file URI string.
 *
 * Supported formats:
 * - https://file%2B.vscode-resource.vscode-cdn.net/...
 * - https://file+.vscode-resource.vscode-cdn.net/...
 * - vscode-resource://...
 * - vscode-file://vscode-app/...
 * - file://...
 */
export function extractLocalFsPath(uriStr: string): string | undefined {
  if (!uriStr || uriStr.includes("\0")) {
    return undefined;
  }

  let decoded = uriStr.trim();

  // Strip query and hash if present
  const queryIndex = decoded.search(/[?#]/);
  if (queryIndex !== -1) {
    decoded = decoded.slice(0, queryIndex);
  }

  const vscodeResourceCdnMatch = decoded.match(/^https:\/\/(?:file%2B|file\+)\.vscode-resource\.vscode-cdn\.net\/(.*)$/i);
  if (vscodeResourceCdnMatch) {
    let rawPath = safeDecodeUriComponent(vscodeResourceCdnMatch[1]);
    if (rawPath === undefined) {
      return undefined;
    }
    // If Windows drive letter without leading slash: e.g. "c:/path/to" or "/c:/path/to"
    if (/^\/?[a-zA-Z]:[\\/]/.test(rawPath)) {
      rawPath = rawPath.replace(/^\//, "");
    } else if (!rawPath.startsWith("/")) {
      rawPath = "/" + rawPath;
    }
    return rawPath;
  }

  const vscodeFileMatch = decoded.match(/^vscode-file:\/\/vscode-app\/(.*)$/i);
  if (vscodeFileMatch) {
    let rawPath = safeDecodeUriComponent(vscodeFileMatch[1]);
    if (rawPath === undefined) {
      return undefined;
    }
    if (/^\/?[a-zA-Z]:[\\/]/.test(rawPath)) {
      rawPath = rawPath.replace(/^\//, "");
    } else if (!rawPath.startsWith("/")) {
      rawPath = "/" + rawPath;
    }
    return rawPath;
  }

  const vscodeResourceMatch = decoded.match(/^vscode-resource:(?:\/\/file)?\/(.*)$/i);
  if (vscodeResourceMatch) {
    let rawPath = safeDecodeUriComponent(vscodeResourceMatch[1]);
    if (rawPath === undefined) {
      return undefined;
    }
    if (/^\/?[a-zA-Z]:[\\/]/.test(rawPath)) {
      rawPath = rawPath.replace(/^\//, "");
    } else if (!rawPath.startsWith("/")) {
      rawPath = "/" + rawPath;
    }
    return rawPath;
  }

  const fileMatch = decoded.match(/^file:\/\/(.*)$/i);
  if (fileMatch) {
    let rawPath = safeDecodeUriComponent(fileMatch[1]);
    if (rawPath === undefined) {
      return undefined;
    }
    // file:///c:/... or file:///Users/...
    if (/^\/[a-zA-Z]:[\\/]/.test(rawPath)) {
      rawPath = rawPath.slice(1);
    }
    return rawPath;
  }

  // Already a local absolute path
  if (path.isAbsolute(decoded)) {
    return decoded;
  }

  return undefined;
}

/**
 * Checks if a file path has an allowed asset extension (image or font).
 */
export function isAllowedAsset(filePath: string): boolean {
  if (!filePath || filePath.includes("\0")) {
    return false;
  }
  const ext = path.extname(filePath).toLowerCase();
  return Object.prototype.hasOwnProperty.call(MIME_TYPES, ext);
}

/**
 * Returns MIME type based on file extension if allowed, or undefined.
 */
export function getMimeType(filePath: string): string | undefined {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext];
}

/**
 * Default file reader using node fs promises.
 */
async function defaultReadFile(fsPath: string): Promise<Uint8Array> {
  return await fs.promises.readFile(fsPath);
}

function resolveWithRealpathSync(targetPath: string): string | undefined {
  let current = path.resolve(targetPath);
  const trailingSegments: string[] = [];

  while (true) {
    try {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink()) {
        // Resolve symlink target; if dangling, reject to prevent symlink traversal
        try {
          const real = fs.realpathSync(current);
          return trailingSegments.length > 0
            ? path.join(real, ...trailingSegments.reverse())
            : real;
        } catch {
          return undefined;
        }
      }
      const real = fs.realpathSync(current);
      return trailingSegments.length > 0
        ? path.join(real, ...trailingSegments.reverse())
        : real;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") {
        const parent = path.dirname(current);
        if (parent === current) {
          return path.resolve(targetPath);
        }
        trailingSegments.push(path.basename(current));
        current = parent;
        continue;
      }
      return undefined;
    }
  }
}

/**
 * Checks whether `targetPath` lies within (or equals) `rootPath` without
 * rejecting legitimate filenames starting with `..` (e.g., `..notes.md`).
 */
export function isRelativeWithinRoot(
  rootPath: string,
  targetPath: string,
): boolean {
  const rel = path.relative(rootPath, targetPath);
  return (
    rel !== ".." &&
    !rel.startsWith(`..${path.sep}`) &&
    !rel.startsWith("../") &&
    !rel.startsWith("..\\") &&
    !path.isAbsolute(rel)
  );
}

/**
 * Verifies that a local filesystem path stays strictly within at least one
 * allowed root directory (prevents local file exfiltration via path traversal
 * or symbolic links).
 */
export function isPathWithinAllowedRoots(
  filePath: string,
  allowedRoots: readonly string[],
): boolean {
  if (!filePath || filePath.includes("\0") || allowedRoots.length === 0) {
    return false;
  }
  const resolvedTarget = resolveWithRealpathSync(filePath);
  if (!resolvedTarget) {
    return false;
  }
  return allowedRoots.some((root) => {
    const resolvedRoot = resolveWithRealpathSync(root);
    if (!resolvedRoot) {
      return false;
    }
    return isRelativeWithinRoot(resolvedRoot, resolvedTarget);
  });
}

export interface PrepareExportHtmlOptions {
  readFile?: (fsPath: string) => Promise<Uint8Array>;
  allowedRoots?: readonly string[];
  mermaidCdn?: string;
  hljsLightCdn?: string;
  hljsDarkCdn?: string;
  katexFontCdnBase?: string;
}

/**
 * Processes VS Code webview HTML to produce a self-contained, browser-compatible HTML document.
 * Inlines local images as Base64 Data URIs and replaces local scripts/styles with CDN equivalents.
 */
export async function prepareExportHtml(
  rawHtml: string,
  options: PrepareExportHtmlOptions = {},
): Promise<string> {
  const readFile = options.readFile || defaultReadFile;
  const mermaidCdn =
    options.mermaidCdn ||
    "https://cdn.jsdelivr.net/npm/mermaid@10/dist/mermaid.min.js";
  const hljsLightCdn =
    options.hljsLightCdn ||
    "https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.11.1/styles/github.min.css";
  const hljsDarkCdn =
    options.hljsDarkCdn ||
    "https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.11.1/styles/github-dark.min.css";
  const katexFontCdnBase =
    options.katexFontCdnBase ||
    "https://cdn.jsdelivr.net/npm/katex@0.10.2/dist/fonts";

  let html = rawHtml;

  // 1 & 2. Replace Highlight.js, Mermaid CDN scripts/styles, and CSP strictly within <head>
  // (or before <body> for fragments without <head>) so Markdown body links/code referencing
  // github.min.css or mermaid.min.js are never rewritten.
  const standaloneCsp = `<meta http-equiv="Content-Security-Policy" content="default-src 'self' 'unsafe-inline' https: data: blob:; img-src 'self' https: data: blob:; font-src 'self' https: data:; style-src 'self' 'unsafe-inline' https: data:; script-src 'self' 'unsafe-inline' https:;">`;

  const rewriteHeadSection = (segment: string): string =>
    segment
      .replace(
        /(<link\b[^>]*\bhref=")[^"]*github\.min\.css[^"]*(")/i,
        `$1${hljsLightCdn}$2`,
      )
      .replace(
        /(<link\b[^>]*\bhref=")[^"]*github-dark\.min\.css[^"]*(")/i,
        `$1${hljsDarkCdn}$2`,
      )
      .replace(
        /(<script\b[^>]*\bsrc=")[^"]*mermaid\.min\.js[^"]*(")/i,
        `$1${mermaidCdn}$2`,
      )
      .replace(
        /<meta\s+http-equiv="Content-Security-Policy"[^>]*>/i,
        standaloneCsp,
      );

  const headOpenMatch = html.match(/<head\b[^>]*>/i);
  const headCloseMatch = html.match(/<\/\s*head\b[^>]*>/i);
  if (
    headOpenMatch &&
    headCloseMatch &&
    headOpenMatch.index !== undefined &&
    headCloseMatch.index !== undefined &&
    headCloseMatch.index > headOpenMatch.index
  ) {
    const headStart = headOpenMatch.index;
    const headEnd = headCloseMatch.index + headCloseMatch[0].length;
    html =
      html.slice(0, headStart) +
      rewriteHeadSection(html.slice(headStart, headEnd)) +
      html.slice(headEnd);
  } else {
    const bodyOpenMatch = html.match(/<body\b[^>]*>/i);
    if (bodyOpenMatch && bodyOpenMatch.index !== undefined) {
      html =
        rewriteHeadSection(html.slice(0, bodyOpenMatch.index)) +
        html.slice(bodyOpenMatch.index);
    } else {
      html = rewriteHeadSection(html);
    }
  }

  // 3. Find and replace all local image URLs and asset URLs with Base64 Data URIs
  // Targets (skipping <pre> and <code> blocks so code examples are never mutated):
  // - <img ... src="..." ...>
  // - CSS url(...) inside style tags or inline style attributes
  const transformOutsideCodeBlocks = (
    input: string,
    transformSegment: (segment: string) => string,
  ): string => {
    const lower = input.toLowerCase();
    let out = "";
    let pos = 0;
    let segStart = 0;

    while (pos < input.length) {
      const lt = lower.indexOf("<", pos);
      if (lt === -1) {
        break;
      }
      let skipTag: "pre" | "code" | null = null;
      if (lower.startsWith("<pre", lt) && (lt + 4 === lower.length || /[\s/>]/.test(lower[lt + 4]))) {
        skipTag = "pre";
      } else if (lower.startsWith("<code", lt) && (lt + 5 === lower.length || /[\s/>]/.test(lower[lt + 5]))) {
        skipTag = "code";
      }
      if (skipTag) {
        const closeEnd = findClosing(input, lt, skipTag);
        if (closeEnd !== -1) {
          out += transformSegment(input.slice(segStart, lt));
          out += input.slice(lt, closeEnd);
          pos = closeEnd;
          segStart = closeEnd;
          continue;
        }
      }
      pos = lt + 1;
    }
    out += transformSegment(input.slice(segStart));
    return out;
  };

  const uriRegex = /(?:(?<=\s)src=["']([^"']+)["']|url\((['"]?)([^'")]+)\2\))/gi;
  const matches: string[] = [];
  transformOutsideCodeBlocks(html, (segment) => {
    uriRegex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = uriRegex.exec(segment)) !== null) {
      const candidateUri = m[1] || m[3];
      if (candidateUri && !candidateUri.startsWith("data:")) {
        matches.push(candidateUri);
      }
    }
    return segment;
  });

  // Deduplicate URIs to process
  const uniqueUris = Array.from(new Set(matches));
  const uriToDataMap = new Map<string, string>();

  for (const uri of uniqueUris) {
    // Check if this is a KaTeX font file that can be replaced by KaTeX CDN or inlined
    if (uri.includes("/media/katex/fonts/")) {
      const fontFilename = path.basename(uri.split(/[?#]/)[0]);
      if (fontFilename) {
        // Replace with CDN font URL
        uriToDataMap.set(uri, `${katexFontCdnBase}/${fontFilename}`);
        continue;
      }
    }

    const fsPath = extractLocalFsPath(uri);
    if (!fsPath || !isAllowedAsset(fsPath)) {
      continue;
    }

    if (
      options.allowedRoots !== undefined &&
      !isPathWithinAllowedRoots(fsPath, options.allowedRoots)
    ) {
      continue;
    }

    const mime = getMimeType(fsPath);
    if (!mime) {
      continue;
    }

    try {
      const fileBytes = await readFile(fsPath);
      const base64 = Buffer.from(fileBytes).toString("base64");
      const dataUri = `data:${mime};base64,${base64}`;
      uriToDataMap.set(uri, dataUri);
    } catch (e) {
      console.warn(`[rich-markdown-diff] Failed to inline asset for export: ${fsPath}`, e);
    }
  }

  // Replace URIs specifically within src attributes and CSS url() expressions outside code blocks
  html = transformOutsideCodeBlocks(html, (segment) =>
    segment.replace(
      /(?<=\s)(src=["'])([^"']+)(["'])|url\((['"]?)([^'")]+)\4\)/gi,
      (fullMatch, srcPrefix, srcVal, srcSuffix, quote, urlVal) => {
        if (srcVal) {
          const replacement = uriToDataMap.get(srcVal);
          return replacement ? `${srcPrefix}${replacement}${srcSuffix}` : fullMatch;
        } else if (urlVal) {
          const replacement = uriToDataMap.get(urlVal);
          const q = quote || "";
          return replacement ? `url(${q}${replacement}${q})` : fullMatch;
        }
        return fullMatch;
      },
    ),
  );

  return html;
}
