import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, lstatSync, realpathSync } from "node:fs";
import { chmod, cp, lstat, open, readdir, rename, rm } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import type { Project, Session } from "../src/types";
import type { Store } from "./storage";
import { within } from "./project-files";

export type FileMove = {
  sessionId?: string;
  id: string;
  projectId: string;
  fromProject: string;
  source: string;
  destination: string;
  staging: string;
  phase:
    "prepared" | "files-ready" | "committed" | "done" | "rolled-back" | "error";
  copied?: boolean;
  error?: string;
  sourceParent: string;
};
export const folderSlug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "tab";
export function uniqueFolder(base: string) {
  let next = base;
  for (let n = 2; existsSync(next); n++) next = `${base}-${n}`;
  return next;
}

/** Walk without following links. A junction must never redirect a recursive move. */
async function inventory(root: string, hashes: boolean, flush = false) {
  const files = new Map<string, string>();
  async function visit(path: string) {
    const st = await lstat(path);
    if (st.isSymbolicLink())
      throw new Error(
        "This tab's folder contains a link or junction. Move its linked files separately first.",
      );
    const rel = relative(root, path);
    if (st.isDirectory()) {
      files.set(rel, "directory");
      for (const name of await readdir(path)) await visit(join(path, name));
      if (flush && process.platform !== "win32") {
        const directory = await open(path, "r");
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      }
    } else if (st.isFile()) {
      if (hashes) {
        const hash = createHash("sha256");
        for await (const chunk of createReadStream(path)) hash.update(chunk);
        files.set(rel, hash.digest("hex"));
        if (flush) {
          // FlushFileBuffers on Windows needs a writable handle. A copied
          // read-only file can temporarily gain owner-write in staging only.
          let writable = false;
          if (!(st.mode & 0o200)) {
            await chmod(path, st.mode | 0o200);
            writable = true;
          }
          try {
            const file = await open(path, "r+");
            try {
              await file.sync();
            } finally {
              await file.close();
            }
          } finally {
            if (writable) await chmod(path, st.mode);
          }
        }
      } else files.set(rel, String(st.size));
    } else
      throw new Error(
        "This folder contains a special file that cannot be migrated safely",
      );
  }
  await visit(root);
  return files;
}

export async function planFiles(
  dir: string,
  from: Project,
  to: Project,
  session: Session,
) {
  let owned = session.workspaceFolder;
  // Older scratch tabs predate workspaceFolder. Recover only their direct child.
  if (
    !owned &&
    from.scratch &&
    within(resolve(from.root), resolve(session.cwd)) &&
    resolve(session.cwd) !== resolve(from.root)
  ) {
    owned = join(from.root, relative(from.root, session.cwd).split(/[\\/]/)[0]);
  }
  if (!owned) return undefined;
  const source = resolve(owned),
    root = resolve(from.root);
  if (source === root || !within(root, source))
    throw new Error("The tab's owned folder is outside its workspace");
  if (
    from.scratch &&
    !within(realpathSync(join(dir, "scratch")), realpathSync(root))
  )
    throw new Error(
      "Scratchpad storage is outside TermSanity's scratch folder",
    );
  if (
    lstatSync(source).isSymbolicLink() ||
    !within(realpathSync(root), realpathSync(source))
  )
    throw new Error("The tab folder resolves outside its workspace");
  const targetRoot = realpathSync(to.root);
  if (within(realpathSync(source), targetRoot))
    throw new Error("A tab cannot move inside its own working folder");
  await inventory(source, false);
  const destination = uniqueFolder(join(targetRoot, basename(source)));
  const moveId = randomUUID();
  return {
    id: moveId,
    sessionId: session.id,
    projectId: to.id,
    fromProject: from.id,
    source,
    destination,
    sourceParent: realpathSync(dirname(source)),
    staging: join(targetRoot, ".termsanity-move-" + moveId),
    phase: "prepared",
  } satisfies FileMove;
}

