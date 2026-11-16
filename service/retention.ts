import { readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "./storage";
import type { Settings } from "./settings";

/**
 * Retention is age-based and optional. Nothing is deleted unless the user sets
 * a positive age, because transcripts are the part of this workspace people
 * most often need to look back at.
 */
export function prune(
  store: Store,
  settings: Settings,
  dir: string,
  now = Date.now(),
) {
  const events =
    settings.retention.days > 0
      ? new Date(now - settings.retention.days * 86400000).toISOString()
      : "";
  const chats =
    settings.retention.chatDays > 0
      ? new Date(now - settings.retention.chatDays * 86400000).toISOString()
      : "";
  let deletedEvents = 0,
    deletedChats = 0,
    deletedOutputs = 0;
  if (events) {
    const info = store.db
      .prepare("DELETE FROM events WHERE at < ?")
      .run(events);
    deletedEvents = Number(info.changes || 0);
  }
  if (chats) {
    const info = store.db
      .prepare("DELETE FROM chat_doc WHERE at < ?")
      .run(chats);
    deletedChats = Number(info.changes || 0);
  }
  if (settings.retention.days > 0) {
    const cutoff = now - settings.retention.days * 86400000;
    try {
      for (const name of readdirSync(join(dir, "hosts"))) {
        if (!name.endsWith(".output.json")) continue;
        const path = join(dir, "hosts", name);
        try {
          if (statSync(path).mtimeMs < cutoff) {
            unlinkSync(path);
            deletedOutputs++;
          }
        } catch {}
      }
    } catch {}
  }
  if (deletedEvents || deletedChats)
    store.db.exec("VACUUM");
  return { deletedEvents, deletedChats, deletedOutputs };
}

export function historyStats(store: Store) {
  const one = (sql: string) => Number((store.db.prepare(sql).get() as any)?.n || 0);
  return {
    events: one("SELECT COUNT(*) AS n FROM events"),
    oldestEvent:
      (store.db.prepare("SELECT MIN(at) AS at FROM events").get() as any)?.at ||
      null,
    chats: one("SELECT COUNT(*) AS n FROM chat_doc"),
    chatFiles: one("SELECT COUNT(*) AS n FROM chat_file"),
    prompts: one("SELECT COUNT(*) AS n FROM resources WHERE kind='prompt-backup'"),
    outbox: one("SELECT COUNT(*) AS n FROM resources WHERE kind='outbox'"),
  };
}
