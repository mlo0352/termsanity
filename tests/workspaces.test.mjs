import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import { toolingService, until } from "./tooling-helper.mjs";
const groups = (l) => (l.type === "group" ? [l] : l.children.flatMap(groups));

test(
  "parent/sub-project connections route real MCP messages and tasks both ways and revoke on detachment",
  { timeout: 60000 },
  async (t) => {
    const s = await toolingService(t, "project-tree");
    const scratch = (await s.rpc("snapshot")).projects[0];
    assert.equal(
      (await s.rpc("project.create", { name: "Scratchpad", scratch: true })).id,
      scratch.id,
    );
    const parent = await s.rpc("project.create", {
      name: "Parent",
      root: scratch.root,
    });
    const child = await s.rpc("project.create", {
      name: "Child",
      root: scratch.root,
      parentId: parent.id,
    });
    const unrelated = await s.rpc("project.create", {
      name: "Other",
      root: scratch.root,
    });
    await assert.rejects(
      s.rpc("project.update", { id: parent.id, parentId: child.id }),
      /contain itself/,
    );
    await assert.rejects(
      s.rpc("project.create", {
        name: "Bad",
        root: scratch.root,
        parentId: scratch.id,
      }),
      /outside projects/,
    );
    const a = await s.rpc("session.create", {
      projectId: parent.id,
      title: "Parent agent",
      executable: "codex",
      args: [],
      cwd: parent.root,
      provider: "codex",
      adapter: "cli",
    });
    const b = await s.rpc("session.create", {
      projectId: child.id,
      title: "Child agent",
      executable: "codex",
      args: [],
      cwd: child.root,
      provider: "codex",
      adapter: "cli",
    });
    const c = await s.rpc("session.create", {
      projectId: unrelated.id,
      title: "Other agent",
      executable: "codex",
      args: [],
      cwd: unrelated.root,
      provider: "codex",
      adapter: "cli",
    });
    const ac = await s.rpc("agent.token", { id: a.agentId }),
      bc = await s.rpc("agent.token", { id: b.agentId });
    await assert.rejects(
      s.mcp(ac.token, "send_message", {
        project_id: parent.id,
        to_agent_id: b.agentId,
        text: "Must be denied",
      }),
      /grant message/,
    );
    await s.rpc("edge.save", {
      projectId: parent.id,
      source: a.agentId,
      target: b.agentId,
      capabilities: ["observe", "message", "delegate"],
    });
    const message = await s.mcp(ac.token, "send_message", {
      project_id: parent.id,
      to_agent_id: b.agentId,
      text: "Child: review",
      idempotency_key: "child-message",
    });
    assert.equal(message.projectId, child.id);
    assert.equal(message.status, "queued");
    const task = await s.mcp(ac.token, "assign_task", {
      project_id: parent.id,
      agent_id: b.agentId,
      instructions: "Child task",
      idempotency_key: "child-task",
    });
    assert.equal(task.projectId, child.id);
    const listedTasks = await s.mcp(ac.token, "list_tasks", {
      project_id: parent.id,
    });
    assert.ok(listedTasks.some((t) => t.id === task.id));
    const submission = join(s.dir, "child-submissions.jsonl");
    const receiver = await s.rpc("session.create", {
      projectId: child.id,
      title: "Receiving child CLI",
      cwd: child.root,
      executable: process.execPath,
      args: [
        resolve("tests/fixtures/interactive-agent.cjs"),
        submission,
        "180",
      ],
      provider: "generic",
      adapter: "cli",
      cliAutomation: true,
    });
    await s.rpc("session.launchAgent", { id: receiver.id });
    await s.rpc("edge.save", {
      projectId: parent.id,
      source: a.agentId,
      target: receiver.agentId,
      capabilities: ["message"],
    });
    const actual = await s.mcp(ac.token, "send_message", {
      project_id: parent.id,
      to_agent_id: receiver.agentId,
      text: "Parent to child: deliver and submit",
    });
    const completed = await until(async () =>
      (await s.rpc("snapshot")).messages.find(
        (m) => m.id === actual.id && m.status === "completed",
      ),
    );
    assert.match(
      completed.reply,
      /ACK: \[TermSanity message[\s\S]*From: Parent agent[\s\S]*Parent to child/,
    );
    assert.match(
      JSON.parse((await readFile(submission, "utf8")).trim()),
      /From: Parent agent\n\nParent to child: deliver and submit$/,
    );
    await assert.rejects(
      s.mcp(bc.token, "send_message", {
        project_id: child.id,
        to_agent_id: a.agentId,
        text: "Reverse denied",
      }),
      /grant message/,
    );
    await s.rpc("edge.save", {
      projectId: child.id,
      source: b.agentId,
      target: a.agentId,
      capabilities: ["message", "observe"],
    });
    const reply = await s.mcp(bc.token, "send_message", {
      project_id: child.id,
      to_agent_id: a.agentId,
      text: "Parent: done",
    });
    assert.equal(reply.projectId, parent.id);
    const listed = await s.mcp(ac.token, "list_agents", {
      project_id: parent.id,
    });
    assert.ok(
      listed.some((x) => x.id === b.agentId && x.projectName === "Child"),
    );
    assert.equal(
      listed.some((x) => x.id === c.agentId),
      false,
    );
    const output = await s.mcp(ac.token, "read_terminal", {
      terminal_id: b.agentId,
    });
    assert.equal(output.projectId, child.id);
    assert.equal(output.untrusted, true);
    await assert.rejects(
      s.rpc("edge.save", {
        projectId: parent.id,
        source: a.agentId,
        target: c.agentId,
        capabilities: ["message"],
      }),
      /parent\/sub-projects/,
    );
    await s.rpc("project.update", { id: child.id, parentId: null });
    await assert.rejects(
      s.mcp(ac.token, "send_message", {
        to_agent_id: b.agentId,
        text: "Detached",
      }),
      /unrelated/,
    );
    assert.equal((await s.rpc("snapshot")).edges.length, 0);
  },
);

test(
  "moves validate first, migrate durable input and files, support same-workspace panes, and restart a real shell in the new cwd",
  { timeout: 60000 },
  async (t) => {
    const s = await toolingService(t, "workspace-move");
    let snap = await s.rpc("snapshot");
    const scratch = snap.projects[0];
    const root = join(s.dir, "destination");
    await mkdir(root);
    const target = await s.rpc("project.create", { name: "Destination", root });
    const session = await s.rpc("session.create", {
      projectId: scratch.id,
      title: "Experiments",
      cwd: scratch.root,
      executable: process.platform === "win32" ? "cmd.exe" : "/bin/sh",
      args: [],
      recovery: "never",
    });
    const tab = {
      id: randomUUID(),
      title: session.title,
      kind: "terminal",
      subjectId: session.id,
    };
    await writeFile(join(session.cwd, "work.txt"), "keep every byte\n");
    await mkdir(join(session.cwd, ".hidden"));
    await writeFile(join(session.cwd, ".hidden", "state"), "hidden work");
    await s.rpc("layout.save", {
      projectId: scratch.id,
      revision: scratch.revision,
      layout: { ...scratch.layout, tabs: [tab], active: tab.id },
    });
    await s.rpc("draft.save", {
      id: session.id,
      text: "Pending composer",
      requestId: randomUUID(),
      attachments: [
        { path: join(session.cwd, "work.txt"), name: "work.txt", kind: "file" },
      ],
      updatedAt: new Date().toISOString(),
    });
    await s.rpc("outbox.add", {
      sessionId: session.id,
      text: "Pending instruction",
    });
    await assert.rejects(
      s.rpc("tab.move", {
        from: scratch.id,
        to: target.id,
        tabId: tab.id,
        groupId: randomUUID(),
      }),
      /destination pane/,
    );
    assert.equal(existsSync(session.cwd), true);
    assert.equal(
      await readFile(join(session.cwd, "work.txt"), "utf8"),
      "keep every byte\n",
    );
    await s.rpc("session.start", { id: session.id });
    const before = (await s.rpc("snapshot")).sessions.find(
      (x) => x.id === session.id,
    );
    await assert.rejects(
      s.rpc("tab.move", {
        from: scratch.id,
        to: target.id,
        tabId: tab.id,
        restart: false,
      }),
      /must restart/,
    );
    assert.equal(
      (await s.rpc("snapshot")).sessions.find((x) => x.id === session.id).pid,
      before.pid,
    );
    // Colliding directory must remain intact; the moving tab gets a new name.
    await mkdir(join(root, "experiments"));
    await writeFile(join(root, "experiments", "unrelated"), "do not overwrite");
    const moved = await s.rpc("tab.move", {
      from: scratch.id,
      to: target.id,
      tabId: tab.id,
      restart: true,
    });
    assert.equal(moved.movedFiles, join(root, "experiments-2"));
    assert.equal(existsSync(session.cwd), false);
    assert.equal(
      await readFile(join(moved.cwd, ".hidden", "state"), "utf8"),
      "hidden work",
    );
    assert.equal(
      await readFile(join(root, "experiments", "unrelated"), "utf8"),
      "do not overwrite",
    );
    snap = await s.rpc("snapshot");
    const after = snap.sessions.find((x) => x.id === session.id);
    assert.equal(after.state, "running");
    assert.notEqual(after.pid, before.pid);
    assert.equal(
      snap.composerDrafts.find((x) => x.id === session.id).projectId,
      target.id,
    );
    assert.equal(
      snap.composerDrafts.find((x) => x.id === session.id).attachments[0].path,
      join(moved.cwd, "work.txt"),
    );
    assert.ok(
      snap.outbox.some(
        (x) =>
          x.sessionId === session.id &&
          x.projectId === target.id &&
          x.text === "Pending instruction",
      ),
    );
    const cfg = JSON.parse(
      await readFile(join(s.dir, "hosts", session.id + ".json"), "utf8"),
    );
    const ws = new WebSocket(`ws://127.0.0.1:${cfg.port}`, {
      headers: { Authorization: "Bearer " + cfg.token },
    });
    await new Promise((r) => ws.once("open", r));
    ws.send(
      JSON.stringify({
        type: "input",
        data:
          process.platform === "win32"
            ? "echo MOVE_CWD & cd\r"
            : "printf MOVE_CWD; pwd\r",
      }),
    );
    await until(async () =>
      (await s.rpc("session.output", { id: session.id })).data.includes(
        moved.cwd,
      ),
    );
    ws.close();
    const same = await s.rpc("tab.move", {
      from: target.id,
      to: target.id,
      tabId: tab.id,
      newPane: "column",
    });
    snap = await s.rpc("snapshot");
    assert.equal(
      groups(snap.projects.find((p) => p.id === target.id).layout).length,
      2,
    );
    assert.equal(snap.sessions.find((x) => x.id === session.id).pid, after.pid);
    assert.notEqual(same.groupId, groups(target.layout)[0].id);
  },
);
