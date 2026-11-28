// Exercises real Codex multiline input and exact resume against a failing
// loopback model provider. No external model request is made.
import { toolingService, until } from "./tooling-helper.mjs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { readFile } from "node:fs/promises";
import { stripVTControlCharacters } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
const cleanup = [];
const s = await toolingService(
  { after: (fn) => cleanup.push(fn) },
  "real-resume",
);
let session;
const requests = [];
async function waitForIdle() {
  let skippedUpdate = false;
  return until(async () => {
    const x = (await s.rpc("snapshot")).sessions.find(
      (x) => x.id === session.id,
    );
    if (x.activity?.state === "idle") return true;
    const text = stripVTControlCharacters(
      (await s.rpc("session.output", { id: session.id })).data,
    );
    if (
      !skippedUpdate &&
      /Update available[\s\S]*esc skip/i.test(text.slice(-5000))
    ) {
      const cfg = JSON.parse(
        await readFile(join(s.dir, "hosts", session.id + ".json"), "utf8"),
      );
      const ws = new WebSocket(`ws://127.0.0.1:${cfg.port}`, {
        headers: { Authorization: "Bearer " + cfg.token },
      });
      await new Promise((r) => ws.once("open", r));
      ws.send(JSON.stringify({ type: "input", data: "\x1b" }));
      await new Promise((r) => setTimeout(r, 250));
      ws.close();
      skippedUpdate = true;
    }
    return false;
  }, 45000);
}
const mock = createServer((req, res) => {
  let body = "";
  req.on("data", (data) => {
    body += data;
  });
  req.on("end", () => {
    if (req.method === "POST" && req.url?.includes("responses"))
      requests.push(JSON.parse(body));
    res.writeHead(503, { "Content-Type": "application/json" }).end(
      JSON.stringify({
        error: {
          message:
            "Local resume validation endpoint; no external model request",
        },
      }),
    );
  });
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
try {
  const p = (await s.rpc("snapshot")).projects.find((p) => p.scratch);
  const root = p.root;
  session = await s.rpc("session.create", {
    projectId: p.id,
    title: "Exact resume validation",
    provider: "codex",
    adapter: "cli",
    cliAutomation: false,
    executable: "powershell.exe",
    cwd: root,
    args: [],
    cliArgs: [
      "--no-daemon",
      "--sandbox",
      "read-only",
      "--ask-for-approval",
      "never",
      "--model",
      "termsanity-test",
      "-c",
      'model_provider="termsanity_test"',
      "-c",
      `model_providers.termsanity_test={name="TermSanity local fixture",base_url="http://127.0.0.1:${mock.address().port}/v1",wire_api="responses",requires_openai_auth=false,request_max_retries=0,stream_max_retries=0}`,
    ],
  });
  await s.rpc("session.launchAgent", { id: session.id });
  await waitForIdle();
  await new Promise((r) => setTimeout(r, 1000));
  const initialIdentity = await until(
    async () =>
      (await s.rpc("snapshot")).agents.find((a) => a.id === session.agentId)
        ?.nativeSessionId,
    15000,
  );
  assert.equal(
    requests.length,
    0,
    "startup identity must not require a model request",
  );
  const own = JSON.parse(
    await readFile(join(s.dir, "hosts", session.id + ".json"), "utf8"),
  );
  const input = new WebSocket(`ws://127.0.0.1:${own.port}`, {
    headers: { Authorization: "Bearer " + own.token },
  });
  await new Promise((r) => input.once("open", r));
  input.send(JSON.stringify({ type: "input", data: "/new" }));
  await new Promise((r) => setTimeout(r, 350));
  input.send(JSON.stringify({ type: "input", data: "\r" }));
  await until(
    async () =>
      stripVTControlCharacters(
        (await s.rpc("session.output", { id: session.id })).data,
      ).includes("Where should the new conversation run?"),
    10000,
  );
  // Select this fixture's existing directory; never create another worktree.
  input.send(JSON.stringify({ type: "input", data: "\r" }));
  const newIdentity = await until(async () => {
    const id = (await s.rpc("snapshot")).agents.find(
      (a) => a.id === session.agentId,
    )?.nativeSessionId;
    return id && id !== initialIdentity && id;
  }, 15000);
  assert.equal(
    requests.length,
    0,
    "new conversation must be recorded before its first prompt",
  );
  const lineage = await s.rpc("session.conversations", {
    id: session.id,
    scope: "recorded",
  });
  assert.ok(lineage.recorded.some((c) => c.nativeId === initialIdentity));
  assert.ok(lineage.recorded.some((c) => c.nativeId === newIdentity));
  await waitForIdle();
  input.send(
    JSON.stringify({
      type: "input",
      data: "TermSanity exact resume validation.\x1b[200~\n\x1b[201~Do not run tools.",
    }),
  );
  await new Promise((r) => setTimeout(r, 350));
  input.send(JSON.stringify({ type: "input", data: "\r" }));
  input.close();
  let first;
  try {
    first = await until(async () => {
      const a = (await s.rpc("snapshot")).agents.find(
        (a) => a.id === session.agentId,
      );
      return a.nativeSessionId && a;
    }, 15000);
  } catch (e) {
    const cfg = JSON.parse(
      await readFile(join(s.dir, "hosts", session.id + ".json"), "utf8"),
    );
    const ws = new WebSocket(`ws://127.0.0.1:${cfg.port}`, {
      headers: { Authorization: "Bearer " + cfg.token },
    });
    await new Promise((r) => ws.once("open", r));
    ws.send(JSON.stringify({ type: "input", data: "\x1bOQ" }));
    await new Promise((r) => setTimeout(r, 1500));
    ws.close();
    console.error(
      stripVTControlCharacters(
        (await s.rpc("session.output", { id: session.id })).data,
      ).slice(-7000),
    );
    throw e;
  }
  const id = first.nativeSessionId;
  const request = await until(() => requests[0]);
  const strings = (value) =>
    typeof value === "string"
      ? [value]
      : value && typeof value === "object"
        ? Object.values(value).flatMap(strings)
        : [];
  assert.ok(
    strings(request.input).includes(
      "TermSanity exact resume validation.\nDo not run tools.",
    ),
    "Codex must retain the inserted newline in one user message",
  );
  await s.rpc("session.stop", { id: session.id });
  await until(async () => {
    const cfg = JSON.parse(
      await (
        await import("node:fs/promises")
      ).readFile(join(s.dir, "hosts", session.id + ".json"), "utf8"),
    );
    try {
      process.kill(cfg.pid, 0);
      return false;
    } catch {
      return true;
    }
  });
  // Reproduce an older tab with no durable identity but a verified native exit
  // footer. The launch API itself must recover the ID before exact resume.
  const db = new DatabaseSync(join(s.dir, "workspace.sqlite"));
  const stored = JSON.parse(
    db
      .prepare("SELECT json FROM resources WHERE kind='session' AND id=?")
      .get(session.id).json,
  );
  const storedAgent = JSON.parse(
    db
      .prepare("SELECT json FROM resources WHERE kind='agent' AND id=?")
      .get(session.agentId).json,
  );
  delete stored.conversation;
  delete stored.resumeRequest;
  delete storedAgent.nativeSessionId;
  db.prepare("UPDATE resources SET json=? WHERE kind='session' AND id=?").run(
    JSON.stringify(stored),
    session.id,
  );
  db.prepare("UPDATE resources SET json=? WHERE kind='agent' AND id=?").run(
    JSON.stringify(storedAgent),
    session.agentId,
  );
  db.close();
  const stoppedHost = JSON.parse(
    await readFile(join(s.dir, "hosts", session.id + ".json"), "utf8"),
  );
  await writeFile(
    join(s.dir, "hosts", session.id + ".output.json"),
    JSON.stringify({
      data: `To continue this session, run:\r\n  codex resume ${id}\r\n`,
      seq: 1,
      epoch: stoppedHost.epoch,
      currentStart: 0,
    }),
  );
  await s.rpc("session.launchAgent", { id: session.id });
  await waitForIdle();
  await new Promise((r) => setTimeout(r, 1000));
  const again = JSON.parse(
    await readFile(join(s.dir, "hosts", session.id + ".json"), "utf8"),
  );
  const resumedInput = new WebSocket(`ws://127.0.0.1:${again.port}`, {
    headers: { Authorization: "Bearer " + again.token },
  });
  await new Promise((r) => resumedInput.once("open", r));
  resumedInput.send(
    JSON.stringify({
      type: "input",
      data: "Continue local resume validation. Do not run tools.",
    }),
  );
  await new Promise((r) => setTimeout(r, 350));
  resumedInput.send(JSON.stringify({ type: "input", data: "\r" }));
  resumedInput.close();
  const resumed = await until(async () => {
    const v = (await s.rpc("snapshot")).sessions.find(
      (x) => x.id === session.id,
    );
    return v.resumeRequest?.state === "confirmed" && v;
  }, 15000);
  assert.equal(resumed.conversation.nativeId, id);
  assert.equal(resumed.cliArgs.includes("--last"), false);
  assert.equal(resumed.cliArgs[resumed.cliArgs.indexOf("resume") + 1], id);
  // A scratch CLI must resume the exact same native chat after its files
  // move physically, and the provider itself must record the destination cwd.
  // A failed mock turn needs attention. Restart our own fixture without a
  // prompt, then exercise the live/idle move (no model request on resume).
  await s.rpc("session.stop", { id: session.id });
  await until(async () => {
    const cfg = JSON.parse(
      await readFile(join(s.dir, "hosts", session.id + ".json"), "utf8"),
    );
    try {
      process.kill(cfg.pid, 0);
      return false;
    } catch {
      return true;
    }
  });
  await s.rpc("session.launchAgent", { id: session.id });
  await waitForIdle();
  const beforeMove = (await s.rpc("snapshot")).sessions.find(
    (x) => x.id === session.id,
  );
  await writeFile(
    join(beforeMove.cwd, "scratch-work.txt"),
    "keep the actual working files",
  );
  const destination = join(s.dir, "promoted-project");
  await mkdir(destination);
  const project = await s.rpc("project.create", {
    name: "Promoted",
    root: destination,
  });
  const source = (await s.rpc("snapshot")).projects.find((x) => x.id === p.id);
  const tab = crypto.randomUUID();
  await s.rpc("layout.save", {
    projectId: p.id,
    revision: source.revision,
    layout: {
      ...source.layout,
      tabs: [
        {
          id: tab,
          kind: "agent",
          title: "Resume fixture",
          subjectId: session.id,
        },
      ],
      active: tab,
    },
  });
  const moved = await s.rpc("tab.move", {
    from: p.id,
    to: project.id,
    tabId: tab,
    restart: true,
  });
  assert.equal(moved.warning, undefined);
  assert.equal(
    await readFile(join(moved.cwd, "scratch-work.txt"), "utf8"),
    "keep the actual working files",
  );
  await waitForIdle();
  const relocated = JSON.parse(
    await readFile(join(s.dir, "hosts", session.id + ".json"), "utf8"),
  );
  assert.equal(relocated.cwd, moved.cwd);
  assert.ok(relocated.cliArgs.includes(id));
  const relocatedInput = new WebSocket(`ws://127.0.0.1:${relocated.port}`, {
    headers: { Authorization: "Bearer " + relocated.token },
  });
  await new Promise((r) => relocatedInput.once("open", r));
  relocatedInput.send(
    JSON.stringify({
      type: "input",
      data: "Validate moved chat cwd; do not run tools.",
    }),
  );
  await new Promise((r) => setTimeout(r, 350));
  relocatedInput.send(JSON.stringify({ type: "input", data: "\r" }));
  relocatedInput.close();
  const movedConfirmed = await until(async () => {
    const x = (await s.rpc("snapshot")).sessions.find(
      (x) => x.id === session.id,
    );
    return x.resumeRequest?.state === "confirmed" && x;
  }, 15000);
  assert.equal(movedConfirmed.conversation.nativeId, id);
  const home =
    process.env.CODEX_HOME || join(process.env.USERPROFILE, ".codex");
  const nativeDbName = (await import("node:fs/promises")).readdir(home);
  const stateFiles = (await nativeDbName).filter((x) =>
    /^state_\d+\.sqlite$/.test(x),
  );
  assert.ok(stateFiles.length);
  await until(async () => {
    for (const file of stateFiles) {
      const native = new DatabaseSync(join(home, file), { readOnly: true });
      try {
        const row = native
          .prepare("SELECT cwd FROM threads WHERE id=?")
          .get(id);
        if (
          row &&
          (row.cwd.startsWith("\\\\?\\")
            ? row.cwd.slice(4)
            : row.cwd
          ).toLowerCase() === moved.cwd.toLowerCase()
        )
          return true;
      } finally {
        native.close();
      }
    }
    return false;
  }, 15000);
  // Add another terminal for this exact existing conversation, using the new
  // creation path. Stop our first process before resuming the same chat here.
  const previous = (await s.rpc("snapshot")).sessions.find(
    (x) => x.id === session.id,
  );
  await s.rpc("session.stop", { id: session.id });
  const stoppedGeneration = JSON.parse(
    await readFile(join(s.dir, "hosts", session.id + ".json"), "utf8"),
  );
  await until(() => {
    try {
      process.kill(stoppedGeneration.pid, 0);
      return false;
    } catch {
      return true;
    }
  });
  const createdResume = await s.rpc("session.create", {
    projectId: project.id,
    title: "Added existing chat",
    provider: "codex",
    adapter: "cli",
    cliAutomation: false,
    executable: process.execPath,
    args: [],
    cwd: moved.cwd,
    cliArgs: previous.cliArgs,
    resume: `To continue this session, run:\n  codex resume ${id}\n`,
  });
  assert.equal(createdResume.conversation.nativeId, id);
  session = createdResume;
  const requestsBeforeAddedResume = requests.length;
  await s.rpc("session.launchAgent", { id: session.id, intent: "resume" });
  await waitForIdle();
  const addedConfirmed = await until(async () => {
    const row = (await s.rpc("snapshot")).sessions.find(
      (x) => x.id === session.id,
    );
    return row.resumeRequest?.state === "confirmed" && row;
  }, 15000);
  assert.equal(addedConfirmed.conversation.nativeId, id);
  assert.equal(addedConfirmed.cwd, moved.cwd);
  assert.equal(
    requests.length,
    requestsBeforeAddedResume,
    "Adding an existing conversation must not submit a prompt",
  );
  await writeFile(
    ".test-data/real-resume-verification.json",
    JSON.stringify(
      {
        nativeId: id,
        exactResume: true,
        addAgentWithResume: true,
        identityBeforeFirstPrompt: true,
        slashNewBeforeFirstPrompt: true,
        previousConversationRetained: true,
        scratchMigrationSameConversation: true,
        providerRecordedNewCwd: true,
        legacyExitFooterRecovered: true,
        startupIdentity: true,
        externalModelRequests: false,
        localMockProvider: true,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS: real Codex session identity captured at start; exact UUID resumed and confirmed. All model requests target a failing loopback fixture.",
  );
} finally {
  for (const fn of cleanup) await fn();
  await new Promise((r) => mock.close(r));
}
