import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  type Dirent,
} from "node:fs";
import { join, basename } from "node:path";
import { createHash } from "node:crypto";
import type { Store } from "./storage";
import type { Vault } from "./vault";

export type ChatSource = {
  id: string;
  name: string;
  // Directories that commonly hold that tool's transcripts. Missing paths are
  // simply reported as "not found" instead of failing the whole index.
  roots: (home: string, appData: string, localData: string) => string[];
};

/**
 * Transcript locations for the desktop coding agents people actually run.
 * Vendors have no stable contract here, so the indexer reads text generically
 * and reports exactly which folders it could see.
 */
export const CHAT_SOURCES: ChatSource[] = [
  {
    id: "codex",
    name: "Codex",
    roots: (h) => [join(h, ".codex", "sessions"), join(h, ".codex", "archived")],
  },
  {
    id: "claude",
    name: "Claude Code",
    roots: (h) => [
      join(h, ".claude", "projects"),
      join(h, ".claude", "history"),
    ],
  },
  {
    id: "grok",
    name: "Grok",
    roots: (h) => [
      join(h, ".grok", "sessions"),
      join(h, ".grok", "history"),
      join(h, ".grok"),
    ],
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    roots: (h) => [join(h, ".gemini", "tmp"), join(h, ".gemini", "history")],
  },
  {
    id: "copilot",
    name: "GitHub Copilot CLI",
    roots: (h) => [join(h, ".copilot", "session-state"), join(h, ".copilot")],
  },
  {
    id: "cursor",
    name: "Cursor",
    roots: (_h, a) => [join(a, "Cursor", "User", "workspaceStorage")],
  },
  {
    id: "windsurf",
    name: "Windsurf",
    roots: (_h, a) => [join(a, "Windsurf", "User", "workspaceStorage")],
  },
  {
    id: "continue",
    name: "Continue",
    roots: (h) => [join(h, ".continue", "sessions")],
  },
  {
    id: "cline",
    name: "Cline",
    roots: (_h, a) => [
      join(a, "Code", "User", "globalStorage", "saoudrizwan.claude-dev", "tasks"),
    ],
  },
  {
    id: "opencode",
    name: "opencode",
    roots: (h, _a, l) => [
      join(h, ".local", "share", "opencode"),
      join(l, "opencode"),
      join(h, ".opencode"),
    ],
  },
  {
    id: "aider",
    name: "Aider",
    roots: (h) => [join(h, ".aider")],
  },
  {
    id: "zed",
    name: "Zed",
    roots: (_h, a) => [join(a, "Zed", "conversations")],
  },
];

const TEXT_KEYS = new Set([
  "content",
  "text",
  "message",
  "prompt",
  "response",
  "completion",
  "summary",
  "title",
  "input",
  "output",
  "body",
  "value",
  "cwd",
  "instruction",
  "instructions",
  "reasoning",
]);
const MAX_FILE = 8 * 1024 * 1024;
const MAX_DOC = 60000;

export type ChatSourceInfo = {
  id: string;
  name: string;
  available: boolean;
  roots: string[];
  documents: number;
};

export function sourceInfo(
  store: Store,
  settingsSources: Record<string, boolean> | undefined,
  home: string,
  appData: string,
  localData: string,
): ChatSourceInfo[] {
  const counts = new Map<string, number>();
  for (const row of store.db
    .prepare("SELECT source, COUNT(*) AS n FROM chat_doc GROUP BY source")
    .all() as any[])
    counts.set(String(row.source), Number(row.n));
  return CHAT_SOURCES.map((s) => {
    const roots = s.roots(home, appData, localData);  return {
    id: s.id,
    name: s.name,
    available: roots.some((r) => existsSync(r)),
    roots,
    documents: counts.get(s.id) || 0,
    enabled: settingsSources?.[s.id] !== false,
  };
  });
}

