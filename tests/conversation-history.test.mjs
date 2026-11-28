import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import {
  mkdir,
  readFile,
  writeFile,
  appendFile,
  rmdir,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import xterm from "@xterm/headless";
import journal from "../service/identity-journal.cjs";
import { toolingService, until } from "./tooling-helper.mjs";
const area = resolve(".test-data", "conversation-history-" + randomUUID());
await mkdir(area, { recursive: true });
await build({
  entryPoints: ["service/codex-identity.ts", "service/native-conversations.ts"],
  outdir: area,
  bundle: true,
  platform: "node",
  format: "esm",
  outExtension: { ".js": ".mjs" },
});
const { codexFooterId } = await import(
  pathToFileURL(join(area, "codex-identity.mjs"))
);
const { nativeConversations } = await import(
  pathToFileURL(join(area, "native-conversations.mjs"))
);

test("only the managed footer below the live composer captures a full ID, never a transcript UUID", async () => {
  const screen = new xterm.Terminal({
    cols: 100,
    rows: 30,
    allowProposedApi: true,
  });
  const id = randomUUID(),
    other = randomUUID();
  await new Promise((r) =>
    screen.write(
      `\x1b[2J\x1b[2;1H${other} · transcript\x1b[5;1H› Ask Codex to do anything\x1b[7;1H${id} · model high · folder\x1b[5;3H`,
      r,
    ),
  );
  assert.equal(codexFooterId(screen), id);
  await new Promise((r) => screen.write("\x1b[7;1H\x1b[2K\x1b[5;3H", r));
  assert.equal(codexFooterId(screen), undefined);
  await new Promise((r) =>
    screen.write(`\x1b[7;1H${id.slice(0, 30)}…\x1b[5;3H`, r),
  );
  assert.equal(codexFooterId(screen), undefined);
  screen.dispose();
});

test("a hook journals identity before IPC; partial rows and duplicate hook reports do not lose earlier chats", async () => {
  const host = join(area, "hook.json"),
    epoch = randomUUID(),
    first = randomUUID(),
    second = randomUUID();
  await writeFile(host, JSON.stringify({ token: "fixture", port: 1, epoch }));
  const child = spawn(
    process.execPath,
    [
      "runtime/cli-hook.cjs",
      "--provider",
      "codex-lifecycle",
      "--host",
      host,
      "--epoch",
      epoch,
    ],
    { windowsHide: true, stdio: ["pipe", "ignore", "ignore"] },
  );
  child.stdin.end(
    JSON.stringify({
      hook_event_name: "SessionStart",
      session_id: first,
      source: "startup",
      cwd: area,
    }),
  );
  await new Promise((r, reject) => {
    child.once("exit", r);
    child.once("error", reject);
  });
  assert.equal(journal.read(host)[0].nativeId, first);
  journal.append(host, {
    epoch,
    nativeId: second,
    provider: "codex",
    source: "footer",
  });
  journal.append(host, {
    epoch,
    nativeId: second,
    provider: "codex",
    source: "hook",
  });
  await appendFile(journal.fileFor(host), '{"partial":');
  assert.deepEqual(
    journal.read(host).map((r) => r.nativeId),
    [first, second],
  );
  const third = randomUUID();
  journal.append(host, { epoch, nativeId: third, provider: "codex" });
  assert.deepEqual(
    journal.read(host).map((r) => r.nativeId),
    [first, second, third],
  );
});

test("native folder search is only a choice list, supports extended Windows paths and parameterized searches", async () => {
  const home = join(area, "native");
  await mkdir(home);
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  db.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,title TEXT,first_user_message TEXT,updated_at INTEGER)",
  );
  const id = randomUUID();
  db.prepare("INSERT INTO threads VALUES(?,?,?,?,?)").run(
    id,
    process.platform === "win32" ? "\\\\?\\" + area : area,
    "An actual conversation",
    "A distinctive first message",
    123,
  );
  db.close();
  assert.equal(nativeConversations(home, { cwd: area }).items[0].nativeId, id);
  assert.equal(
    nativeConversations(home, { query: "distinctive" }).items[0].nativeId,
    id,
  );
  assert.equal(
    nativeConversations(home, { query: "%' OR 1=1--" }).items.length,
    0,
  );
});

