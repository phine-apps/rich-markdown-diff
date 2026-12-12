/*
 * MIT License
 *
 * Copyright (c) 2026 Rich Markdown Diff Authors
 */

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

const REPO_ROOT = path.resolve(__dirname, "../../..");

function readJsonRecord(relPath: string): Record<string, string> {
  const fullPath = path.join(REPO_ROOT, relPath);
  const raw = fs.readFileSync(fullPath, "utf8");
  return JSON.parse(raw) as Record<string, string>;
}

function collectPlaceholderTokens(text: string): string[] {
  const matches = text.match(/\{\d+\}/g) ?? [];
  return Array.from(new Set(matches)).sort();
}

function collectPackageJsonNlsKeys(value: unknown, out: Set<string>): void {
  if (typeof value === "string") {
    const m = /^%([^%]+)%$/.exec(value);
    if (m) {
      out.add(m[1]);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectPackageJsonNlsKeys(item, out);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectPackageJsonNlsKeys(v, out);
    }
  }
}

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "test" && dir === path.join(REPO_ROOT, "src")) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

function stripCommentsPreservingLiterals(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    // String and template literals
    if (ch === "\"" || ch === "'" || ch === "`") {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < source.length) {
        const cur = source[i];
        out += cur;
        if (cur === "\\" && i + 1 < source.length) {
          out += source[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (cur === quote) {
          break;
        }
      }
      continue;
    }

    // Line comment
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < source.length && source[i] !== "\n") {
        i += 1;
      }
      out += " ";
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        i += 1;
      }
      i += 2;
      out += " ";
      continue;
    }

    out += ch;
    i += 1;
  }
  return out;
}

function decodeJsStringLiteral(raw: string): string {
  return raw.replace(
    /\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[bfnrtv0'"\\]|(?:\r\n|\n|\r)|.)/g,
    (_match, seq: string) => {
      switch (seq) {
        case "b":
          return "\b";
        case "f":
          return "\f";
        case "n":
          return "\n";
        case "r":
          return "\r";
        case "t":
          return "\t";
        case "v":
          return "\v";
        case "0":
          return "\0";
        case "'":
          return "'";
        case '"':
          return '"';
        case "\\":
          return "\\";
        case "\n":
        case "\r":
        case "\r\n":
          return "";
        default:
          if (seq.startsWith("x")) {
            return String.fromCharCode(parseInt(seq.slice(1), 16));
          }
          if (seq.startsWith("u{")) {
            return String.fromCodePoint(parseInt(seq.slice(2, -1), 16));
          }
          if (seq.startsWith("u")) {
            return String.fromCharCode(parseInt(seq.slice(1), 16));
          }
          return seq;
      }
    },
  );
}

function extractStaticL10nKeys(source: string): string[] {
  const stripped = stripCommentsPreservingLiterals(source);
  const keys: string[] = [];
  // Match l10n.t("...") or l10n.t('...') including multi-line formatting
  const re = /\bl10n\.t\s*\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped)) !== null) {
    const raw = m[1] !== undefined ? m[1] : m[2];
    keys.push(decodeJsStringLiteral(raw));
  }
  return keys;
}

describe("l10n & package.nls synchronization", () => {
  const nlsFiles = [
    "package.nls.json",
    "package.nls.ja.json",
    "package.nls.zh-cn.json",
  ];

  const l10nFiles = [
    "l10n/bundle.l10n.json",
    "l10n/bundle.l10n.ja.json",
    "l10n/bundle.l10n.zh-cn.json",
  ];

  it("keeps package.nls.*.json keys identical and non-empty across all locales", () => {
    const en = readJsonRecord(nlsFiles[0]);
    const enKeys = Object.keys(en).sort();

    for (const file of nlsFiles) {
      const record = readJsonRecord(file);
      const keys = Object.keys(record).sort();
      assert.deepStrictEqual(
        keys,
        enKeys,
        `${file} keys must match ${nlsFiles[0]}`,
      );
      for (const [k, v] of Object.entries(record)) {
        assert.strictEqual(
          typeof v === "string" && v.trim().length > 0,
          true,
          `${file} has empty value for key "${k}"`,
        );
      }
    }
  });

  it("defines every %...% placeholder referenced in package.json inside package.nls.json", () => {
    const pkgRaw = fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8");
    const pkg = JSON.parse(pkgRaw) as Record<string, unknown>;
    const referenced = new Set<string>();
    collectPackageJsonNlsKeys(pkg, referenced);

    const en = readJsonRecord(nlsFiles[0]);
    const missing = Array.from(referenced).filter((key) => !(key in en));
    assert.deepStrictEqual(
      missing,
      [],
      `package.json references undefined NLS keys: ${missing.join(", ")}`,
    );
  });

  it("keeps l10n/bundle.l10n.*.json keys and placeholders synchronized across all locales", () => {
    const en = readJsonRecord(l10nFiles[0]);
    const enKeys = Object.keys(en).sort();

    for (const file of l10nFiles) {
      const record = readJsonRecord(file);
      const keys = Object.keys(record).sort();
      assert.deepStrictEqual(
        keys,
        enKeys,
        `${file} keys must match ${l10nFiles[0]}`,
      );
      for (const [k, v] of Object.entries(record)) {
        assert.strictEqual(
          typeof v === "string" && v.trim().length > 0,
          true,
          `${file} has empty value for key "${k}"`,
        );
        assert.deepStrictEqual(
          collectPlaceholderTokens(v),
          collectPlaceholderTokens(en[k]),
          `${file} placeholder mismatch for key "${k}"`,
        );
      }
    }
  });

  it("includes every static l10n.t(...) key from src/ in l10n/bundle.l10n.json", () => {
    const en = readJsonRecord(l10nFiles[0]);
    const sourceFiles = walkSourceFiles(path.join(REPO_ROOT, "src"));
    const missing: string[] = [];

    for (const file of sourceFiles) {
      const content = fs.readFileSync(file, "utf8");
      for (const key of extractStaticL10nKeys(content)) {
        if (!(key in en)) {
          missing.push(`${path.relative(REPO_ROOT, file)}: ${key}`);
        }
      }
    }

    assert.deepStrictEqual(
      missing,
      [],
      `Missing l10n bundle entries:\n${missing.join("\n")}`,
    );
  });

  it("ignores commented l10n.t calls and decodes string escape sequences", () => {
    const sample = [
      "// l10n.t('Ignored line comment')",
      "/* l10n.t(\"Ignored block comment\") */",
      "const a = l10n.t(\"Line1\\nLine2\\t\\x41\\u3000\\u{1F600}\");",
      "const b = l10n.t('Keep // and /* inside */ with \\'quote\\'');",
    ].join("\n");

    assert.deepStrictEqual(extractStaticL10nKeys(sample), [
      "Line1\nLine2\tA\u3000\u{1F600}",
      "Keep // and /* inside */ with 'quote'",
    ]);
  });
});
