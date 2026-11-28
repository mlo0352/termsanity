import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import WebSocket from "ws";
import { toolingService, until, delay } from "./tooling-helper.mjs";

test("duplicate and fractional cell sizes do not cause additional real PTY resizes or history replay", async (t) => {
  const s = await toolingService(t, "terminal-resize");
  const project = (await s.rpc("snapshot")).projects[0];
  const log = join(s.dir, "resizes.jsonl");
  const session = await s.rpc("session.create", {
    projectId: project.id,
    title: "Resize fixture",
    cwd: s.dir,
    executable: process.execPath,
    args: [resolve("tests/fixtures/resize-terminal.cjs"), log],
  });
  await s.rpc("session.start", { id: session.id });
  const running = await until(async () => {
    const r = (await s.rpc("snapshot")).sessions.find(
      (x) => x.id === session.id,
    );
    return r.state === "running" && r.pid && r;
  });
  const messages = [];
  const ws = new WebSocket(`ws://127.0.0.1:${s.creds.port}`);
  t.after(() => ws.close());
  ws.on("message", (raw) => messages.push(JSON.parse(raw.toString())));
  await new Promise((r) => ws.once("open", r));
  ws.send(JSON.stringify({ type: "auth", token: s.creds.token }));
  await until(() => messages.some((m) => m.type === "ready"));
  ws.send(JSON.stringify({ type: "subscribe", id: session.id }));
  await until(() => messages.some((m) => m.type === "replay"));
  if (process.platform === "win32")
    assert.equal(
      messages.find((m) => m.type === "replay").windowsPty.backend,
      "conpty",
    );
  const rows = async () =>
    (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((x) => JSON.parse(x));
  const resize = (cols, rows) =>
    ws.send(JSON.stringify({ type: "resize", id: session.id, cols, rows }));
  await delay(250);
  resize(120, 40);
  await until(async () =>
    (await rows()).some((r) => r.cols === 120 && r.rows === 40),
  );
  const firstCount = (await rows()).length;
  for (let i = 0; i < 10; i++) resize(120, 40);
  resize(120.9, 40.9);
  resize(null, 40);
  await delay(350);
  assert.equal((await rows()).length, firstCount);
  resize(121, 41);
  await until(async () =>
    (await rows()).some((r) => r.cols === 121 && r.rows === 41),
  );
  assert.equal((await rows()).length, firstCount + 1);
  const other = new WebSocket(`ws://127.0.0.1:${s.creds.port}`);
  t.after(() => other.close());
  const otherMessages = [];
  other.on("message", (raw) => otherMessages.push(JSON.parse(raw.toString())));
  await new Promise((r) => other.once("open", r));
  other.send(JSON.stringify({ type: "auth", token: s.creds.token }));
  await until(() => otherMessages.some((m) => m.type === "ready"));
  other.send(
    JSON.stringify({ type: "resize", id: session.id, cols: 90, rows: 32 }),
  );
  await until(async () => (await rows()).at(-1).cols === 90);
  // Re-focusing the original view restores its cells without another resize
  // message from that view; its local xterm dimensions did not change.
  ws.send(JSON.stringify({ type: "claim", id: session.id }));
  await until(async () => (await rows()).at(-1).cols === 121);
  const restoredCount = (await rows()).length;
  ws.send(JSON.stringify({ type: "claim", id: session.id }));
  await delay(250);
  assert.equal((await rows()).length, restoredCount);
  assert.equal(messages.filter((m) => m.type === "replay").length, 1);
  assert.equal(
    (await s.rpc("snapshot")).sessions.find((x) => x.id === session.id).pid,
    running.pid,
  );
});