function harvest(value: unknown, out: string[], depth = 0) {
  if (depth > 8 || out.length >= 400) return;
  if (typeof value === "string") {
    const text = value.trim();
    if (text.length >= 24 && text.length <= 20000) out.push(text);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 400)) harvest(item, out, depth + 1);
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (TEXT_KEYS.has(key.toLowerCase())) harvest(item, out, depth + 1);
    }
  }
}

/** Pull readable turns out of JSON, JSONL or Markdown without vendor schemas. */
export function extractTranscript(path: string, raw: string) {
  const lines = raw.split(/\r?\n/);
  const pieces: string[] = [];
  if (/\.(jsonl|ndjson)$/i.test(path)) {
    for (const line of lines) {
      if (!line.trim() || pieces.join("").length > MAX_DOC) continue;
      try {
        harvest(JSON.parse(line), pieces);
      } catch {
        // Partial or non-JSON line; keep it if it looks like prose.
        if (line.trim().length > 40) pieces.push(line.trim());
      }
    }
  } else if (/\.json$/i.test(path)) {
    try {
      harvest(JSON.parse(raw), pieces);
    } catch {
      pieces.push(raw);
    }
  } else {
    pieces.push(raw);
  }
  const seen = new Set<string>();
  const body = pieces
    .map((p) => p.replace(/\u0000/g, "").trim())
    .filter((p) => {
      if (!p || seen.has(p)) return false;
      seen.add(p);
      return true;
    })
    .join("\n\n")
    .slice(0, MAX_DOC);
  const title =
    (body.split(/\r?\n/).find((l) => l.trim().length > 8) || basename(path))
      .trim()
      .slice(0, 90) || basename(path);
  return { title, body };
}

function walk(
  root: string,
  out: string[],
  limit: number,
  depth = 0,
): { files: string[]; truncated: boolean } {
  if (depth > 6) return { files: out, truncated: false };
  let entries: Dirent[];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return { files: out, truncated: false };
  }
  for (const entry of entries) {
    if (out.length >= limit) return { files: out, truncated: true };
    if (entry.name.startsWith(".") && entry.name !== ".codex") continue;
    const path = join(root, entry.name);
    if (entry.isDirectory()) walk(path, out, limit, depth + 1);
    else if (/\.(jsonl|ndjson|json|md|txt)$/i.test(entry.name)) out.push(path);
  }
  return { files: out, truncated: false };
}

export function indexChats(
  store: Store,
  vault: Vault | undefined,
  options: {
    home: string;
    appData: string;
    localData: string;
    sources?: Record<string, boolean>;
    only?: string;
    force?: boolean;
    maxFiles?: number;
  },
) {
  const maxFiles = Math.max(50, Math.min(20000, options.maxFiles || 1200));
  let files = 0,
    documents = 0,
    skipped = 0,
    truncated = false;
  const insert = store.db.prepare(
    `INSERT INTO chat_doc(id, source, path, mtime, size, title, at, body)
     VALUES(?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET mtime=excluded.mtime, size=excluded.size, title=excluded.title, at=excluded.at, body=excluded.body`,
  );
  const seen = store.db.prepare("SELECT COUNT(*) AS n FROM chat_file");
  for (const source of CHAT_SOURCES) {
    if (options.only && source.id !== options.only) continue;
    if (options.sources?.[source.id] === false) continue;
    const batch: string[] = [];
    for (const root of source.roots(options.home, options.appData, options.localData))
      if (existsSync(root))
        batch.push(...walk(root, [], Math.max(20, maxFiles - files)).files);
    for (const path of batch) {
      if (files >= maxFiles) {
        truncated = true;
        break;
      }
      files++;
      let stat;
      try {
        stat = statSync(path);
      } catch {
        skipped++;
        continue;
      }
      if (!stat.isFile() || stat.size === 0 || stat.size > MAX_FILE) {
        skipped++;
        continue;
      }
      const known = store.db
        .prepare("SELECT mtime, size FROM chat_file WHERE path=?")
        .get(path) as any;
      if (
        !options.force &&
        known &&
        known.mtime === Math.floor(stat.mtimeMs) &&
        known.size === stat.size
      )
        continue;
      let raw = "";
      try {
        raw = readFileSync(path, "utf8");
      } catch {
        skipped++;
        continue;
      }
      if (raw.includes("\u0000")) {
        skipped++;
        continue;
      }
      const { title, body } = extractTranscript(path, raw);
      if (!body) {
        skipped++;
        continue;
      }
      const id = createHash("sha1")
        .update(`${path}:${Math.floor(stat.mtimeMs)}:${stat.size}`)
        .digest("hex");
      // Re-indexing a file produces a new content ID; drop its previous row.
      store.db.prepare("DELETE FROM chat_doc WHERE path=? AND id<>?").run(path, id);
      insert.run(
        id,
        source.id,
        path,
        Math.floor(stat.mtimeMs),
        stat.size,
        vault ? vault.seal(title) : title,
        new Date(stat.mtimeMs).toISOString(),
        vault ? vault.seal(body) : body,
      );
      store.db
        .prepare(
          "INSERT INTO chat_file(path, mtime, size) VALUES(?,?,?) ON CONFLICT(path) DO UPDATE SET mtime=excluded.mtime, size=excluded.size",
        )
        .run(path, Math.floor(stat.mtimeMs), stat.size);
      documents++;
    }
  }
  return {
    files,
    documents,
    skipped,
    truncated,
    total: Number((seen.get() as any)?.n || 0),
  };
}