test(
  "two chats survive a dead host/controller, stale epochs cannot become current, and legacy chats are selected without guessing",
  { timeout: 40000 },
  async (t) => {
    const home = join(area, "rpc-native");
    await mkdir(home);
    const native = new DatabaseSync(join(home, "state_5.sqlite"));
    native.exec(
      "CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,title TEXT,first_user_message TEXT,updated_at INTEGER)",
    );
    const previousHome = process.env.CODEX_HOME;
    process.env.CODEX_HOME = home;
    let s;
    try {
      s = await toolingService(t, "conversation-rpc");
    } finally {
      if (previousHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previousHome;
    }
    const p = (await s.rpc("snapshot")).projects[0];
    const session = await s.rpc("session.create", {
      projectId: p.id,
      title: "Old host",
      provider: "codex",
      cwd: p.root,
      executable: process.execPath,
    });
    const first = randomUUID(),
      second = randomUUID(),
      stale = randomUUID(),
      candidate = randomUUID(),
      epoch = randomUUID();
    for (const id of [first, second, stale, candidate])
      native
        .prepare("INSERT INTO threads VALUES(?,?,?,?,?)")
        .run(
          id,
          session.cwd,
          id === candidate ? "Recover this older chat" : "Recorded",
          "First message: " + id,
          Date.now() / 1000,
        );
    native.close();
    const host = join(s.dir, "hosts", session.id + ".json");
    await writeFile(host, JSON.stringify({ epoch, state: "exited" }));
    journal.append(host, {
      epoch,
      nativeId: first,
      provider: "codex",
      source: "footer",
    });
    journal.append(host, {
      epoch,
      nativeId: second,
      provider: "codex",
      source: "clear",
    });
    journal.append(host, {
      epoch: randomUUID(),
      nativeId: stale,
      provider: "codex",
      source: "hook",
    });
    assert.equal(
      (await s.rpc("session.recoverIdentity", { id: session.id })).nativeId,
      second,
    );
    let list = await s.rpc("session.conversations", { id: session.id });
    assert.equal(list.current, second);
    assert.equal(list.recorded.length, 3);
    list = await s.rpc("session.conversations", {
      id: session.id,
      scope: "folder",
    });
    assert.ok(list.found.some((r) => r.nativeId === candidate));
    assert.equal(
      list.current,
      second,
      "finding a recent folder match must not attach it",
    );
    await s.rpc("session.selectConversation", {
      id: session.id,
      nativeId: candidate,
    });
    assert.equal(
      (await s.rpc("snapshot")).agents.find((a) => a.id === session.agentId)
        .nativeSessionId,
      candidate,
    );
    const ended = once(s.child, "exit");
    s.child.kill();
    await ended;
    const oldHome = process.env.CODEX_HOME;
    process.env.CODEX_HOME = home;
    let restarted;
    try {
      restarted = await toolingService(t, "conversation-rpc", s.dir);
    } finally {
      if (oldHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = oldHome;
    }
    list = await restarted.rpc("session.conversations", { id: session.id });
    assert.ok(list.recorded.some((r) => r.nativeId === first));
    assert.ok(list.recorded.some((r) => r.nativeId === second));
    assert.ok(list.recorded.some((r) => r.nativeId === candidate));
    assert.equal(
      list.current,
      candidate,
      "old journal observations must not undo an explicit chat selection after restart",
    );
  },
);

test(
  "an identity journal failure warns and retries without killing the CLI",
  { timeout: 30000 },
  async (t) => {
    const s = await toolingService(t, "identity-storage");
    const project = (await s.rpc("snapshot")).projects[0];
    const session = await s.rpc("session.create", {
      projectId: project.id,
      title: "Storage fixture",
      provider: "generic",
      cwd: project.root,
      executable: process.execPath,
      args: ["-e", "setInterval(()=>{},1000)"],
    });
    await s.rpc("session.launchAgent", { id: session.id });
    const live = await until(async () => {
      const row = (await s.rpc("snapshot")).sessions.find(
        (x) => x.id === session.id,
      );
      return row?.pid ? row : undefined;
    });
    const hostFile = join(s.dir, "hosts", session.id + ".json");
    const cfg = JSON.parse(await readFile(hostFile, "utf8"));
    await mkdir(journal.fileFor(hostFile));
    const nativeId = randomUUID();
    const result = await fetch(`http://127.0.0.1:${cfg.port}/hook`, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + cfg.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        epoch: cfg.epoch,
        kind: "session",
        sessionId: nativeId,
        eventId: randomUUID(),
      }),
    });
    assert.equal(result.status, 200);
    await until(
      async () =>
        (await s.rpc("snapshot")).sessions.find((x) => x.id === session.id)
          ?.identityWarning,
    );
    assert.equal(
      (await s.rpc("snapshot")).sessions.find((x) => x.id === session.id).pid,
      live.pid,
    );
    await rmdir(journal.fileFor(hostFile));
    await until(
      async () =>
        !(await s.rpc("snapshot")).sessions.find((x) => x.id === session.id)
          ?.identityWarning,
    );
    assert.equal(journal.read(hostFile)[0].nativeId, nativeId);
  },
);

