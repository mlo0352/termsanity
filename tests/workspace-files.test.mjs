import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, symlink, rename } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const area = resolve(".test-data", "migration-files-" + randomUUID());
await mkdir(area, { recursive: true });
const entry = join(area, "files.mjs");
await build({
  stdin: {
    contents:
      'export * from "./service/workspace-files.ts"; export { Store } from "./service/storage.ts";',
    resolveDir: process.cwd(),
  },
  outfile: entry,
  bundle: true,
  platform: "node",
  format: "esm",
});
const { Store, planFiles, stageFiles, finishFiles, recoverFileMoves } =
  await import(pathToFileURL(entry));
async function fixture(t) {
  const dir = join(area, randomUUID());
  const root = join(dir, "scratch", "workspace"),
    source = join(root, "tab"),
    target = join(dir, "project");
  await mkdir(source, { recursive: true });
  await mkdir(target);
  await writeFile(join(source, "important.txt"), "original work");
  const store = new Store(dir);
  t.after(() => store.db.close());
  const from = { id: randomUUID(), root, scratch: true },
    to = { id: randomUUID(), root: target };
  const session = { cwd: source, workspaceFolder: source };
  return { dir, root, source, target, store, from, to, session };
}
test("interrupted same-volume migration rolls back before hosts attach; committed migration stays moved", async (t) => {
  const f = await fixture(t);
  const move = await planFiles(f.dir, f.from, f.to, f.session);
  await stageFiles(f.store, move);
  assert.equal(existsSync(f.source), false);
  await recoverFileMoves(f.store);
  assert.equal(
    await readFile(join(f.source, "important.txt"), "utf8"),
    "original work",
  );
  assert.equal(existsSync(move.destination), false);
  const again = await planFiles(f.dir, f.from, f.to, f.session);
  await stageFiles(f.store, again);
  f.store.put("workspace-move", { ...again, phase: "committed" });
  await recoverFileMoves(f.store);
  assert.equal(existsSync(f.source), false);
  assert.equal(
    await readFile(join(again.destination, "important.txt"), "utf8"),
    "original work",
  );
  await recoverFileMoves(f.store); // idempotent on repeated restarts
});
test("cross-volume copy verifies before commit, rolls back without deleting originals, and retains changed originals", async (t) => {
  const f = await fixture(t);
  const move = await planFiles(f.dir, f.from, f.to, f.session);
  await stageFiles(f.store, move, "copy");
  assert.equal(existsSync(f.source), true);
  await recoverFileMoves(f.store);
  assert.equal(existsSync(move.destination), false);
  assert.equal(
    await readFile(join(f.source, "important.txt"), "utf8"),
    "original work",
  );
  const again = await planFiles(f.dir, f.from, f.to, f.session);
  await stageFiles(f.store, again, "copy");
  again.phase = "committed";
  f.store.put("workspace-move", again);
  await writeFile(join(f.source, "important.txt"), "changed after copying");
  await assert.rejects(
    finishFiles(f.store, again, true),
    /changed during migration/,
  );
  assert.equal(
    await readFile(join(f.source, "important.txt"), "utf8"),
    "changed after copying",
  );
  assert.equal(
    await readFile(join(again.destination, "important.txt"), "utf8"),
    "original work",
  );
});
test("migration rejects outside folders, self-nesting destinations and escaping junctions", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    planFiles(f.dir, f.from, f.to, { ...f.session, workspaceFolder: f.target }),
    /outside/,
  );
  await assert.rejects(
    planFiles(f.dir, f.from, { ...f.to, root: f.source }, f.session),
    /inside its own/,
  );
  await symlink(
    f.target,
    join(f.source, "escape"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await assert.rejects(
    planFiles(f.dir, f.from, f.to, f.session),
    /link or junction/,
  );
  assert.equal(existsSync(f.target), true);
});

test("recovery never removes a destination copy when the original folder has gone missing", async (t) => {
  const f = await fixture(t);
  const move = await planFiles(f.dir, f.from, f.to, f.session);
  await stageFiles(f.store, move, "copy");
  await rename(f.source, join(f.root, "retained-original"));
  await recoverFileMoves(f.store);
  assert.equal(f.store.get("workspace-move", move.id).phase, "error");
  assert.equal(
    await readFile(join(move.destination, "important.txt"), "utf8"),
    "original work",
  );
});
