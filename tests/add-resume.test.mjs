import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { toolingService } from "./tooling-helper.mjs";
const area = resolve(".test-data", "add-resume-" + randomUUID());
await mkdir(area, { recursive: true });
await build({
  entryPoints: ["src/resume-input.ts", "service/conversation.ts"],
  outdir: area,
  bundle: true,
  platform: "node",
  format: "esm",
  outExtension: { ".js": ".mjs" },
});
const { parseResumeInput } = await import(
  pathToFileURL(join(area, "src/resume-input.mjs"))
);
const { codexDirectoryArgs, exactResumeArgs } = await import(
  pathToFileURL(join(area, "service/conversation.mjs"))
);
test("resume input accepts IDs, quoted command paths and copied output while rejecting ambiguity and executable text", () => {
  const id = randomUUID(),
    other = randomUUID();
  for (const text of [
    id,
    `"${id.toUpperCase()}"`,
    `codex resume ${id}`,
    `PS C:\\work> codex --no-daemon --ask-for-approval never resume ${id}`,
    `& "C:\\Program Files\\Codex\\codex.exe" resume '${id}'`,
    `PS C:\\work> codex --no-daemon\nToken usage: total=627,167\nTo continue this session, run:\n  codex resume ${id}\nOr run codex resume and select Read handoff and test Android.\nPS C:\\work>`,
    `\x1b[32mcodex resume ${id}\x1b[0m`,
    `codex resume ${id}; echo never-execute-this`,
  ])
    assert.deepEqual(parseResumeInput("codex", text), {
      nativeId: id,
      provider: "codex",
    });
  assert.deepEqual(parseResumeInput("codex", `claude --resume ${id}`), {
    nativeId: id,
    provider: "claude",
  });
  assert.deepEqual(parseResumeInput("codex", "opencode --session ses_Exact"), {
    nativeId: "ses_Exact",
    provider: "opencode",
  });
  for (const text of [
    "codex resume --last",
    "codex resume",
    `an unrelated UUID ${id}`,
    `codex resume ${id}extra`,
    `codex resume ${id}\ncodex resume ${other}`,
    "echo start",
    "x".repeat(32001),
  ])
    assert.ok(parseResumeInput("codex", text).error, text.slice(0, 60));
  assert.deepEqual(
    parseResumeInput(
      "freebuff",
      "freebuff --continue 2026-11-29T12-00-00.123Z",
    ),
    { provider: "freebuff", nativeId: "2026-11-29T12-00-00.123Z" },
  );
  assert.ok(parseResumeInput("freebuff", "../other-chat").error);
  assert.deepEqual(parseResumeInput("codex", ""), {});
});
test("resuming uses the selected working folder and strips old prompts, identities and directory overrides", () => {
  const id = randomUUID(),
    old = randomUUID();
  const args = codexDirectoryArgs(
    [
      "--cd",
      "old",
      "-C=older",
      "--no-daemon",
      "-c",
      'model="resume"',
      "resume",
      old,
      "old startup prompt",
    ],
    area,
  );
  assert.deepEqual(exactResumeArgs("codex", args, id), [
    "--cd",
    area,
    "--no-daemon",
    "-c",
    'model="resume"',
    "resume",
    id,
  ]);
});
test("adding a planned resumed agent persists its exact ID and warning, reads metadata without creating a tab, and rejects bad input before mutations", async (t) => {
  const home = join(area, "home");
  await mkdir(home);
  const nativeId = randomUUID();
  const native = new DatabaseSync(join(home, "state_5.sqlite"));
  native.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,title TEXT,first_user_message TEXT,updated_at INTEGER)",
  );
  native
    .prepare("INSERT INTO threads VALUES(?,?,?,?,?)")
    .run(
      nativeId,
      area,
      "Existing conversation",
      "first message",
      Date.now() / 1000,
    );
  native.close();
  const health = new DatabaseSync(join(home, "thread_history_1.sqlite"));
  health.exec("CREATE TABLE thread_turns(thread_id TEXT,status TEXT)");
  health
    .prepare("INSERT INTO thread_turns VALUES(?,?)")
    .run(nativeId, "inProgress");
  health.close();
  const prior = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  let s;
  try {
    s = await toolingService(t, "add-resume");
  } finally {
    if (prior === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prior;
  }
  const snap = await s.rpc("snapshot"),
    project = snap.projects[0];
  const meta = await s.rpc("session.resolveResume", {
    provider: "codex",
    input: `codex resume ${nativeId}`,
  });
  assert.equal(meta.title, "Existing conversation");
  assert.equal(meta.cwd, area);
  assert.equal((await s.rpc("snapshot")).sessions.length, snap.sessions.length);
  const body = {
    projectId: project.id,
    title: "Planned resume",
    provider: "codex",
    cwd: area,
    executable: process.execPath,
    args: [],
    cliAutomation: false,
  };
  for (const resume of [
    "",
    "codex resume --last",
    `claude --resume ${nativeId}`,
    "x".repeat(32001),
  ])
    await assert.rejects(s.rpc("session.create", { ...body, resume }));
  await assert.rejects(
    s.rpc("session.create", { ...body, provider: "generic", resume: nativeId }),
  );
  assert.equal((await s.rpc("snapshot")).sessions.length, snap.sessions.length);
  const saved = await s.rpc("session.create", {
    ...body,
    resume: `Token usage: total=100\nTo continue this session, run:\n  codex resume ${nativeId}\n`,
  });
  assert.equal(saved.state, "stopped");
  assert.equal(saved.pid, undefined);
  assert.equal(saved.resume, undefined);
  assert.equal(saved.conversation.nativeId, nativeId);
  assert.match(saved.recoveryNotice.detail, /no completion record/);
  const stored = await s.rpc("snapshot");
  assert.equal(
    stored.agents.find((a) => a.id === saved.agentId).nativeSessionId,
    nativeId,
  );
  assert.equal(
    (await s.rpc("session.conversations", { id: saved.id })).recorded[0]
      .nativeId,
    nativeId,
  );
  const structured = await s.rpc("session.create", {
    ...body,
    title: "Structured resume",
    adapter: "app-server",
    resume: nativeId,
  });
  assert.equal(
    (await s.rpc("snapshot")).agents.find((a) => a.id === structured.agentId)
      .nativeSessionId,
    nativeId,
  );
});
