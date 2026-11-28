import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, open, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, timeout = 25000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (e) {
      last = e;
    }
    await sleep(80);
  }
  throw last || new Error("Condition timed out");
}

async function boot(t) {
  const dir = resolve(".test-data", "stall-" + randomUUID());
  await mkdir(dir, { recursive: true });
  const log = await open(join(dir, "controller.log"), "a");
  const supervisor = spawn(
    process.execPath,
    ["runtime/service.cjs", "--supervisor", "--data", dir],
    {
      windowsHide: true,
      stdio: ["ignore", log.fd, log.fd],
      env: {
        ...process.env,
        TERMSANITY_ROOT: process.cwd(),
        TERMSANITY_CLI_WATCHDOG_MS: "700",
      },
    },
  );
  await log.close();
  let config;
  const call = async (method, params = {}) => {
    const r = await fetch(`http://127.0.0.1:${config.port}/rpc`, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + config.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ method, params }),
    });
    const body = await r.json();
    if (!r.ok || body.error)
      throw new Error(body.error?.message || body.error);
    return body.result;
  };
  t.after(async () => {
    try {
      for (const s of (await call("snapshot")).sessions)
        await call("session.stop", { id: s.id });
      await call("service.shutdown");
    } catch {}
    await sleep(400);
    supervisor.kill();
  });
  await until(async () => {
    config = JSON.parse(await readFile(join(dir, "service.json"), "utf8"));
    const r = await fetch(`http://127.0.0.1:${config.port}/health`, {
      headers: { Authorization: "Bearer " + config.token },
      signal: AbortSignal.timeout(1000),
    });
    return r.ok;
  });
  const snapshot = await call("snapshot");
  return { dir, call, project: snapshot.projects[0] };
}

async function stalledAgent(call, project, mode) {
  const session = await call("session.create", {
    projectId: project.id,
    title: "Stalled " + mode,
    executable: process.execPath,
    args: [resolve("tests/fixtures/stalled-agent.cjs"), mode],
    cwd: project.root,
    provider: "generic",
    adapter: "cli",
    cliAutomation: true,
  });
  await call("session.launchAgent", { id: session.id });
  await until(
    async () =>
      (await call("snapshot")).sessions.find((s) => s.id === session.id).cli
        ?.state === "ready",
  );
  return session;
}

async function deliver(call, project, session, text) {
  return call("task.create", {
    projectId: project.id,
    assigneeId: session.agentId,
    instructions: text,
    idempotencyKey: randomUUID(),
  });
}

test(
  "a visible provider error fails the delivery instead of stranding the task",
  { timeout: 60000 },
  async (t) => {
    const { call, project } = await boot(t);
    const session = await stalledAgent(call, project, "error");
    const task = await deliver(call, project, session, "Reply with READY_OK");
    const finished = await until(async () => {
      const snap = await call("snapshot");
      const current = snap.tasks.find((x) => x.id === task.id);
      return ["failed", "completed", "interrupted"].includes(current.status)
        ? { snap, current }
        : undefined;
    });
    assert.equal(finished.current.status, "failed");
    assert.match(finished.current.result, /Insufficient Balance/);
    const delivery = finished.snap.deliveries.find(
      (d) => d.taskId === task.id,
    );
    assert.equal(delivery.status, "failed");
    assert.match(delivery.result, /Insufficient Balance/);
    // The failed prompt stays in the box, exactly like opencode: a draft, not a
    // phantom completion and not a permanently busy session.
    await until(
      async () =>
        (await call("snapshot")).sessions.find((s) => s.id === session.id).cli
          ?.state === "draft",
    );
  },
);

test(
  "a turn that keeps its prompt in the box still completes",
  { timeout: 60000 },
  async (t) => {
    const { call, project } = await boot(t);
    const session = await stalledAgent(call, project, "retained");
    const task = await deliver(call, project, session, "Reply with READY_OK");
    const finished = await until(async () => {
      const snap = await call("snapshot");
      const current = snap.tasks.find((x) => x.id === task.id);
      return ["interrupted", "failed", "completed"].includes(current.status)
        ? { snap, current }
        : undefined;
    });
    // opencode never returns to an empty prompt, so completion comes from the
    // working indicator clearing and the screen settling.
    assert.equal(finished.current.status, "completed");
    const delivery = finished.snap.deliveries.find(
      (d) => d.taskId === task.id,
    );
    assert.equal(delivery.status, "completed");
    assert.match(delivery.result, /READY_OK/);
    assert.equal(
      (await call("snapshot")).sessions.find((s) => s.id === session.id).cli
        .state,
      "draft",
    );
  },
);

test(
  "a silent turn becomes a reviewable delivery after the watchdog",
  { timeout: 60000 },
  async (t) => {
    const { call, project } = await boot(t);
    const session = await stalledAgent(call, project, "silent");
    const task = await deliver(call, project, session, "Reply with READY_OK");
    const finished = await until(async () => {
      const snap = await call("snapshot");
      const current = snap.tasks.find((x) => x.id === task.id);
      return ["interrupted", "failed", "completed"].includes(current.status)
        ? { snap, current }
        : undefined;
    });
    assert.equal(finished.current.status, "interrupted");
    const delivery = finished.snap.deliveries.find(
      (d) => d.taskId === task.id,
    );
    assert.equal(delivery.status, "uncertain");
    assert.match(delivery.error, /No output from the agent CLI/);
  },
);
