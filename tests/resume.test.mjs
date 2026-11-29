import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdir, readFile } from "node:fs/promises";
import { once } from "node:events";
import { toolingService, until } from "./tooling-helper.mjs";
await build({
  entryPoints: ["service/conversation.ts", "service/conversation-health.ts"],
  outdir: ".test-data/conversation-api",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(
  pathToFileURL(resolve(".test-data/conversation-api/conversation.mjs"))
);
const { codexRecoveryReason } = await import(
  pathToFileURL(resolve(".test-data/conversation-api/conversation-health.mjs"))
);
test("native completion metadata warns about unfinished imported conversations using their exact ID", async () => {
  const home = resolve(".test-data", "native-health-" + randomUUID());
  await mkdir(home);
  const db = new DatabaseSync(join(home, "thread_history_1.sqlite"));
  db.exec(
    "CREATE TABLE thread_turns(thread_id TEXT,rollout_ordinal INTEGER,status TEXT)",
  );
  const id = randomUUID();
  db.prepare("INSERT INTO thread_turns VALUES(?,?,?)").run(id, 1, "inProgress");
  assert.match(codexRecoveryReason(home, id), /BSOD/);
  assert.equal(codexRecoveryReason(home, randomUUID()), undefined);
  db.prepare("INSERT INTO thread_turns VALUES(?,?,?)").run(id, 2, "completed");
  assert.equal(codexRecoveryReason(home, id), undefined);
  db.prepare("INSERT INTO thread_turns VALUES(?,?,?)").run(
    id,
    3,
    "interrupted",
  );
  assert.match(codexRecoveryReason(home, id), /interrupted/);
  db.close();
});
test("exact resume retains policy, removes stale selectors and prompts, and never falls back to a fresh chat", () => {
  const id = randomUUID(),
    old = randomUUID();
  const args = [
    "--no-daemon",
    "-c",
    'model="resume"',
    "--sandbox",
    "read-only",
    "--ask-for-approval",
    "never",
    "resume",
    old,
    "--last",
    "old startup prompt",
  ];
  const actual = api.exactResumeArgs("codex", args, id);
  assert.deepEqual(actual, [
    "--no-daemon",
    "-c",
    'model="resume"',
    "--sandbox",
    "read-only",
    "--ask-for-approval",
    "never",
    "resume",
    id,
  ]);
  assert.equal(api.argumentConversationId("codex", actual), id);
  assert.equal(
    api.argumentConversationId("codex", ["-c", "resume", id]),
    undefined,
  );
  assert.throws(
    () => api.exactResumeArgs("codex", args, "--last"),
    /valid saved/,
  );
  assert.deepEqual(
    api.exactResumeArgs("claude", ["--resume", old, "--continue"], id),
    ["--resume", id],
  );
  assert.deepEqual(
    api.exactResumeArgs(
      "opencode",
      ["--session", "ses_old", "--model", "p/m"],
      "ses_exact",
    ),
    ["--model", "p/m", "--session", "ses_exact"],
  );
  assert.deepEqual(
    api.exactResumeArgs(
      "freebuff",
      ["--continue=older", "--trust-agents"],
      "2026-11-29T12-00-00.123Z",
    ),
    ["--trust-agents", "--continue", "2026-11-29T12-00-00.123Z"],
  );
});
test(
  "a lost agent keeps its exact identity and durable warning; missing identities refuse launch and acknowledgments are explicit",
  { timeout: 25000 },
  async (t) => {
    const s = await toolingService(t, "resume-recovery");
    const p = (await s.rpc("snapshot")).projects[0];
    const known = await s.rpc("session.create", {
      projectId: p.id,
      title: "Known conversation",
      provider: "codex",
      executable: "powershell.exe",
      args: [],
      cwd: p.root,
    });
    const unknown = await s.rpc("session.create", {
      projectId: p.id,
      title: "Missing identity",
      provider: "codex",
      executable: "powershell.exe",
      args: [],
      cwd: p.root,
    });
    const nativeId = randomUUID();
    const db = new DatabaseSync(join(s.dir, "workspace.sqlite"));
    for (const session of [known, unknown]) {
      const row = JSON.parse(
        db
          .prepare("SELECT json FROM resources WHERE kind=? AND id=?")
          .get("session", session.id).json,
      );
      db.prepare("UPDATE resources SET json=? WHERE kind=? AND id=?").run(
        JSON.stringify({
          ...row,
          state: "running",
          everLaunched: true,
          launch: "codex",
        }),
        "session",
        session.id,
      );
    }
    const a = JSON.parse(
      db
        .prepare("SELECT json FROM resources WHERE kind=? AND id=?")
        .get("agent", known.agentId).json,
    );
    db.prepare("UPDATE resources SET json=? WHERE kind=? AND id=?").run(
      JSON.stringify({ ...a, nativeSessionId: nativeId }),
      "agent",
      a.id,
    );
    db.close();
    const exited = once(s.child, "exit");
    s.child.kill();
    await exited;
    const resumed = await toolingService(t, "resume-recovery", s.dir);
    let snapshot = await resumed.rpc("snapshot");
    const recovered = snapshot.sessions.find((x) => x.id === known.id);
    assert.equal(recovered.state, "interrupted");
    assert.match(recovered.recoveryNotice.detail, /BSOD/);
    assert.equal(
      snapshot.agents.find((a) => a.id === known.agentId).nativeSessionId,
      nativeId,
    );
    await assert.rejects(
      resumed.rpc("session.launchAgent", { id: unknown.id }),
      /saved conversation ID is missing/,
    );
    assert.equal(
      (await resumed.rpc("snapshot")).sessions.find((s) => s.id === unknown.id)
        .pid,
      undefined,
    );
    await assert.rejects(
      resumed.rpc("session.acknowledgeRecovery", {
        id: known.id,
        noticeId: randomUUID(),
      }),
      /warning changed/,
    );
    await resumed.rpc("session.acknowledgeRecovery", {
      id: known.id,
      noticeId: recovered.recoveryNotice.id,
    });
    snapshot = await resumed.rpc("snapshot");
    assert.ok(
      snapshot.sessions.find((s) => s.id === known.id).recoveryNotice
        .acknowledgedAt,
    );
    const stopped = once(resumed.child, "exit");
    resumed.child.kill();
    await stopped;
    const again = await toolingService(t, "resume-recovery", s.dir);
    const notice = (await again.rpc("snapshot")).sessions.find(
      (s) => s.id === known.id,
    ).recoveryNotice;
    assert.equal(notice.id, recovered.recoveryNotice.id);
    assert.ok(
      notice.acknowledgedAt,
      "A controller restart must not reissue an acknowledged warning for an already interrupted process",
    );
  },
);
test("a mismatched provider ID pauses automatic delivery and cannot silently replace the requested conversation", async (t) => {
  const s = await toolingService(t, "resume-mismatch");
  const project = (await s.rpc("snapshot")).projects[0];
  const session = await s.rpc("session.create", {
    projectId: project.id,
    title: "Identity fixture",
    provider: "codex",
    executable: process.execPath,
    args: ["-e", "setInterval(()=>{},1000)"],
    cwd: project.root,
  });
  await s.rpc("session.start", { id: session.id });
  await until(async () =>
    (await s.rpc("snapshot")).sessions.find(
      (v) => v.id === session.id && v.state === "running" && v.pid,
    ),
  );
  const expected = randomUUID(),
    wrong = randomUUID();
  const db = new DatabaseSync(join(s.dir, "workspace.sqlite"));
  for (const [kind, id, changes] of [
    [
      "session",
      session.id,
      {
        resumeRequest: {
          nativeId: expected,
          state: "requested",
          at: new Date().toISOString(),
        },
      },
    ],
    [
      "agent",
      session.agentId,
      { nativeSessionId: expected, mode: "orchestrated" },
    ],
  ]) {
    const row = JSON.parse(
      db
        .prepare("SELECT json FROM resources WHERE kind=? AND id=?")
        .get(kind, id).json,
    );
    db.prepare("UPDATE resources SET json=? WHERE kind=? AND id=?").run(
      JSON.stringify({ ...row, ...changes }),
      kind,
      id,
    );
  }
  db.close();
  const cfg = JSON.parse(
    await readFile(join(s.dir, "hosts", session.id + ".json"), "utf8"),
  );
  for (const kind of ["session", "complete"]) {
    const response = await fetch(`http://127.0.0.1:${cfg.port}/hook`, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + cfg.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        epoch: cfg.epoch,
        eventId: randomUUID(),
        kind,
        sessionId: wrong,
      }),
    });
    assert.equal(response.status, 200);
    await until(
      async () =>
        (await s.rpc("snapshot")).sessions.find((v) => v.id === session.id)
          ?.resumeRequest?.state === "mismatch",
    );
    const snapshot = await s.rpc("snapshot");
    const agent = snapshot.agents.find((a) => a.id === session.agentId);
    assert.equal(agent.nativeSessionId, expected);
    assert.equal(agent.mode, "human_takeover");
    assert.match(
      snapshot.sessions.find((v) => v.id === session.id).recoveryNotice.detail,
      new RegExp(wrong),
    );
  }
});
