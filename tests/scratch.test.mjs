import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { randomUUID as uuid } from "node:crypto";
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
const groups = (node) =>
  node.type === "group" ? [node] : node.children.flatMap(groups);

test(
  "a scratchpad is usable without a folder and its tabs move with their files",
  { timeout: 90000 },
  async (t) => {
    const dir = resolve(".test-data", "scratch-" + uuid());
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
        await call("service.shutdown");
      } catch {}
      await sleep(400);
      supervisor.kill();
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    });
    await until(async () => {
      config = JSON.parse(await readFile(join(dir, "service.json"), "utf8"));
      const r = await fetch(`http://127.0.0.1:${config.port}/health`, {
        headers: { Authorization: "Bearer " + config.token },
        signal: AbortSignal.timeout(1000),
      });
      return r.ok;
    });

    // A fresh workspace opens a scratchpad, not a folder chooser.
    let snap = await call("snapshot");
    const scratch = snap.projects[0];
    assert.equal(scratch.scratch, true);
    assert.ok(scratch.root.startsWith(join(dir, "scratch")));
    assert.ok(existsSync(scratch.root));

    const appDir = join(dir, "app");
    await mkdir(appDir, { recursive: true });
    const app = await call("project.create", {
      name: "App",
      root: appDir,
    });
    assert.notEqual(app.scratch, true);

    // Each scratch tab owns a folder, so its work has somewhere to travel from.
    const notes = await call("session.create", {
      projectId: scratch.id,
      title: "notes",
      executable: process.platform === "win32" ? "cmd.exe" : "/bin/sh",
      args: [],
      cwd: scratch.root,
      recovery: "never",
    });
    assert.notEqual(notes.cwd, scratch.root);
    assert.ok(notes.cwd.startsWith(scratch.root));
    await writeFile(join(notes.cwd, "hello.txt"), "scratch work");

    const tabId = uuid();
    const savedScratch = await call("layout.save", {
      projectId: scratch.id,
      revision: scratch.revision,
      layout: {
        id: uuid(),
        type: "group",
        tabs: [{ id: tabId, kind: "terminal", title: "notes", subjectId: notes.id }],
        active: tabId,
      },
    });

    const moved = await call("tab.move", {
      from: scratch.id,
      to: app.id,
      tabId,
      restart: true,
    });
    assert.equal(moved.projectId, app.id);
    assert.equal(moved.movedFiles, join(appDir, "notes"));
    assert.equal(
      await readFile(join(appDir, "notes", "hello.txt"), "utf8"),
      "scratch work",
    );
    // The old folder is gone: this is a move, not a copy.
    assert.equal(existsSync(notes.cwd), false);

    snap = await call("snapshot");
    const movedSession = snap.sessions.find((s) => s.id === notes.id);
    assert.equal(movedSession.projectId, app.id);
    assert.equal(movedSession.cwd, join(appDir, "notes"));
    const appRow = snap.projects.find((p) => p.id === app.id);
    assert.equal(
      groups(appRow.layout).flatMap((g) => g.tabs.map((t) => t.id)).join(","),
      tabId,
    );
    // The target layout survives its own validation only if the session now
    // belongs to that project, which is the piece that used to block this.
    await call("layout.save", {
      projectId: app.id,
      revision: appRow.revision,
      layout: appRow.layout,
    });

    // An agent is a session too: its project, folder and credential follow it.
    const worker = await call("session.create", {
      projectId: scratch.id,
      title: "worker",
      executable: "codex",
      args: [],
      cwd: scratch.root,
      recovery: "never",
      provider: "codex",
      adapter: "cli",
    });
    snap = await call("snapshot");
    const agent = snap.agents.find((a) => a.terminalId === worker.id);
    assert.ok(agent);
    await call("agent.token", { id: agent.id });
    const workerTab = uuid();
    const freshScratch = snap.projects.find((p) => p.id === scratch.id);
    await call("layout.save", {
      projectId: scratch.id,
      revision: freshScratch.revision,
      layout: {
        id: uuid(),
        type: "group",
        tabs: [
          {
            id: workerTab,
            kind: "agent",
            title: "worker",
            subjectId: worker.id,
          },
        ],
        active: workerTab,
      },
    });
    const base = groups(appRow.layout)[0];
    const movedAgent = await call("tab.move", {
      from: scratch.id,
      to: app.id,
      tabId: workerTab,
      groupId: base.id,
      newPane: "row",
      restart: true,
    });
    assert.notEqual(movedAgent.groupId, base.id);
    snap = await call("snapshot");
    assert.equal(snap.agents.find((a) => a.id === agent.id).projectId, app.id);
    assert.equal(
      snap.sessions.find((s) => s.id === worker.id).cwd,
      join(appDir, "worker"),
    );
    const split = snap.projects.find((p) => p.id === app.id).layout;
    assert.equal(split.type, "split");
    assert.equal(groups(split).length, 2);
    // The rotated credential is scoped to the project the agent now works in.
    const rotated = await call("agent.token", { id: agent.id });
    assert.match(rotated.token, /^[a-f0-9]{64}$/);
    void savedScratch;
  },
);