export type ChatHit = {
  id: string;
  source: string;
  sourceName: string;
  path: string;
  title: string;
  at: string;
  snippet: string;
  score: number;
};

export function searchChats(
  store: Store,
  vault: Vault | undefined,
  query: string,
  options: { source?: string; limit?: number; scan?: number } = {},
) {
  const q = query.trim().toLowerCase();
  const limit = Math.max(1, Math.min(100, options.limit || 40));
  // Decrypting every archived transcript per keystroke is the real cost of an
  // encrypted archive, so search reads a bounded recent window and says so.
  const scan = Math.max(200, Math.min(20000, options.scan || 1200));
  const rows = (
    options.source
      ? store.db
          .prepare(
            "SELECT * FROM chat_doc WHERE source=? ORDER BY at DESC LIMIT ?",
          )
          .all(options.source, scan)
      : store.db
          .prepare("SELECT * FROM chat_doc ORDER BY at DESC LIMIT ?")
          .all(scan)
  ) as any[];
  const names = new Map(CHAT_SOURCES.map((s) => [s.id, s.name]));
  const hits: ChatHit[] = [];
  for (const row of rows) {
    if (vault?.configured && !vault.unlocked) break;
    let body = "",
      title = "";
    try {
      body = vault ? vault.open(String(row.body)) : String(row.body);
      title = vault ? vault.open(String(row.title)) : String(row.title);
    } catch {
      continue;
    }
    if (!q) {
      hits.push({
        id: row.id,
        source: row.source,
        sourceName: names.get(row.source) || row.source,
        path: row.path,
        title,
        at: row.at,
        snippet: body.slice(0, 320),
        score: 0,
      });
      if (hits.length >= limit) break;
      continue;
    }
    const at = body.toLowerCase().indexOf(q);
    const inTitle = title.toLowerCase().includes(q);
    if (at < 0 && !inTitle) continue;
    const start = Math.max(0, at - 110);
    hits.push({
      id: row.id,
      source: row.source,
      sourceName: names.get(row.source) || row.source,
      path: row.path,
      title,
      at: row.at,
      snippet:
        at < 0
          ? body.slice(0, 320)
          : (start > 0 ? "…" : "") +
            body.slice(start, at + 260).replace(/\s+/g, " "),
      score: inTitle ? 2 : 1,
    });
    if (hits.length >= limit) break;
  }
  hits.sort((a, b) => b.score - a.score || b.at.localeCompare(a.at));
  return { hits, scanned: rows.length, truncated: rows.length >= scan };
}
