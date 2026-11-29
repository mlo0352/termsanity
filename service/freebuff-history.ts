import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { validConversationId } from "../src/resume-input";
import { redact } from "./storage";
import type { NativeConversation } from "../src/conversation-types";

export function freebuffConfigDir() {
  const configured = process.env.FREEBUFF_CONFIG_DIR;
  if (configured && !isAbsolute(configured))
    throw Error("Freebuff's configuration folder must be absolute.");
  return configured || join(homedir(), ".config", "manicode");
}
export function freebuffCwd(cwd: string, args: string[] = []) {
  let selected = cwd;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--cwd" && args[i + 1]) selected = resolve(cwd, args[++i]);
    else if (args[i].startsWith("--cwd="))
      selected = resolve(cwd, args[i].slice(6));
  }
  return selected;
}
const chatsDir = (cwd: string, home = freebuffConfigDir()) =>
  join(home, "projects", basename(resolve(cwd)), "chats");
function regular(path: string, directory = false) {
  try {
    const st = lstatSync(path);
    return !st.isSymbolicLink() && (directory ? st.isDirectory() : st.isFile())
      ? st
      : undefined;
  } catch {
    return;
  }
}
function json(path: string, max = 65536): any {
  const st = regular(path);
  if (!st || !st.size || st.size > max)
    throw Error(
      "Saved chat file is missing, unreadable or too large to inspect safely.",
    );
  return JSON.parse(readFileSync(path, "utf8"));
}
function chunk(path: string, tail = false, max = 65536) {
  if (!regular(path)) return "";
  const fd = openSync(path, "r");
  try {
    const st = statSync(path),
      size = Math.min(st.size, max),
      b = Buffer.alloc(size);
    return b
      .subarray(0, readSync(fd, b, 0, size, tail ? st.size - size : 0))
      .toString("utf8");
  } finally {
    closeSync(fd);
  }
}
function chatDir(cwd: string, id: string, home?: string) {
  if (!validConversationId("freebuff", id))
    throw Error("Invalid Freebuff chat ID.");
  const base = chatsDir(cwd, home),
    path = join(base, id);
  if (
    !regular(join(base, ".."), true) ||
    !regular(base, true) ||
    !regular(path, true)
  )
    throw Error(
      "This Freebuff chat was not found in this working folder. A different or fresh chat was not opened.",
    );
  return path;
}
function rows(text: string) {
  return text.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}