function checkDestination(move: FileMove) {
  if (
    !isAbsolute(move.source) ||
    !isAbsolute(move.destination) ||
    move.source === move.destination ||
    dirname(move.staging) !== dirname(move.destination) ||
    basename(move.staging) !== ".termsanity-move-" + move.id ||
    realpathSync(dirname(move.source)) !== move.sourceParent ||
    resolve(
      realpathSync(dirname(move.destination)),
      basename(move.destination),
    ) !== move.destination
  )
    throw new Error("Migration paths changed; retained files for review");
}

export async function stageFiles(
  store: Store,
  move: FileMove,
  strategy: "auto" | "copy" = "auto",
) {
  checkDestination(move);
  if (existsSync(move.destination) || existsSync(move.staging))
    throw new Error("The destination folder already exists");
  store.put("workspace-move", move); // durable before the first filesystem change
  try {
    if (strategy === "copy")
      throw Object.assign(new Error("Use verified copy"), { code: "EXDEV" });
    await rename(move.source, move.destination);
  } catch (e: any) {
    if (e.code !== "EXDEV") throw e;
    // Both originals remain until the verified copy and DB commit complete.
    move.copied = true;
    store.put("workspace-move", move);
    await cp(move.source, move.staging, {
      recursive: true,
      errorOnExist: true,
      force: false,
      preserveTimestamps: true,
    });
    const before = await inventory(move.source, true),
      after = await inventory(move.staging, true, true);
    if (
      before.size !== after.size ||
      [...before].some(([p, hash]) => after.get(p) !== hash)
    )
      throw new Error("Copied files did not verify; original files retained");
    await rename(move.staging, move.destination);
  }
  move.phase = "files-ready";
  store.put("workspace-move", move);
}

export async function finishFiles(
  store: Store,
  move: FileMove,
  commit: boolean,
) {
  checkDestination(move);
  if (commit) {
    if (move.copied && existsSync(move.source)) {
      // Recheck before recursive deletion. Preserve changed originals for review.
      const before = await inventory(move.source, true),
        after = await inventory(move.destination, true, true);
      if (
        before.size !== after.size ||
        [...before].some(([p, h]) => after.get(p) !== h)
      )
        throw new Error(
          "Original files changed during migration; retained the source copy",
        );
      await rm(move.source, { recursive: true });
    }
    move.phase = "done";
  } else {
    if (existsSync(move.destination)) {
      if (!existsSync(move.source) && !move.copied)
        await rename(move.destination, move.source);
      else if (move.copied) {
        if (!existsSync(move.source))
          throw new Error(
            "Original folder is missing; retained the destination copy for review",
          );
        await inventory(move.destination, false);
        await rm(move.destination, { recursive: true });
      } else
        throw new Error(
          "Both migration folders exist; retained both for review",
        );
    }
    if (move.copied && existsSync(move.staging)) {
      if (!existsSync(move.source))
        throw new Error(
          "Original folder is missing; retained staged files for review",
        );
      await inventory(move.staging, false);
      await rm(move.staging, { recursive: true });
    }
    move.phase = "rolled-back";
  }
  store.put("workspace-move", move);
}

export async function recoverFileMoves(store: Store) {
  for (const move of store.all<FileMove>("workspace-move")) {
    if (["done", "rolled-back", "error"].includes(move.phase)) continue;
    try {
      await finishFiles(store, move, move.phase === "committed");
    } catch (e: any) {
      store.put("workspace-move", {
        ...move,
        phase: "error",
        error: e.message,
      });
      store.event(move.projectId, "tab.moveRecovery", e.message, "service");
      if (move.sessionId) {
        const session = store
          .all<Session>("session")
          .find((s) => s.id === move.sessionId);
        if (session)
          store.put("session", {
            ...session,
            moveNotice: `File move needs review: ${e.message}. Source: ${move.source}. Destination: ${move.destination}. Both locations are retained for review.`,
          });
      }
    }
  }
}
