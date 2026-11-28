import { DatabaseSync } from "node:sqlite";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
/** Accept only Codex's complete exit footer at the end, not a UUID mentioned
 * in arbitrary output or an old footer followed by another CLI invocation. */
export function codexExitId(output: string): string | undefined {
  const text = stripVTControlCharacters(output.slice(-16384))
    .replace(/\r/g, "")
    .trimEnd();
  return /(?:^|\n)[ \t]*To continue this session, run:\s*codex[ \t]+resume[ \t]+([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})[ \t]*(?:\n[ \t]*Or run codex resume and select[^\n]{0,1200})?\s*$/i.exec(
    text,
  )?.[1];
}
function folder(value: string) {
  const clean = value
    .replace(/^\\\\\?\\UNC\\/i, "\\\\")
    .replace(/^\\\\\?\\/, "");
  const path = resolve(clean);
  return process.platform === "win32" ? path.toLowerCase() : path;
}
/** The footer supplies the ID. Native history only verifies that exact ID and
 * working folder; neither recency nor a directory search chooses a chat. */
export function verifyCodexExitId(
  home: string,
  id: string,
  cwd: string,
): boolean {
  let files: string[];
  try {
    files = readdirSync(home)
      .filter((n) => /^state_\d+\.sqlite$/.test(n))
      .sort((a, b) => Number(b.match(/\d+/)?.[0]) - Number(a.match(/\d+/)?.[0]))
      .slice(0, 8);
  } catch {
    return false;
  }
  for (const file of files) {
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(join(home, file), { readOnly: true });
      const cols = new Set(
        db
          .prepare("PRAGMA table_info(threads)")
          .all()
          .map((c) => String(c.name)),
      );
      if (!cols.has("id") || !cols.has("cwd")) continue;
      const row = db
        .prepare("SELECT cwd FROM threads WHERE id=? LIMIT 1")
        .get(id) as { cwd?: string } | undefined;
      if (typeof row?.cwd === "string" && folder(row.cwd) === folder(cwd))
        return true;
    } catch {
    } finally {
      db?.close();
    }
  }
  return false;
}