function activeChat(path: string, home: string) {
  for (const row of rows(chunk(join(path, "log.jsonl"), true)).reverse()) {
    if (!Number.isSafeInteger(row.pid) || row.pid < 1) continue;
    try {
      const owner = json(join(home, `freebuff-live-${row.pid}.json`));
      if (owner.ownerPid !== row.pid) continue;
      process.kill(row.pid, 0);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}
function info(cwd: string, id: string, home: string): NativeConversation {
  const path = chatDir(cwd, id, home),
    messagesPath = join(path, "chat-messages.json"),
    state = regular(join(path, "run-state.json")),
    messages = regular(messagesPath);
  let preview = "",
    title = "";
  try {
    title = chunk(join(path, "chat-title.txt"), false, 2048).slice(0, 200);
  } catch {}
  try {
    const meta = json(join(path, "chat-meta.json"));
    if (
      messages &&
      meta.messagesSize === messages.size &&
      Math.abs(meta.messagesMtimeMs - messages.mtimeMs) < 1
    )
      preview = typeof meta.firstPrompt === "string" ? meta.firstPrompt : "";
  } catch {}
  if (!preview && messages && messages.size < 8 * 1024 * 1024) {
    try {
      const entries = json(messagesPath, 8 * 1024 * 1024);
      if (Array.isArray(entries))
        preview =
          entries.find(
            (v) => v?.variant === "user" && typeof v.content === "string",
          )?.content || "";
    } catch {}
  }
  const updated = Math.max(
    state?.mtimeMs || 0,
    messages?.mtimeMs || 0,
    regular(join(path, "log.jsonl"))?.mtimeMs || 0,
  );
  return {
    nativeId: id,
    provider: "freebuff",
    cwd,
    title: redact(title || preview || id).slice(0, 200),
    preview: redact(preview).slice(0, 1600),
    updatedAt: new Date(updated || statSync(path).mtimeMs).toISOString(),
    source: "Freebuff local history",
    active: activeChat(path, home),
    resumable: !!state?.size && !!messages?.size,
  };
}
/** Freebuff scopes IDs by project basename. Never pick a chat by recency. */
export function freebuffConversations(
  cwd: string,
  options: {
    ids?: string[];
    query?: string;
    offset?: number;
    limit?: number;
    home?: string;
  } = {},
) {
  const home = options.home || freebuffConfigDir(),
    base = chatsDir(cwd, home);
  if (!regular(base, true))
    return { items: [] as NativeConversation[], available: false, more: false };
  const ids = options.ids || readdirSync(base).slice(0, 5000);
  const items: NativeConversation[] = [];
  for (const id of ids) {
    try {
      const value = info(cwd, id, home);
      if (
        !options.query ||
        [value.title, value.preview, id].some((t) =>
          t.toLowerCase().includes(options.query!.toLowerCase()),
        )
      )
        items.push(value);
    } catch {}
  }
  items.sort(
    (a, b) =>
      (b.updatedAt || "").localeCompare(a.updatedAt || "") ||
      a.nativeId.localeCompare(b.nativeId),
  );
  const offset = options.offset || 0,
    limit = options.limit || 60;
  return {
    items: items.slice(offset, offset + limit),
    available: true,
    more: items.length > offset + limit,
  };
}
export function freebuffPreview(
  cwd: string,
  id: string,
  home = freebuffConfigDir(),
) {
  const conversation = info(cwd, id, home),
    path = chatDir(cwd, id, home);
  const messages: { role: string; text: string }[] = [];
  try {
    const entries = json(join(path, "chat-messages.json"), 64 * 1024 * 1024);
    if (!Array.isArray(entries)) throw Error();
    for (const entry of entries
      .filter(
        (v) =>
          typeof v?.content === "string" &&
          ["user", "assistant"].includes(v.variant),
      )
      .slice(-16))
      messages.push({
        role: entry.variant === "user" ? "You" : "Agent",
        text: redact(entry.content).slice(0, 6000),
      });
    const state = json(join(path, "run-state.json"), 64 * 1024 * 1024);
    if (
      !state?.sessionState ||
      typeof state.sessionState !== "object" ||
      Array.isArray(state.sessionState)
    )
      throw Error();
  } catch {
    conversation.resumable = false;
    conversation.resumeDetail =
      "This checkpoint is incomplete or unreadable. Its files were left intact; a different chat will not be opened.";
  }
  return { conversation, messages };
}
export function verifyFreebuffResume(cwd: string, id: string) {
  const value = freebuffPreview(cwd, id);
  if (value.conversation.active)
    throw Error(
      "This Freebuff chat is still open in another process. Keep using that terminal; it was not interrupted.",
    );
  if (!value.conversation.resumable)
    throw Error(
      value.conversation.resumeDetail ||
        "This Freebuff chat has no readable checkpoint. A fresh chat was not started.",
    );
  return value;
}

/** Match vendor logs to the exact child PID captured by our own launcher. */
export function freebuffIdentityTracker(
  cwd: string,
  ownerPath: string,
  epoch: string,
) {
  const seen = new Map<string, { signature: string; rows: any[] }>();
  return () => {
    let owner: any;
    try {
      owner = json(ownerPath);
    } catch {
      return;
    }
    if (
      owner.epoch !== epoch ||
      !Number.isSafeInteger(owner.pid) ||
      owner.pid < 1
    )
      return;
    const home = freebuffConfigDir(),
      base = chatsDir(cwd, home);
    let names: string[];
    try {
      names = readdirSync(base).slice(0, 5000);
    } catch {
      return;
    }
    let latest: { nativeId: string; at: number } | undefined;
    for (const id of names) {
      if (!validConversationId("freebuff", id)) continue;
      const path = join(base, id),
        log = join(path, "log.jsonl"),
        st = regular(log);
      if (!st || st.mtimeMs < owner.startedAt - 2000) continue;
      const signature = `${st.size}:${st.mtimeMs}`;
      let cached = seen.get(id);
      if (cached?.signature !== signature) {
        cached = { signature, rows: rows(chunk(log, true)) };
        seen.set(id, cached);
      }
      for (const row of cached!.rows) {
        const at =
          typeof row.timestamp === "number"
            ? row.timestamp
            : Date.parse(row.timestamp || "");
        if (
          row.pid !== owner.pid ||
          !Number.isFinite(at) ||
          at < owner.startedAt - 2000
        )
          continue;
        const loaded =
          row.msg === "Loaded chat state from chat directory"
            ? row.data?.chatId
            : undefined;
        const nativeId =
          loaded && validConversationId("freebuff", loaded) ? loaded : id;
        if (!loaded && !regular(join(path, "run-state.json"))?.size) continue;
        if (!latest || at > latest.at) latest = { nativeId, at };
      }
    }
    return latest?.nativeId;
  };
}
