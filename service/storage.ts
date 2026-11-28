import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Event } from "../src/types";
export function redact(text: string) {
  return text
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/-]+=*/gi, "$1 [REDACTED]")
    .replace(/\b(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[REDACTED]@")
    .replace(
      /([?&](?:api[_-]?key|access[_-]?token|token|auth|password|secret)=)[^&#\s]*/gi,
      "$1[REDACTED]",
    )
    .replace(
      /\b(?:sk-[a-zA-Z0-9_-]{12,}|gh[pousr]_[a-zA-Z0-9]{15,})\b/g,
      "[REDACTED]",
    )
    .replace(
      /((?:api[_-]?key|authorization|password|secret|access[_-]?token)["']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;]+)/gi,
      (_, prefix: string, value: string) =>
        prefix +
        (['"', "'"].includes(value[0])
          ? value[0] + "[REDACTED]" + value[0]
          : "[REDACTED]"),
    );
}
export type Sealer = {
  readonly configured: boolean;
  readonly unlocked: boolean;
  seal(text: string): string;
  open(text: string): string;
};

export class Store {
  db: DatabaseSync;
  vault?: Sealer;
  constructor(dir: string) {
    this.db = new DatabaseSync(join(dir, "workspace.sqlite"));
    this.db.exec(`
    PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS schema_version(version INTEGER NOT NULL);
    INSERT INTO schema_version SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM schema_version);
    CREATE TABLE IF NOT EXISTS resources(kind TEXT NOT NULL,id TEXT NOT NULL,project_id TEXT,json TEXT NOT NULL,PRIMARY KEY(kind,id));
    CREATE INDEX IF NOT EXISTS resource_project ON resources(project_id,kind);
    CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,project_id TEXT NOT NULL,type TEXT NOT NULL,actor TEXT NOT NULL,target TEXT,task_id TEXT,text TEXT NOT NULL,at TEXT NOT NULL);
    CREATE VIRTUAL TABLE IF NOT EXISTS event_search USING fts5(text,content=events,content_rowid=seq);
    CREATE TRIGGER IF NOT EXISTS events_insert AFTER INSERT ON events BEGIN INSERT INTO event_search(rowid,text) VALUES(new.seq,new.text); END;
    CREATE TABLE IF NOT EXISTS idempotency(key TEXT PRIMARY KEY,task_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chat_doc(id TEXT PRIMARY KEY,source TEXT NOT NULL,path TEXT NOT NULL,mtime INTEGER NOT NULL,size INTEGER NOT NULL,title TEXT NOT NULL,at TEXT NOT NULL,body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS chat_doc_source ON chat_doc(source,at);
    CREATE INDEX IF NOT EXISTS chat_doc_at ON chat_doc(at);
    CREATE TABLE IF NOT EXISTS chat_file(path TEXT PRIMARY KEY,mtime INTEGER NOT NULL,size INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS delivery_agent ON resources(project_id,kind,json_extract(json,'$.agentId'),json_extract(json,'$.status'));
  `);
    const schema = this.db
      .prepare("SELECT version FROM schema_version")
      .get() as { version: number };
    if (schema.version !== 1)
      throw new Error(
        "This database was written by an incompatible version of TermSanity. Use the matching application version.",
      );
    const check = this.db.prepare("PRAGMA quick_check").get() as any;
    if (check.quick_check !== "ok")
      throw new Error(
        "Workspace database integrity check failed. Restore a backup before continuing.",
      );
  }
  all<T = any>(kind: string, project?: string): T[] {
    const rows = project
      ? this.db
          .prepare("SELECT json FROM resources WHERE kind=? AND project_id=?")
          .all(kind, project)
      : this.db.prepare("SELECT json FROM resources WHERE kind=?").all(kind);
    return rows.map((r: any) => JSON.parse(r.json));
  }
  count(kind: string, project?: string) {
    const row = project
      ? this.db
          .prepare(
            "SELECT COUNT(*) AS n FROM resources WHERE kind=? AND project_id=?",
          )
          .get(kind, project)
      : this.db
          .prepare("SELECT COUNT(*) AS n FROM resources WHERE kind=?")
          .get(kind);
    return Number((row as any)?.n || 0);
  }
  get<T = any>(kind: string, id: string): T {
    const r = this.db
      .prepare("SELECT json FROM resources WHERE kind=? AND id=?")
      .get(kind, id) as any;
    if (!r)
      throw Object.assign(new Error(`${kind} not found`), { status: 404 });
    return JSON.parse(r.json);
  }
  put(kind: string, obj: any) {
    this.db
      .prepare(
        "INSERT INTO resources(kind,id,project_id,json) VALUES(?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET project_id=excluded.project_id,json=excluded.json",
      )
      .run(kind, obj.id, obj.projectId || obj.id, JSON.stringify(obj));
    return obj;
  }
  delete(kind: string, id: string) {
    this.db
      .prepare("DELETE FROM resources WHERE kind=? AND id=?")
      .run(kind, id);
  }
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const r = fn();
      this.db.exec("COMMIT");
      return r;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  event(
    projectId: string,
    type: string,
    text: string,
    actor = "human",
    target?: string,
    taskId?: string,
  ): Event {
    const safeText = redact(text);
    const e = {
      id: randomUUID(),
      projectId,
      type,
      text:
        safeText.length > 32768
          ? safeText.slice(0, 32768) +
            "\n[truncated: event text exceeds 32 KiB]"
          : safeText,
      actor,
      target,
      taskId,
      at: new Date().toISOString(),
    };
    // Archive text is encrypted at rest when a history password is set. The
    // in-memory copy stays readable so live broadcasts and toasts are useful.
    const stored = this.vault?.configured ? this.vault.seal(e.text) : e.text;
    const r = this.db
      .prepare(
        "INSERT INTO events(id,project_id,type,actor,target,task_id,text,at) VALUES(?,?,?,?,?,?,?,?)",
      )
      .run(
        e.id,
        projectId,
        type,
        actor,
        target || null,
        taskId || null,
        stored,
        e.at,
      );
    return { ...e, seq: Number(r.lastInsertRowid) };
  }
  events(projectId?: string, q?: string, type?: string, limit = 500): Event[] {
    const max = Math.max(1, Math.min(2000, Math.floor(limit)));
    const sealed = !!this.vault?.configured;
    const args: any[] = [];
    const filters: string[] = [];
    let sql = "SELECT e.* FROM events e";
    // FTS cannot match ciphertext, so an encrypted archive is filtered in
    // memory over a bounded recent window instead of leaking a plaintext index.
    if (q && !sealed) {
      sql += " JOIN event_search f ON f.rowid=e.seq";
      filters.push("event_search MATCH ?");
      args.push('"' + q.replace(/"/g, '""') + '"');
    }
    if (projectId) {
      filters.push("e.project_id=?");
      args.push(projectId);
    }
    if (type) {
      filters.push("e.type=?");
      args.push(type);
    }
    if (filters.length) sql += " WHERE " + filters.join(" AND ");
    sql +=
      " ORDER BY e.seq DESC LIMIT " + (q && sealed ? Math.max(max, 8000) : max);
    const rows = (this.db.prepare(sql).all(...args) as any[]).map((r) => ({
      seq: r.seq,
      id: r.id,
      projectId: r.project_id,
      type: r.type,
      actor: r.actor,
      target: r.target,
      taskId: r.task_id,
      text: this.reveal(r.text),
      at: r.at,
    }));
    if (!q || !sealed) return rows;
    const needle = q.toLowerCase();
    return rows
      .filter((e) => e.text.toLowerCase().includes(needle))
      .slice(0, max);
  }
  /** Decrypt archived text without throwing while the vault is locked. */
  reveal(text: string) {
    if (!text?.startsWith("enc:v1:")) return text;
    try {
      return this.vault?.open(text) ?? "[history locked]";
    } catch {
      return "[history locked]";
    }
  }
}
