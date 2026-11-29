import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir, writeFile, readFile, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { toolingService, until } from "./tooling-helper.mjs";
const area = resolve(".test-data", "freebuff-resume-" + randomUUID());
await mkdir(area, { recursive: true });
await build({
  entryPoints: ["service/freebuff-history.ts"],
  outfile: join(area, "api.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(join(area, "api.mjs")));
const older = "2026-11-20T12-00-00.123Z",
  newer = "2026-11-29T12-00-00.456Z";
async function save(home, cwd, id, text) {
  const dir = join(home, "projects", basename(cwd), "chats", id);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "run-state.json"),
    JSON.stringify({
      sessionState: { saved: true },
      traceSessionId: randomUUID(),
    }),
  );
  await writeFile(
    join(dir, "chat-messages.json"),
    JSON.stringify([
      { variant: "user", content: text },
      { variant: "assistant", content: "Saved answer " + text },
    ]),
  );
  const st = await stat(join(dir, "chat-messages.json"));
  await writeFile(
    join(dir, "chat-meta.json"),
    JSON.stringify({
      firstPrompt: text,
      messageCount: 2,
      messagesSize: st.size,
      messagesMtimeMs: st.mtimeMs,
    }),
  );
  return dir;
}
test("Freebuff browser and exact preflight preserve IDs, reject missing/damaged/active chats and never substitute a recent one", async (t) => {
  const home = join(area, "config"),
    cwd = join(area, "project");
  await mkdir(cwd);
  const before = process.env.FREEBUFF_CONFIG_DIR;
  process.env.FREEBUFF_CONFIG_DIR = home;
  t.after(() => {
    if (before === undefined) delete process.env.FREEBUFF_CONFIG_DIR;
    else process.env.FREEBUFF_CONFIG_DIR = before;
  });
  const dir = await save(home, cwd, older, "Original task"),
    decoy = await save(home, cwd, newer, "Other task");
  assert.equal(api.freebuffConversations(cwd).items.length, 2);
  assert.equal(
    api.verifyFreebuffResume(cwd, older).conversation.nativeId,
    older,
  );
  assert.match(
    api.freebuffPreview(cwd, older).messages[0].text,
    /Original task/,
  );
  assert.throws(
    () => api.verifyFreebuffResume(cwd, "missing"),
    /different or fresh chat was not opened/,
  );
  assert.throws(() => api.verifyFreebuffResume(cwd, "../escape"), /Invalid/);
  await writeFile(join(decoy, "run-state.json"), "\0\0");
  assert.equal(api.freebuffPreview(cwd, newer).conversation.resumable, false);
  assert.throws(
    () => api.verifyFreebuffResume(cwd, newer),
    /incomplete or unreadable/,
  );
  await writeFile(
    join(dir, "log.jsonl"),
    JSON.stringify({ pid: process.pid, timestamp: new Date().toISOString() }) +
      "\n",
  );
  await writeFile(
    join(home, `freebuff-live-${process.pid}.json`),
    JSON.stringify({ ownerPid: process.pid }),
  );
  assert.throws(() => api.verifyFreebuffResume(cwd, older), /still open/);
});
test("Freebuff identity follows only its captured process, including explicit resume from an empty startup log and a later new chat", async () => {
  const home = join(area, "tracker-config"),
    cwd = join(area, "tracked-project");
  await mkdir(cwd);
  const previous = process.env.FREEBUFF_CONFIG_DIR;
  process.env.FREEBUFF_CONFIG_DIR = home;
  try {
    await save(home, cwd, older, "Exact older chat");
    const next = await save(home, cwd, newer, "New chat"),
      startupId = "2026-11-29T11-59-59.111Z";
    const startup = join(home, "projects", basename(cwd), "chats", startupId);
    await mkdir(startup, { recursive: true });
    const owner = join(home, "owner.json"),
      at = Date.now();
    await writeFile(
      owner,
      JSON.stringify({ epoch: "owned", pid: process.pid, startedAt: at }),
    );
    await writeFile(
      join(startup, "log.jsonl"),
      JSON.stringify({
        pid: process.pid,
        timestamp: at,
        msg: "Loaded chat state from chat directory",
        data: { chatId: older },
      }) + "\n",
    );
    await writeFile(
      join(next, "log.jsonl"),
      JSON.stringify({
        pid: process.pid + 100,
        timestamp: at + 100,
        msg: "Other process",
      }) + "\n",
    );
    const read = api.freebuffIdentityTracker(cwd, owner, "owned");
    assert.equal(read(), older);
    await writeFile(
      join(next, "log.jsonl"),
      JSON.stringify({
        pid: process.pid,
        timestamp: at + 200,
        msg: "New chat checkpoint",
      }) + "\n",
    );
    assert.equal(read(), newer);
    assert.equal(api.freebuffIdentityTracker(cwd, owner, "stale")(), undefined);
  } finally {
    if (previous === undefined) delete process.env.FREEBUFF_CONFIG_DIR;
    else process.env.FREEBUFF_CONFIG_DIR = previous;
  }
});
test("Freebuff recovery RPCs list, preview and select an exact chat without launching a process or changing neighboring terminals", async (t) => {
  const home = join(area, "rpc-config"),
    cwd = join(area, "rpc-project");
  await mkdir(cwd);
  await save(home, cwd, older, "Resume me exactly");
  const s = await toolingService(t, "freebuff-resume-rpc", undefined, {
    FREEBUFF_CONFIG_DIR: home,
  });
  const p = await s.rpc("project.create", {
    name: "Freebuff history",
    root: cwd,
  });
  const session = await s.rpc("session.create", {
    projectId: p.id,
    title: "Stopped Freebuff",
    cwd,
    executable: process.execPath,
    args: [],
    provider: "freebuff",
    adapter: "cli",
  });
  const neighbor = await s.rpc("session.create", {
    projectId: p.id,
    title: "Neighbor",
    cwd,
    executable: process.execPath,
    args: [],
  });
  const details = await s.rpc("session.resolveResume", {
    provider: "freebuff",
    input: `freebuff --continue ${older}`,
    cwd,
  });
  assert.equal(details.title, "Resume me exactly");
  const history = await s.rpc("session.conversations", {
    id: session.id,
    scope: "folder",
  });
  assert.equal(history.found[0].nativeId, older);
  assert.match(
    (
      await s.rpc("session.conversationPreview", {
        id: session.id,
        nativeId: older,
      })
    ).messages[1].text,
    /Saved answer/,
  );
  await s.rpc("session.selectConversation", {
    id: session.id,
    nativeId: older,
  });
  await assert.rejects(
    s.rpc("session.launchAgent", {
      id: session.id,
      intent: "resume",
      nativeId: "not-saved",
    }),
    /different or fresh/,
  );
  const snapshot = await s.rpc("snapshot"),
    saved = snapshot.sessions.find((v) => v.id === session.id);
  assert.equal(saved.conversation.nativeId, older);
  assert.equal(saved.state, "stopped");
  assert.equal(
    snapshot.sessions.find((v) => v.id === neighbor.id).state,
    "stopped",
  );
});

test("a retained shell with a verified Freebuff owner record keeps tracking chat changes without restarting its terminal", async (t) => {
  const home = join(area, "legacy-config"),
    cwd = join(area, "legacy-project");
  await mkdir(cwd);
  const olderPath = await save(home, cwd, older, "First shell chat");
  const newerPath = await save(home, cwd, newer, "Later shell chat");
  const s = await toolingService(t, "freebuff-legacy-shell", undefined, {
    FREEBUFF_CONFIG_DIR: home,
  });
  const project = await s.rpc("project.create", {
    name: "Retained shell",
    root: cwd,
  });
  const session = await s.rpc("session.create", {
    projectId: project.id,
    title: "Manual Freebuff shell",
    provider: "freebuff",
    adapter: "cli",
    cwd,
    executable: process.execPath,
    args: ["-e", "setInterval(()=>{},1000)"],
  });
  await s.rpc("session.start", { id: session.id });
  const hostFile = join(s.dir, "hosts", session.id + ".json");
  const cfg = JSON.parse(await readFile(hostFile, "utf8"));
  assert.equal(cfg.launch, undefined, "the provider was entered from a shell");
  assert.equal(
    cfg.identityVersion,
    1,
    "this host does not poll Freebuff identities itself",
  );
  const pidBefore = (await s.rpc("snapshot")).sessions.find(
    (v) => v.id === session.id,
  ).pid;
  const startedAt = Date.parse(cfg.startedAt);
  await writeFile(
    join(olderPath, "log.jsonl"),
    JSON.stringify({
      pid: cfg.childPid,
      timestamp: Date.now(),
      msg: "Saved first chat",
    }) + "\n",
  );
  await writeFile(
    hostFile + ".freebuff-process.json",
    JSON.stringify({ pid: cfg.childPid, epoch: cfg.epoch, startedAt }),
  );
  const current = async () =>
    (await s.rpc("snapshot")).sessions.find((v) => v.id === session.id);
  await until(
    async () => (await current()).conversation?.nativeId === older,
    8000,
  );
  await writeFile(
    join(newerPath, "log.jsonl"),
    JSON.stringify({
      pid: cfg.childPid,
      timestamp: Date.now(),
      msg: "Saved new chat",
    }) + "\n",
  );
  await until(
    async () => (await current()).conversation?.nativeId === newer,
    8000,
  );
  assert.equal((await current()).pid, pidBefore);
  assert.equal((await current()).state, "running");
  const journal = await readFile(hostFile + ".conversations.jsonl", "utf8");
  assert.ok(journal.includes(older));
  assert.ok(journal.includes(newer));
});
