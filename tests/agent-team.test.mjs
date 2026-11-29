import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { toolingService, until, delay } from "./tooling-helper.mjs";
import { requireGuiIsolation } from "./gui-isolation.mjs";
requireGuiIsolation();

test(
  "stable team identities, explicit capabilities, atomic reviewed batches and bidirectional real delivery",
  { timeout: 90000 },
  async (t) => {
    const dir = resolve(".test-data", "team-" + randomUUID());
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "local-agent-profiles.json"),
      JSON.stringify([
        {
          id: "fixture",
          name: "Local fixture",
          executable: process.execPath,
          args: [resolve("tests/fixtures/jsonl-chat.cjs")],
          resumeArgs: ["--resume", "{conversation}"],
          protocol: "jsonl-chat-v1",
        },
      ]),
    );
    const service = await toolingService(t, "team", dir),
      { rpc, mcp } = service;
    const project = (await rpc("snapshot")).projects[0];
    const create = (title) =>
      rpc("session.create", {
        projectId: project.id,
        title,
        cwd: project.root,
        executable: process.execPath,
        provider: "generic",
        adapter: "cli",
        localProfileId: "fixture",
        cliAutomation: false,
      });
    const source = await create("Orchestrator"),
      a = await create("Worker A"),
      b = await create("Worker B");
    await rpc("edge.save", {
      projectId: project.id,
      source: source.agentId,
      target: a.agentId,
      capabilities: ["delegate", "message"],
    });
    const credential = await rpc("agent.token", { id: source.agentId });
    const who = await mcp(credential.token, "whoami");
    assert.equal(who.self.name, "Orchestrator");
    assert.equal(who.self.agent_id, source.agentId);
    assert.deepEqual(who.peers[0].outgoing_permissions, [
      "delegate",
      "message",
    ]);
    assert.deepEqual(who.peers[0].incoming_permissions, []);
    const before = (await rpc("snapshot")).tasks.length;
    const assignments = [
      { agent_id: a.agentId, instructions: "first task" },
      { agent_id: b.agentId, instructions: "second task" },
    ];
    await assert.rejects(
      mcp(credential.token, "assign_tasks", {
        project_id: project.id,
        idempotency_key: "test-batch",
        assignments,
      }),
      /permission|connection/i,
    );
    assert.equal((await rpc("snapshot")).tasks.length, before);
    await rpc("edge.save", {
      projectId: project.id,
      source: source.agentId,
      target: b.agentId,
      capabilities: ["delegate", "message"],
    });
    const tasks = await mcp(credential.token, "assign_tasks", {
      project_id: project.id,
      idempotency_key: "test-batch",
      assignments,
    });
    assert.equal(tasks.length, 2);
    const repeated = await mcp(credential.token, "assign_tasks", {
      project_id: project.id,
      idempotency_key: "test-batch",
      assignments,
    });
    assert.deepEqual(
      repeated.map((v) => v.id),
      tasks.map((v) => v.id),
    );
    await assert.rejects(
      mcp(credential.token, "assign_tasks", {
        project_id: project.id,
        idempotency_key: "test-batch",
        assignments: assignments.slice(0, 1),
      }),
      /different batch/,
    );
    assert.equal((await rpc("snapshot")).tasks.length, before + 2);
    for (const session of [source, a, b])
      await rpc("session.launchAgent", { id: session.id, intent: "new" });
    await until(async () => {
      const s = await rpc("snapshot");
      return [source, a, b].every(
        (v) => s.sessions.find((x) => x.id === v.id)?.cli?.state === "ready",
      );
    });
    assert.equal(
      (await rpc("snapshot")).deliveries.filter((d) => d.status === "delivered")
        .length,
      0,
    );
    for (const session of [a, b])
      await rpc("agent.mode", { id: session.agentId, mode: "orchestrated" });
    await until(async () =>
      (await rpc("snapshot")).tasks
        .filter((v) => tasks.some((q) => q.id === v.id))
        .every((v) => v.status === "completed"),
    );
    const results = await mcp(credential.token, "list_tasks", {
      project_id: project.id,
    });
    assert.ok(
      results.find((v) => v.id === tasks[0].id).result.includes(a.agentId),
    );
    const workerCredential = await rpc("agent.token", { id: a.agentId });
    await assert.rejects(
      mcp(workerCredential.token, "send_message", {
        project_id: project.id,
        to_agent_id: source.agentId,
        text: "reply",
      }),
      /permission|connection/i,
    );
    await rpc("edge.save", {
      projectId: project.id,
      source: a.agentId,
      target: source.agentId,
      capabilities: ["message"],
    });
    await rpc("agent.mode", { id: source.agentId, mode: "orchestrated" });
    const message = await mcp(workerCredential.token, "send_message", {
      project_id: project.id,
      to_agent_id: source.agentId,
      text: "worker reply",
      idempotency_key: "return",
    });
    await until(
      async () =>
        (await rpc("snapshot")).messages.find((v) => v.id === message.id)
          ?.status === "completed",
    );
    const snap = await rpc("snapshot");
    assert.equal(
      snap.sessions.find((v) => v.id === a.id).tools.lastCall.name,
      "send_message",
    );
    await rpc("agent.mode", { id: a.agentId, mode: "human_takeover" });
    await until(
      async () =>
        (await rpc("snapshot")).sessions.find((v) => v.id === a.id).cli
          ?.state === "ready",
    );
    const old = (await rpc("snapshot")).agents.find(
      (v) => v.id === a.agentId,
    ).nativeSessionId;
    assert.ok(old);
    await rpc("session.newChat", { id: a.id });
    const next = await until(async () => {
      const agent = (await rpc("snapshot")).agents.find(
        (v) => v.id === a.agentId,
      );
      return (
        agent.nativeSessionId &&
        agent.nativeSessionId !== old &&
        agent.nativeSessionId
      );
    });
    assert.notEqual(next, old);
    const chats = await rpc("session.conversations", { id: a.id });
    assert.ok(chats.recorded.some((c) => c.nativeId === old));
    assert.ok(chats.recorded.some((c) => c.nativeId === next));
    await until(
      async () =>
        (await rpc("snapshot")).sessions.find((s) => s.id === a.id).cli
          ?.state === "ready",
    );
    await rpc("session.switchChat", { id: a.id, nativeId: old });
    await until(async () => {
      const s = await rpc("snapshot");
      return (
        s.agents.find((v) => v.id === a.agentId).nativeSessionId === old &&
        s.sessions.find((v) => v.id === a.id).cli?.state === "ready"
      );
    });
    const config = JSON.parse(
      await readFile(join(dir, "hosts", a.id + ".json"), "utf8"),
    );
    assert.equal(config.agentIdentity.id, a.agentId);
    const legacy = createServer((_req, res) =>
      res.end(JSON.stringify({ state: "running", epoch: config.epoch })),
    );
    await new Promise((r) => legacy.listen(0, "127.0.0.1", r));
    const path = join(dir, "hosts", a.id + ".json");
    try {
      await writeFile(
        path,
        JSON.stringify({ ...config, port: legacy.address().port }),
      );
      await assert.rejects(
        rpc("session.newChat", { id: a.id }),
        /predates the New chat control/,
      );
      const retained = await rpc("snapshot");
      assert.equal(
        retained.agents.find((v) => v.id === a.agentId).nativeSessionId,
        old,
      );
      assert.equal(
        retained.sessions.find((v) => v.id === a.id).conversation.nativeId,
        old,
      );
    } finally {
      await writeFile(path, JSON.stringify(config));
      await new Promise((r) => legacy.close(r));
    }
    const previousEpoch = (await rpc("snapshot")).sessions.find(
      (v) => v.id === a.id,
    ).cli.epoch;
    await rpc("session.stop", { id: a.id });
    await rpc("session.launchAgent", {
      id: a.id,
      intent: "resume",
      nativeId: old,
    });
    await until(
      async () =>
        (await rpc("snapshot")).sessions.find((v) => v.id === a.id).cli
          ?.state === "ready",
    );
    const immediate = (await rpc("snapshot")).sessions.find(
      (v) => v.id === a.id,
    );
    assert.notEqual(
      immediate.cli.epoch,
      previousEpoch,
      "immediate resume must start a new host, not reattach to the dying one",
    );
    assert.equal(immediate.conversation.nativeId, old);
  },
);