test(
  "switching chats retains both IDs and holds old prompts until explicit review",
  { timeout: 30000 },
  async (t) => {
    const s = await toolingService(t, "conversation-switch");
    const project = (await s.rpc("snapshot")).projects[0];
    const session = await s.rpc("session.create", {
      projectId: project.id,
      title: "Chat switch fixture",
      provider: "generic",
      cwd: project.root,
      executable: process.execPath,
      args: ["-e", "setInterval(()=>{},1000)"],
    });
    await s.rpc("session.launchAgent", { id: session.id });
    await until(
      async () =>
        (await s.rpc("snapshot")).sessions.find((x) => x.id === session.id)
          ?.pid,
    );
    const cfg = JSON.parse(
      await readFile(join(s.dir, "hosts", session.id + ".json"), "utf8"),
    );
    async function hook(kind, nativeId) {
      const response = await fetch(`http://127.0.0.1:${cfg.port}/hook`, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + cfg.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          epoch: cfg.epoch,
          kind,
          sessionId: nativeId,
          eventId: randomUUID(),
        }),
      });
      assert.equal(response.status, 200);
      await until(async () =>
        (
          await s.rpc("session.conversations", { id: session.id })
        ).recorded.some((r) => r.nativeId === nativeId),
      );
    }
    const first = randomUUID(),
      second = randomUUID();
    await hook("session", first);
    const prompt = await s.rpc("outbox.add", {
      sessionId: session.id,
      text: "For the original chat only",
    });
    const task = await s.rpc("task.create", {
      projectId: project.id,
      assigneeId: session.agentId,
      instructions: "For the original chat",
      idempotencyKey: randomUUID(),
    });
    await hook("session", second);
    await hook("complete", first); // A late old-thread event must never retarget the tab.
    const list = await s.rpc("session.conversations", { id: session.id });
    assert.equal(list.current, second);
    assert.deepEqual(
      new Set(list.recorded.map((r) => r.nativeId)),
      new Set([first, second]),
    );
    let snap = await s.rpc("snapshot");
    assert.equal(
      snap.outbox.find((p) => p.id === prompt.id).status,
      "interrupted",
    );
    await assert.rejects(
      s.rpc("outbox.send", { id: prompt.id }),
      /another conversation/,
    );
    assert.equal(
      snap.deliveries.find((d) => d.id === task.deliveryId).conversationId,
      first,
    );
    await s.rpc("agent.mode", { id: session.agentId, mode: "orchestrated" });
    await until(
      async () =>
        (await s.rpc("snapshot")).deliveries.find(
          (d) => d.id === task.deliveryId,
        )?.status === "uncertain",
    );
    const retry = await s.rpc("delivery.retry", { id: task.deliveryId });
    assert.equal(retry.conversationId, second);
    const requeued = await s.rpc("outbox.requeue", { id: prompt.id });
    assert.equal(requeued.conversationId, second);
  },
);
