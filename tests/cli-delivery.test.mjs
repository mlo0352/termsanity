import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, open, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, timeout = 18000) {
  const end = Date.now() + timeout;
  let error;
  while (Date.now() < end) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (e) {
      error = e;
    }
    await sleep(60);
  }
  throw error || new Error("Condition timed out");
}

test(
  "Real CLI delivery: per-instance modes, queue, receipts, permissions, and controller recovery",
  { timeout: 90000 },
  async (t) => {
    const dir = resolve(".test-data", "delivery-" + randomUUID());
    await mkdir(dir, { recursive: true });
    const log = await open(join(dir, "controller.log"), "a");
    const supervisor = spawn(
      process.execPath,
      ["runtime/service.cjs", "--supervisor", "--data", dir],
      {
        windowsHide: true,
        stdio: ["ignore", log.fd, log.fd],
        env: { ...process.env, TERMSANITY_ROOT: process.cwd() },
      },
    );
    await log.close();
    let creds;
    async function discover(old) {
      return until(async () => {
        const c = JSON.parse(await readFile(join(dir, "service.json"), "utf8"));
        if (c.pid === old) return;
        const res = await fetch(`http://127.0.0.1:${c.port}/health`, {
          headers: { Authorization: "Bearer " + c.token },
          signal: AbortSignal.timeout(1000),
        });
        if (res.ok) return (creds = c);
      });
    }
    async function call(method, params = {}, bearer = creds.token) {
      const scoped = bearer !== creds.token;
      const mapping = {
        "message.send": [
          "send_message",
          {
            project_id: params.projectId,
            to_agent_id: params.to,
            text: params.text,
            idempotency_key: params.idempotencyKey,
          },
        ],
        "task.create": [
          "assign_task",
          {
            project_id: params.projectId,
            agent_id: params.assigneeId,
            instructions: params.instructions,
            idempotency_key: params.idempotencyKey,
          },
        ],
        "task.list": ["list_tasks", { project_id: params.projectId }],
      };
      const res = await fetch(
        `http://127.0.0.1:${creds.port}/${scoped ? "mcp" : "rpc"}`,
        {
          method: "POST",
          headers: {
            Authorization: "Bearer " + bearer,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(
            scoped
              ? {
                  jsonrpc: "2.0",
                  id: 1,
                  method: "tools/call",
                  params: {
                    name: mapping[method][0],
                    arguments: mapping[method][1],
                  },
                }
              : { method, params },
          ),
        },
      );
      const body = await res.json();
      if (!res.ok || body.error)
        throw new Error(body.error?.message || body.error);
      return scoped ? JSON.parse(body.result.content[0].text) : body.result;
    }
    const connections = [];
    t.after(async () => {
      for (const ws of connections) ws.close();
      try {
        for (const s of (await call("snapshot")).sessions)
          await call("session.stop", { id: s.id });
        await call("service.shutdown");
      } catch {}
      await sleep(500);
      supervisor.kill();
    });
    await discover();
    let snap = await call("snapshot");
    const project = snap.projects[0];
    const submissions = join(dir, "submissions.jsonl");
    async function create(title, extra = {}) {
      return call("session.create", {
        projectId: project.id,
        title,
        executable: process.execPath,
        args: [
          resolve("tests/fixtures/interactive-agent.cjs"),
          submissions,
          "1800",
        ],
        cwd: project.root,
        provider: "generic",
        adapter: "cli",
        ...extra,
      });
    }
    const manual = await create("Manual");
    assert.equal(
      (await call("snapshot")).agents.find((a) => a.id === manual.agentId).mode,
      "human_takeover",
    );
    await call("project.update", {
      id: project.id,
      cliAutomationDefault: true,
    });
    const automatic = await create("Automatic");
    const override = await create("Override", { cliAutomation: false });
    snap = await call("snapshot");
    assert.equal(
      snap.agents.find((a) => a.id === automatic.agentId).mode,
      "orchestrated",
    );
    assert.equal(
      snap.agents.find((a) => a.id === manual.agentId).mode,
      "human_takeover",
    );
    assert.equal(
      snap.agents.find((a) => a.id === override.agentId).mode,
      "human_takeover",
    );
    await call("session.launchAgent", { id: manual.id });
    await until(
      async () =>
        (await call("snapshot")).sessions.find((s) => s.id === manual.id).cli
          ?.state === "ready",
    );
    const initialPid = (await call("snapshot")).sessions.find(
      (s) => s.id === manual.id,
    ).pid;
    const message = await call("message.send", {
      projectId: project.id,
      to: manual.agentId,
      text: "First message\nSecond line",
      idempotencyKey: "message-1",
    });
    assert.equal(
      (
        await call("message.send", {
          projectId: project.id,
          to: manual.agentId,
          text: "First message\nSecond line",
          idempotencyKey: "message-1",
        })
      ).id,
      message.id,
    );
    await sleep(1100);
    assert.equal(
      (await call("snapshot")).messages.find((m) => m.id === message.id).status,
      "queued",
    );
    await call("agent.mode", { id: manual.agentId, mode: "orchestrated" });
    await until(
      async () =>
        (await call("snapshot")).messages.find((m) => m.id === message.id)
          .status === "delivered",
    );
    await call("agent.mode", { id: manual.agentId, mode: "human_takeover" });
    const second = await call("task.create", {
      projectId: project.id,
      assigneeId: manual.agentId,
      instructions: "Task after message",
      idempotencyKey: "task-1",
    });
    await until(
      async () =>
        (await call("snapshot")).messages.find((m) => m.id === message.id)
          .status === "completed",
    );
    snap = await call("snapshot");
    assert.match(snap.messages.find((m) => m.id === message.id).reply, /ACK:/);
    assert.equal(
      snap.tasks.find((task) => task.id === second.id).status,
      "queued",
    );
    assert.equal(snap.sessions.find((s) => s.id === manual.id).pid, initialPid);
    assert.equal(
      (await readFile(submissions, "utf8")).trim().split("\n").length,
      1,
    );
    await call("agent.mode", { id: manual.agentId, mode: "orchestrated" });
    await until(
      async () =>
        (await call("snapshot")).tasks.find((task) => task.id === second.id)
          .status === "running",
    );
    const oldController = creds.pid;
    process.kill(oldController);
    await discover(oldController);
    await until(
      async () =>
        (await call("snapshot")).tasks.find((task) => task.id === second.id)
          .status === "completed",
    );
    snap = await call("snapshot");
    assert.equal(snap.sessions.find((s) => s.id === manual.id).pid, initialPid);
    assert.equal(
      (await readFile(submissions, "utf8")).trim().split("\n").length,
      2,
    );
    assert.match(
      snap.tasks.find((task) => task.id === second.id).result,
      /Task after message/,
    );
    // A source agent needs explicit permission. Delegate alone includes its own task result.
    const token = (await call("agent.token", { id: override.agentId })).token;
    await assert.rejects(
      call(
        "message.send",
        { projectId: project.id, to: manual.agentId, text: "Denied" },
        token,
      ),
      /permission|grant|connection/i,
    );
    await call("edge.save", {
      projectId: project.id,
      source: override.agentId,
      target: manual.agentId,
      capabilities: ["delegate"],
    });
    const delegated = await call(
      "task.create",
      {
        projectId: project.id,
        assigneeId: manual.agentId,
        instructions: "Delegated work",
        idempotencyKey: "delegate-1",
      },
      token,
    );
    await until(
      async () =>
        (await call("snapshot")).tasks.find((task) => task.id === delegated.id)
          .status === "completed",
    );
    assert(
      (await call("task.list", { projectId: project.id }, token)).some(
        (task) => task.id === delegated.id && task.result,
      ),
    );
    await assert.rejects(
      call(
        "message.send",
        { projectId: project.id, to: manual.agentId, text: "Still denied" },
        token,
      ),
      /permission|grant|connection/i,
    );
    // Turning automation on must preserve a manually typed draft.
    await call("agent.mode", { id: manual.agentId, mode: "human_takeover" });
    const ws = new WebSocket(`ws://127.0.0.1:${creds.port}`);
    connections.push(ws);
    const received = [];
    ws.on("message", (m) => received.push(JSON.parse(m)));
    await new Promise((r) => ws.once("open", r));
    ws.send(JSON.stringify({ type: "auth", token: creds.token }));
    await until(() => received.some((m) => m.type === "ready"));
    ws.send(JSON.stringify({ type: "claim", id: manual.id }));
    await until(() => received.some((m) => m.type === "claimed"));
    ws.send(
      JSON.stringify({
        type: "input",
        id: manual.id,
        data: "unfinished draft",
      }),
    );
    await until(
      async () =>
        (await call("snapshot")).sessions.find((s) => s.id === manual.id).cli
          ?.state === "draft",
    );
    const held = await call("message.send", {
      projectId: project.id,
      to: manual.agentId,
      text: "After the draft",
      idempotencyKey: "draft-1",
    });
    await call("agent.mode", { id: manual.agentId, mode: "orchestrated" });
    await sleep(1200);
    assert.equal(
      (await call("snapshot")).messages.find((m) => m.id === held.id).status,
      "queued",
    );
    await call("agent.mode", { id: manual.agentId, mode: "human_takeover" });
    ws.send(JSON.stringify({ type: "claim", id: manual.id }));
    await sleep(80);
    ws.send(JSON.stringify({ type: "input", id: manual.id, data: "\x15" }));
    await until(
      async () =>
        (await call("snapshot")).sessions.find((s) => s.id === manual.id).cli
          ?.state === "ready",
    );
    await call("agent.mode", { id: manual.agentId, mode: "orchestrated" });
    await until(
      async () =>
        (await call("snapshot")).messages.find((m) => m.id === held.id)
          .status === "completed",
    );
    // Never submit into an ordinary shell, even if its agent instance is set to automatic.
    await call("session.start", { id: automatic.id });
    const shellMessage = await call("message.send", {
      projectId: project.id,
      to: automatic.agentId,
      text: "Must stay queued",
      idempotencyKey: "shell-1",
    });
    await sleep(1100);
    assert.equal(
      (await call("snapshot")).messages.find((m) => m.id === shellMessage.id)
        .status,
      "queued",
    );
    await assert.rejects(
      call("message.send", {
        projectId: project.id,
        to: manual.agentId,
        text: "bad\x1b[31m",
      }),
      /control characters/,
    );
    // Lost agent processes never silently replay submitted work; the user chooses Retry.
    const lost = await call("message.send", {
      projectId: project.id,
      to: manual.agentId,
      text: "Review before retry",
      idempotencyKey: "lost-1",
    });
    await until(
      async () =>
        (await call("snapshot")).messages.find((m) => m.id === lost.id)
          .status === "delivered",
    );
    const host = JSON.parse(
      await readFile(join(dir, "hosts", manual.id + ".json"), "utf8"),
    );
    process.kill(host.pid);
    await until(
      async () =>
        (await call("snapshot")).messages.find((m) => m.id === lost.id)
          .status === "uncertain",
    );
    await call("session.launchAgent", { id: manual.id });
    await until(
      async () =>
        (await call("snapshot")).sessions.find((s) => s.id === manual.id).cli
          ?.state === "ready",
    );
    const beforeRetry = (await readFile(submissions, "utf8"))
      .trim()
      .split("\n").length;
    await sleep(1100);
    assert.equal(
      (await readFile(submissions, "utf8")).trim().split("\n").length,
      beforeRetry,
    );
    await call("delivery.retry", { id: lost.deliveryId });
    await until(
      async () =>
        (await call("snapshot")).messages.find((m) => m.id === lost.id)
          .status === "completed",
    );
    assert.equal(
      (await readFile(submissions, "utf8")).trim().split("\n").length,
      beforeRetry + 1,
    );
    const embeddedLog = join(dir, "native-prompts.jsonl");
    const embedded = await call("session.create", {
      projectId: project.id,
      title: "Codex inside shell",
      executable: process.execPath,
      args: [resolve("tests/fixtures/pending-cli.cjs"), embeddedLog],
      cwd: project.root,
    });
    await call("session.start", { id: embedded.id });
    await until(
      async () =>
        (await call("snapshot")).sessions.find((s) => s.id === embedded.id)
          .activity?.state === "idle",
    );
    assert.equal(
      (await call("snapshot")).sessions.find((s) => s.id === embedded.id)
        .activity.provider,
      "codex",
    );
    async function attachNative() {
      const ws = new WebSocket(`ws://127.0.0.1:${creds.port}`);
      connections.push(ws);
      const messages = [];
      ws.on("message", (raw) => messages.push(JSON.parse(raw)));
      await new Promise((r) => ws.once("open", r));
      ws.send(JSON.stringify({ type: "auth", token: creds.token }));
      await until(() => messages.some((m) => m.type === "ready"));
      ws.send(JSON.stringify({ type: "claim", id: embedded.id }));
      await until(() => messages.some((m) => m.type === "claimed"));
      return (data) =>
        ws.send(JSON.stringify({ type: "input", id: embedded.id, data }));
    }
    let write = await attachNative();
    write("Run the long job\r");
    await until(
      async () =>
        (await call("snapshot")).sessions.find((s) => s.id === embedded.id)
          .activity?.state === "working",
    );
    write("\x1b[200~Important next task\nwith λ and 😀\x1b[201~\t");
    write("Draft still being typed");
    await until(async () => {
      const s = await call("snapshot");
      return (
        s.promptBackups.some(
          (b) =>
            b.sessionId === embedded.id &&
            b.kind === "queued" &&
            b.text === "Important next task\nwith λ and 😀",
        ) &&
        s.nativeDrafts.some(
          (d) => d.id === embedded.id && d.text === "Draft still being typed",
        )
      );
    });
    const draftKey = randomUUID();
    await call("draft.save", {
      id: manual.id,
      text: "Unsent composer draft",
      requestId: draftKey,
      updatedAt: new Date().toISOString(),
    });
    const previous = creds.pid;
    process.kill(previous);
    await discover(previous);
    snap = await call("snapshot");
    assert(snap.composerDrafts.some((d) => d.requestId === draftKey));
    assert(
      snap.nativeDrafts.some(
        (d) => d.id === embedded.id && d.text === "Draft still being typed",
      ),
    );
    assert(
      snap.promptBackups.some(
        (b) => b.sessionId === embedded.id && b.status === "queued",
      ),
    );
    const hostConfig = JSON.parse(
      await readFile(join(dir, "hosts", embedded.id + ".json"), "utf8"),
    );
    process.kill(hostConfig.pid);
    await until(async () => {
      const s = await call("snapshot");
      return (
        s.promptBackups.some(
          (b) =>
            b.sessionId === embedded.id &&
            b.kind === "draft" &&
            b.text === "Draft still being typed",
        ) &&
        s.promptBackups.some(
          (b) =>
            b.sessionId === embedded.id &&
            b.kind === "queued" &&
            b.status === "needs-review",
        )
      );
    });
    await call("session.start", { id: embedded.id });
    await until(
      async () =>
        (await call("snapshot")).sessions.find((s) => s.id === embedded.id)
          .activity?.state === "idle",
    );
    const saved = (await call("snapshot")).promptBackups.find(
      (b) => b.sessionId === embedded.id && b.kind === "queued",
    );
    const countBefore = (await readFile(embeddedLog, "utf8"))
      .trim()
      .split("\n").length;
    await call("prompt.restore", { id: saved.id });
    await until(async () =>
      (await call("snapshot")).nativeDrafts.some(
        (d) => d.id === embedded.id && d.text === saved.text,
      ),
    );
    assert.equal(
      (await readFile(embeddedLog, "utf8")).trim().split("\n").length,
      countBefore,
    );
    await assert.rejects(
      call("prompt.restore", { id: saved.id }),
      /already has a draft/,
    );
    const restoredWriter = await attachNative();
    restoredWriter("\r");
    await until(
      async () =>
        (await call("snapshot")).sessions.find((s) => s.id === embedded.id)
          .activity?.state === "working",
    );
    restoredWriter("\x04");
    await until(async () =>
      (await call("snapshot")).promptBackups.some(
        (b) =>
          b.sessionId === embedded.id &&
          b.text === saved.text &&
          b.status === "completed",
      ),
    );
    await call("session.stop", { id: embedded.id });
    assert(
      (await call("snapshot")).promptBackups.some(
        (b) =>
          b.sessionId === embedded.id &&
          b.text === saved.text &&
          b.status === "completed",
      ),
    );
    await call("agent.mode", { id: manual.agentId, mode: "human_takeover" });
    await call("message.send", {
      projectId: project.id,
      to: manual.agentId,
      text: "Unsent composer draft",
      idempotencyKey: draftKey,
    });
    assert(
      !(await call("snapshot")).composerDrafts.some(
        (d) => d.requestId === draftKey,
      ),
    );
    assert.equal(
      (
        await call("draft.save", {
          id: manual.id,
          text: "Unsent composer draft",
          requestId: draftKey,
          updatedAt: new Date().toISOString(),
        })
      ).submitted,
      true,
    );
  },
);
