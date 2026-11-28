import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
/** Read only completion metadata for this exact ID; never guess by cwd or recency. */
export function codexRecoveryReason(
  home: string,
  nativeId: string,
): string | undefined {
  const file = join(home, "thread_history_1.sqlite");
  if (!existsSync(file)) return;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const cols = new Set(
      db
        .prepare("PRAGMA table_info(thread_turns)")
        .all()
        .map((c) => String(c.name)),
    );
    if (!cols.has("thread_id") || !cols.has("status")) return;
    const order = cols.has("rollout_ordinal")
      ? "rollout_ordinal DESC"
      : cols.has("started_at")
        ? "started_at DESC"
        : "rowid DESC";
    const row = db
      .prepare(
        `SELECT status FROM thread_turns WHERE thread_id=? ORDER BY ${order} LIMIT 1`,
      )
      .get(nativeId) as { status: string } | undefined;
    if (!row) return;
    if (/^(?:interrupted|failed)$/i.test(row.status))
      return `Codex recorded the last turn as ${row.status}. Review the last response and file changes before continuing this saved conversation.`;
    if (/^(?:in.?progress|running|pending)$/i.test(row.status))
      return "This conversation has a turn with no completion record. It may still be running elsewhere, or may have been cut off by a crash, BSOD, or forced exit. Review the last messages and file changes before continuing.";
  } catch {
  } finally {
    db?.close();
  }
}
