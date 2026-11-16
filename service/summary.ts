import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve, isAbsolute } from "node:path";

const run = promisify(execFile);

async function git(root: string, args: string[], max = 2 * 1024 * 1024) {
  const { stdout } = await run("git", ["-c", "core.quotepath=false", ...args], {
    cwd: root,
    timeout: 8000,
    maxBuffer: max,
    windowsHide: true,
  });
  return stdout;
}

export type SummaryFile = {
  path: string;
  status: string;
  added: number | null;
  removed: number | null;
};

export type ChangeSummary = {
  available: boolean;
  reason?: string;
  root: string;
  branch?: string;
  ahead?: number;
  behind?: number;
  files: SummaryFile[];
  untracked: number;
  insertions: number;
  deletions: number;
  dirty: boolean;
  head?: string;
};

const STATUS_LABEL: Record<string, string> = {
  M: "modified",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "copied",
  U: "conflict",
  "?": "untracked",
  "!": "ignored",
};

/** Read-only Git view of what changed under a project or agent workspace. */
export async function changeSummary(root: string): Promise<ChangeSummary> {
  if (!root || !existsSync(root))
    return {
      available: false,
      reason: "Working folder is missing",
      root,
      files: [],
      untracked: 0,
      insertions: 0,
      deletions: 0,
      dirty: false,
    };
  try {
    await git(root, ["rev-parse", "--is-inside-work-tree"]);
  } catch {
    return {
      available: false,
      reason: "This folder is not a Git working tree",
      root,
      files: [],
      untracked: 0,
      insertions: 0,
      deletions: 0,
      dirty: false,
    };
  }
  const files = new Map<string, SummaryFile>();
  try {
    const status = await git(root, ["status", "--porcelain=v1", "-z"]);
    const parts = status.split("\u0000").filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      const entry = parts[i];
      const code = entry.slice(0, 2);
      const path = entry.slice(3);
      if (code.startsWith("R") && parts[i + 1]) i++;
      files.set(path, {
        path,
        status: STATUS_LABEL[code.trim()[0]] || STATUS_LABEL[code[0]] || "changed",
        added: null,
        removed: null,
      });
    }
  } catch {
    // A status failure still leaves a useful, honest empty summary.
  }
  let insertions = 0,
    deletions = 0;
  try {
    const numstat = await git(root, ["diff", "--numstat", "HEAD"]);
    for (const line of numstat.split("\n")) {
      const [added, removed, ...rest] = line.split("\t");
      if (!rest.length) continue;
      const path = rest.join("\t");
      const a = added === "-" ? null : Number(added);
      const r = removed === "-" ? null : Number(removed);
      const existing = files.get(path) || {
        path,
        status: "modified",
        added: null,
        removed: null,
      };
      files.set(path, { ...existing, added: a, removed: r });
      insertions += a || 0;
      deletions += r || 0;
    }
  } catch {}
  let branch: string | undefined,
    ahead: number | undefined,
    behind: number | undefined,
    head: string | undefined;
  try {
    branch = (
      await git(root, ["rev-parse", "--abbrev-ref", "HEAD"])
    ).trim();
    head = (await git(root, ["log", "-1", "--format=%h %s"])).trim();
    const counts = (
      await git(root, ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"])
    )
      .trim()
      .split(/\s+/);
    ahead = Number(counts[0]);
    behind = Number(counts[1]);
  } catch {}
  return {
    available: true,
    root,
    branch,
    head,
    ahead,
    behind,
    files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)),
    untracked: [...files.values()].filter((f) => f.status === "untracked").length,
    insertions,
    deletions,
    dirty: files.size > 0,
  };
}

export async function fileDiff(root: string, path: string) {
  const target = resolve(root, path);
  const rel = relative(root, target);
  if (rel.startsWith("..") || isAbsolute(rel))
    throw new Error("That file is outside the working folder");
  if (!existsSync(target)) return { path: rel, text: "This file was deleted.", untracked: false };
  try {
    const text = await git(root, ["diff", "--no-color", "HEAD", "--", rel]);
    if (text.trim()) return { path: rel, text: text.slice(0, 400000), untracked: false };
  } catch {}
  // Untracked files have no diff, so show a bounded head of the file itself.
  try {
    const raw = readFileSync(target);
    if (raw.subarray(0, 4000).includes(0))
      return { path: rel, text: "Binary file. Diff is not shown.", untracked: true };
    return {
      path: rel,
      text:
        "New file (not staged). Contents:\n\n" +
        raw.toString("utf8").slice(0, 200000),
      untracked: true,
    };
  } catch {
    return { path: rel, text: "Could not read this file.", untracked: true };
  }
}
