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

test(
  "projects can be deleted without removing the permanent Scratchpad or project files",
  { timeout: 60000 },
  async (t) => {
    const dir = resolve(".test-data", "projects-" + randomUUID());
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
    });
    await until(async () => {
      config = JSON.parse(await readFile(join(dir, "service.json"), "utf8"));
      const r = await fetch(`http://127.0.0.1:${config.port}/health`, {
        headers: { Authorization: "Bearer " + config.token },
        signal: AbortSignal.timeout(1000),
      });
      return r.ok;
    });

    const scratch = (await call("snapshot")).projects[0];
    assert.equal(scratch.scratch, true);
    await assert.rejects(call("project.delete", { id: scratch.id }), /permanent/);
    const first = await call("project.create", { name: "First", root: scratch.root });
    const child = await call("project.create", { name: "Child", root: scratch.root, parentId: first.id });
    const removed = await call("project.delete", { id: first.id });
    assert.equal(removed.replacementId, scratch.id);
    let snap = await call("snapshot");
    assert.equal(snap.projects.some((p) => p.id === first.id), false);
    assert.equal(snap.projects.find((p) => p.id === child.id).parentId, undefined);
    await call("project.delete", { id: child.id });
    snap = await call("snapshot");
    assert.deepEqual(snap.projects.map((p) => p.id), [scratch.id]);
    assert.equal(snap.projects[0].root, scratch.root);

  },
);
