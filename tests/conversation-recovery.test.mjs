import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { randomUUID } from "node:crypto";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { toolingService } from "./tooling-helper.mjs";
const area = resolve(".test-data", "footer-" + randomUUID());
await mkdir(area, { recursive: true });
const module = join(area, "recovery.mjs");
await build({
  entryPoints: ["service/conversation-recovery.ts"],
  outfile: module,
  bundle: true,
  platform: "node",
  format: "esm",
});
const { codexExitId, verifyCodexExitId } = await import(pathToFileURL(module));
const footer = (id) =>
  `Token usage: total=100\r\nTo continue this session, run:\r\n  \x1b[32mcodex resume ${id}\x1b[0m\r\nOr run codex resume and select Review project.\r\n`;
test("only a complete final Codex footer identifies a chat; exact native history and folder must agree", async () => {
  const id = randomUUID(),
    home = join(area, "home"),
    root = join(area, "project");
  await mkdir(home);
  await mkdir(root);
  assert.equal(codexExitId(footer(id)), id);
  assert.equal(codexExitId("Please use codex resume " + id), undefined);
  assert.equal(
    codexExitId(footer(id) + "\nStarting another chat\n"),
    undefined,
  );
  assert.equal(codexExitId(footer("bad-id")), undefined);
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  db.exec("CREATE TABLE threads(id TEXT,cwd TEXT)");
  db.prepare("INSERT INTO threads VALUES(?,?)").run(
    id,
    process.platform === "win32" ? "\\\\?\\" + root : root,
  );
  db.close();
  assert.equal(verifyCodexExitId(home, id, root), true);
  assert.equal(verifyCodexExitId(home, randomUUID(), root), false);
  assert.equal(verifyCodexExitId(home, id, area), false);
});
test("legacy and current stopped hosts recover exact identity without launching; stale epochs and previous-run output are rejected", async (t) => {
  const home = join(area, "rpc-home");
  await mkdir(home);
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  db.exec("CREATE TABLE threads(id TEXT,cwd TEXT)");
  const old = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  let s;
  try {
    s = await toolingService(t, "footer-rpc");
  } finally {
    if (old === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = old;
  }
  const p = (await s.rpc("snapshot")).projects[0];
  for (const kind of [
    "legacy",
    "current",
    "stale",
    "old-run",
    "wrong-folder",
  ]) {
    const id = randomUUID();
    const session = await s.rpc("session.create", {
      projectId: p.id,
      title: kind,
      provider: "codex",
      cwd: p.root,
      executable: "powershell.exe",
    });
    // A scratch session owns a folder under the project, so the thread has to
    // be recorded against the folder the shell actually uses.
    db.prepare("INSERT INTO threads VALUES(?,?)").run(
      id,
      kind === "wrong-folder" ? area : session.cwd,
    );
    const state = new DatabaseSync(join(s.dir, "workspace.sqlite"));
    const row = JSON.parse(
      state
        .prepare("SELECT json FROM resources WHERE kind='session' AND id=?")
        .get(session.id).json,
    );
    state
      .prepare("UPDATE resources SET json=? WHERE kind='session' AND id=?")
      .run(
        JSON.stringify({
          ...row,
          state: "exited",
          everLaunched: true,
          launch: "codex",
        }),
        session.id,
      );
    state.close();
    const epoch = randomUUID(),
      data = footer(id);
    await writeFile(
      join(s.dir, "hosts", session.id + ".json"),
      JSON.stringify(
        kind === "legacy"
          ? { state: "exited" }
          : { epoch, outputVersion: 2, state: "exited" },
      ),
    );
    await writeFile(
      join(s.dir, "hosts", session.id + ".output.json"),
      JSON.stringify({
        data,
        seq: 1,
        ...(kind === "legacy"
          ? {}
          : {
              epoch: kind === "stale" ? randomUUID() : epoch,
              currentStart: kind === "old-run" ? data.length : 0,
            }),
      }),
    );
    const result = await s.rpc("session.recoverIdentity", { id: session.id });
    const snap = await s.rpc("snapshot"),
      saved = snap.sessions.find((x) => x.id === session.id);
    assert.equal(saved.pid, undefined);
    if (["legacy", "current"].includes(kind)) {
      assert.equal(result.nativeId, id);
      assert.equal(saved.conversation.nativeId, id);
      assert.equal(
        snap.agents.find((a) => a.id === session.agentId).nativeSessionId,
        id,
      );
      assert.equal(
        (await s.rpc("session.recoverIdentity", { id: session.id })).nativeId,
        id,
      );
    } else {
      assert.equal(result.nativeId, undefined);
      assert.equal(saved.conversation, undefined);
    }
  }
  db.close();
});
