import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { validConversationId } from "./conversation";
import { redact } from "./storage";
import type { NativeConversation } from "../src/conversation-types";

function databases(home: string) {
  try {
    return readdirSync(home)
      .filter((n) => /^state_\d+\.sqlite$/.test(n))
      .sort((a, b) => Number(b.match(/\d+/)![0]) - Number(a.match(/\d+/)![0]))
      .slice(0, 8);
  } catch {
    return [];
  }
}
const timestamp = (value: unknown, millis: boolean) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  try {
    return new Date(millis ? n : n * 1000).toISOString();
  } catch {
    return undefined;
  }
};
/** Read-only native metadata. Folder/date searches supply choices, never an
 * automatic identity decision. IDs from hooks/footers remain authoritative. */
export function nativeConversations(
  home: string,
  options: {
    cwd?: string;
    query?: string;
    offset?: number;
    limit?: number;
    ids?: string[];
  } = {},
) {
  const limit = Math.max(1, Math.min(100, options.limit || 60)),
    offset = Math.max(0, options.offset || 0);
  for (const name of databases(home)) {
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(join(home, name), { readOnly: true });
      db.exec("PRAGMA busy_timeout=100");
      const cols = new Set(
        db
          .prepare("PRAGMA table_info(threads)")
          .all()
          .map((r) => String(r.name)),
      );
      if (!cols.has("id") || !cols.has("cwd")) continue;
      const selected = [
        "id",
        "cwd",
        "title",
        "name",
        "first_user_message",
        "created_at",
        "updated_at",
        "created_at_ms",
        "updated_at_ms",
        "source",
        "archived",
      ].filter((n) => cols.has(n));
      const where: string[] = [],
        args: (string | number)[] = [];
      if (options.ids) {
        const ids = options.ids
          .filter((id) => validConversationId("codex", id))
          .slice(0, 500);
        if (!ids.length)
          return {
            items: [] as NativeConversation[],
            more: false,
            available: true,
          };
        where.push("id IN (" + ids.map(() => "?").join(",") + ")");
        args.push(...ids);
      }
      if (options.cwd) {
        const cwd = resolve(options.cwd.replace(/^\\\\\?\\/, ""));
        where.push(
          process.platform === "win32"
            ? "(cwd=? COLLATE NOCASE OR cwd=? COLLATE NOCASE)"
            : "cwd=?",
        );
        args.push(cwd);
        if (process.platform === "win32") args.push("\\\\?\\" + cwd);
      }
      if (options.query) {
        const fields = [
          "id",
          "title",
          "name",
          "first_user_message",
          "cwd",
        ].filter((n) => cols.has(n));
        where.push(
          "(" + fields.map((n) => `${n} LIKE ? ESCAPE '\\'`).join(" OR ") + ")",
        );
        const q = "%" + options.query.replace(/[\\%_]/g, "\\$&") + "%";
        args.push(...fields.map(() => q));
      }
      const order = cols.has("updated_at_ms")
        ? cols.has("updated_at")
          ? "COALESCE(updated_at_ms,updated_at*1000)"
          : "updated_at_ms"
        : cols.has("updated_at")
          ? "updated_at"
          : "rowid";
      const rows = db
        .prepare(
          `SELECT ${selected.join(",")} FROM threads ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY ${order} DESC,id DESC LIMIT ? OFFSET ?`,
        )
        .all(...args, limit + 1, offset) as any[];
      const items = rows
        .slice(0, limit)
        .filter((r) => validConversationId("codex", r.id))
        .map((r): NativeConversation => ({
          nativeId: r.id,
          provider: "codex",
          cwd: r.cwd,
          title: redact(
            String(r.name || r.title || "Untitled conversation"),
          ).slice(0, 200),
          preview: redact(String(r.first_user_message || "")).slice(0, 1600),
          createdAt: timestamp(
            r.created_at_ms ?? r.created_at,
            r.created_at_ms != null,
          ),
          updatedAt: timestamp(
            r.updated_at_ms ?? r.updated_at,
            r.updated_at_ms != null,
          ),
          archived: !!r.archived,
          source: String(r.source || "unknown"),
        }));
      return { items, more: rows.length > limit, available: true };
    } catch {
    } finally {
      db?.close();
    }
  }
  return { items: [] as NativeConversation[], more: false, available: false };
}

export function nativePreview(home: string, nativeId: string) {
  if (!validConversationId("codex", nativeId))
    throw new Error("Invalid conversation ID");
  const conversation = nativeConversations(home, { ids: [nativeId] }).items[0];
  if (!conversation)
    throw new Error("This conversation was not found in local Codex history");
  const messages: { role: string; text: string }[] = [];
  const file = join(home, "thread_history_1.sqlite");
  let db: DatabaseSync | undefined;
  try {
    if (existsSync(file)) {
      db = new DatabaseSync(file, { readOnly: true });
      const rows = db
        .prepare(
          "SELECT item_type,item_json FROM thread_items WHERE thread_id=? AND item_type IN ('userMessage','agentMessage') ORDER BY rollout_ordinal DESC LIMIT 16",
        )
        .all(nativeId) as any[];
      for (const row of rows.reverse()) {
        const item = JSON.parse(row.item_json),
          text =
            typeof item.text === "string"
              ? item.text
              : Array.isArray(item.content)
                ? item.content
                    .filter((c: any) => c.type === "text")
                    .map((c: any) => c.text)
                    .join("\n")
                : "";
        if (text)
          messages.push({
            role: row.item_type === "userMessage" ? "You" : "Agent",
            text: redact(text).slice(0, 6000),
          });
      }
    }
  } catch {
  } finally {
    db?.close();
  }
  return { conversation, messages };
}
