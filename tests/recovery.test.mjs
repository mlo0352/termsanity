import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, mkdir, open } from "node:fs/promises";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import { realpathSync } from "node:fs";

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const canonicalPath = (path) =>
  realpathSync.native(path).replace(/\\/g, "/").toLowerCase();
async function until(fn, timeout = 15000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await delay(80);
  }
  throw last || new Error("Timed out waiting for condition");
}
test(
  "Windows ConPTY recovery, durable tasks, security and consistent layouts",
  { timeout: 120000 },
  async (t) => {
    const dir = resolve(".test-data", "recovery-" + randomUUID());
    await mkdir(dir, { recursive: true });
    const log = await open(join(dir, "test.log"), "a");
    const supervisor = spawn(
      process.execPath,
      ["runtime/service.cjs", "--supervisor", "--data", dir],
      {
        windowsHide: true,
        env: { ...process.env, TERMSANITY_ROOT: process.cwd() },
        stdio: ["ignore", log.fd, log.fd],
      },
    );
    await log.close();
    let creds;
    async function discover(exclude) {
      return until(async () => {
        const d = JSON.parse(await readFile(join(dir, "service.json"), "utf8"));
        if (d.pid === exclude) return;
        const r = await fetch(`http://127.0.0.1:${d.port}/health`, {
          headers: { Authorization: `Bearer ${d.token}` },
          signal: AbortSignal.timeout(1000),
        });
        if (r.ok) {
          creds = d;
          return d;
        }
      });
    }
    await discover();
    const call = async (method, params = {}) => {
      const r = await fetch(`http://127.0.0.1:${creds.port}/rpc`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${creds.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ method, params }),
      });
      const b = await r.json();
      if (!r.ok) throw Object.assign(new Error(b.error), { status: r.status });
      return b.result;
    };
    const connections = [];
    const client = async (sid) => {
      const ws = new WebSocket(`ws://127.0.0.1:${creds.port}`);
      connections.push(ws);
      const received = [];
      ws.on("message", (m) => received.push(JSON.parse(m.toString())));
      await new Promise((r, j) => {
        ws.once("open", r);
        ws.once("error", j);
      });
      ws.send(JSON.stringify({ type: "auth", token: creds.token }));
      await until(() => received.some((m) => m.type === "ready"));
      ws.send(JSON.stringify({ type: "subscribe", id: sid }));
      ws.send(JSON.stringify({ type: "claim", id: sid }));
      await until(() => received.some((m) => m.type === "claimed"));
      return {
        ws,
        received,
        write: (data) =>
          ws.send(JSON.stringify({ type: "input", id: sid, data })),
        output: () =>
          received
            .filter((m) => ["output", "replay"].includes(m.type))
            .map((m) => m.data)
            .join(""),
      };
    };
    t.after(async () => {
      for (const ws of connections) ws.close();
      try {
        const snap = await call("snapshot");
        for (const s of snap.sessions) await call("session.stop", { id: s.id });
        await call("service.shutdown");
      } catch {}
      await until(() => supervisor.exitCode !== null, 5000).catch(() =>
        supervisor.kill(),
      );
    });
    let snap = await call("snapshot");
    const project = snap.projects[0];
    assert.equal(snap.agents.length, 0);
    // A new workspace starts empty, so this test creates its own shell.
    assert.equal(snap.sessions.length, 0);
    assert.equal(project.layout.type, "group");
    const shell = await call("session.create", {
      projectId: project.id,
      title: "PowerShell",
      executable: "powershell.exe",
      args: [],
      cwd: project.root,
      recovery: "relaunch",
    });
    for (const title of ["Architect", "Builder"])
      await call("session.create", {
        projectId: project.id,
        title,
        executable: shell.executable,
        args: [],
        cwd: project.root,
        recovery: "prompt",
        provider: "codex",
      });
    snap = await call("snapshot");
    const a = snap.agents[0],
      b = snap.agents[1];
    await t.test(
      "Unauthenticated requests and foreign origins are denied",
      async () => {
        assert.equal(
          (await fetch(`http://127.0.0.1:${creds.port}/health`)).status,
          401,
        );
        assert.equal(
          (
            await fetch(`http://127.0.0.1:${creds.port}/health`, {
              headers: {
                Authorization: `Bearer ${creds.token}`,
                Origin: "https://evil.invalid",
              },
            })
          ).status,
          403,
        );
      },
    );
    await t.test(
      "Task submission is idempotent; safe event fields redact secrets",
      async () => {
        const params = {
          projectId: project.id,
          assigneeId: a.id,
          instructions: "Review persistence test",
          idempotencyKey: "test-stable-key",
          source: "Integration test",
        };
        const first = await call("task.create", params),
          second = await call("task.create", params);
        assert.equal(first.id, second.id);
        await call("message.send", {
          projectId: project.id,
          to: a.id,
          text: "secret api_key=super-secret-test-value decision-audit-marker",
        });
        const events = await call("events.search", {
          projectId: project.id,
          q: "decision-audit-marker",
        });
        assert.equal(events.length, 1);
        assert.ok(events[0].text.includes("[REDACTED]"));
        assert.ok(!events[0].text.includes("super-secret-test-value"));
      },
    );
    await t.test(
      "Scoped MCP credentials enforce directed graph capabilities",
      async () => {
        await assert.rejects(
          call("edge.save", {
            projectId: project.id,
            source: a.id,
            target: b.id,
            capabilities: ["control"],
          }),
          /Terminal control is not available/,
        );
        const cred = await call("agent.token", { id: a.id });
        async function mcp(name, args) {
          const r = await fetch(cred.url, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${cred.token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name, arguments: args },
            }),
          });
          return r.json();
        }
        const args = {
          project_id: project.id,
          agent_id: b.id,
          instructions: "Scoped delegation test",
          idempotency_key: "scope-test",
        };
        assert.match(
          (await mcp("assign_task", args)).error.message,
          /does not grant delegate/,
        );
        await call("edge.save", {
          projectId: project.id,
          source: a.id,
          target: b.id,
          capabilities: ["observe", "delegate"],
        });
        assert.ok((await mcp("assign_task", args)).result);
        assert.ok(
          (
            await mcp("send_message", {
              project_id: project.id,
              to_agent_id: b.id,
              text: "Not authorized",
            })
          ).error,
        );
        const tasks = await call("task.list", { projectId: project.id });
        assert.ok(
          (
            await mcp("submit_result", {
              task_id: tasks.find((t) => t.assigneeId === a.id).id,
              summary: "Own task result",
            })
          ).result,
        );
        assert.match(
          (
            await mcp("submit_result", {
              task_id: tasks.find((t) => t.assigneeId === b.id).id,
              summary: "Forged result",
            })
          ).error.message,
          /Only the assignee/,
        );
      },
    );
    await t.test(
      "Layout revision guards reject stale multi-window writes",
      async () => {
        const next = {
          id: randomUUID(),
          type: "split",
          direction: "row",
          ratio: 0.57,
          children: [
            structuredClone(project.layout),
            { id: randomUUID(), type: "group", tabs: [], active: "" },
          ],
        };
        const p = await call("layout.save", {
          projectId: project.id,
          revision: project.revision,
          layout: next,
        });
        assert.equal(p.revision, project.revision + 1);
        await assert.rejects(
          call("layout.save", {
            projectId: project.id,
            revision: project.revision,
            layout: project.layout,
          }),
          (e) => e.status === 409,
        );
      },
    );
    await t.test(
      "Named layouts persist and reject another project session reference",
      async () => {
        // Ownership is proven by a session reference, and new projects start
        // with no tabs, so this layout references the shell created above.
        const current = (await call("snapshot")).projects.find(
          (p) => p.id === project.id,
        );
        const tabId = crypto.randomUUID();
        const layout = {
          id: current.layout.id,
          type: "group",
          tabs: [
            {
              id: tabId,
              kind: "terminal",
              title: "PowerShell",
              subjectId: shell.id,
            },
          ],
          active: tabId,
        };
        const saved = await call("layout-template.save", {
          projectId: project.id,
          name: "My working layout",
          layout,
        });
        assert.equal(saved.name, "My working layout");
        assert.equal((await call("snapshot")).savedLayouts.length, 1);
        const other = await call("project.create", {
          name: "Other project",
          root: project.root,
        });
        await assert.rejects(
          call("layout-template.save", {
            projectId: other.id,
            name: "Invalid cross-project layout",
            layout,
          }),
          /different project/,
        );
        await call("layout-template.delete", { id: saved.id });
        assert.equal((await call("snapshot")).savedLayouts.length, 0);
      },
    );
    let shellPid, firstClient, devSession;
    await t.test(
      "Real interactive shells handle UTF-8, cwd hooks and output",
      async () => {
        const started = await call("session.start", { id: shell.id });
        firstClient = await client(shell.id);
        firstClient.write("[Console]::WriteLine('PTY-READY-λ')\r");
        await until(() => firstClient.output().includes("PTY-READY-λ"));
        firstClient.write("Set-Location $env:TEMP\r");
        await until(async () => {
          const s = (await call("snapshot")).sessions.find(
            (s) => s.id === shell.id,
          );
          return (
            s.lastCwd &&
            canonicalPath(s.lastCwd) === canonicalPath(process.env.TEMP)
          );
        });
        shellPid = (await call("snapshot")).sessions.find(
          (s) => s.id === shell.id,
        ).pid;
        assert.ok(shellPid);
        devSession = await call("session.create", {
          projectId: project.id,
          title: "Long-running job",
          executable: shell.executable,
          args: [],
          cwd: project.root,
          recovery: "prompt",
        });
        await call("session.start", { id: devSession.id });
        const dev = await client(devSession.id);
        dev.write(
          "while ($true) { [Console]::WriteLine('HEARTBEAT'); Start-Sleep -Milliseconds 250 }\r",
        );
        await until(() => dev.output().split("HEARTBEAT").length > 3);
        const third = await call("session.create", {
          projectId: project.id,
          title: "Third shell",
          executable: shell.executable,
          args: [],
          cwd: project.root,
          recovery: "prompt",
        });
        await call("session.start", { id: third.id });
      },
    );
    await t.test(
      "Closing a UI connection preserves shell process and running job",
      async () => {
        firstClient.ws.close();
        await delay(200);
        const ui = await client(shell.id);
        assert.equal(
          (await call("snapshot")).sessions.find((s) => s.id === shell.id).pid,
          shellPid,
        );
        ui.write("[Console]::WriteLine('UI-REATTACHED')\r");
        await until(() => ui.output().includes("UI-REATTACHED"));
        assert.equal(
          (await call("snapshot")).sessions.find((s) => s.id === devSession.id)
            .state,
          "running",
        );
        ui.ws.close();
      },
    );
    await t.test(
      "Killing controller reattaches surviving hosts and interrupts active tasks",
      async () => {
        const task = await call("task.create", {
          projectId: project.id,
          assigneeId: a.id,
          instructions: "Interrupted test task",
          idempotencyKey: randomUUID(),
          source: "Test",
        });
        await call("task.update", { id: task.id, status: "running" });
        const previous = creds.pid;
        process.kill(previous);
        await discover(previous);
        await until(
          async () =>
            (await call("snapshot")).sessions.find((s) => s.id === shell.id)
              .state === "running",
        );
        assert.equal(
          (await call("snapshot")).sessions.find((s) => s.id === shell.id).pid,
          shellPid,
        );
        assert.equal(
          (await call("task.list", { projectId: project.id })).find(
            (t) => t.id === task.id,
          ).status,
          "interrupted",
        );
        const ui = await client(shell.id);
        ui.write("[Console]::WriteLine('CONTROLLER-REATTACHED')\r");
        await until(() => ui.output().includes("CONTROLLER-REATTACHED"));
        ui.ws.close();
        assert.ok(
          (
            await call("events.search", {
              projectId: project.id,
              q: "decision-audit-marker",
            })
          ).length,
        );
        assert.equal(
          (await call("snapshot")).projects.find((p) => p.id === project.id)
            .layout.ratio,
          0.57,
        );
      },
    );
    await t.test(
      "A failed terminal host is isolated from other sessions",
      async () => {
        const cfg = JSON.parse(
          await readFile(join(dir, "hosts", devSession.id + ".json"), "utf8"),
        );
        process.kill(cfg.pid);
        await until(
          async () =>
            (await call("snapshot")).sessions.find(
              (s) => s.id === devSession.id,
            ).state === "interrupted",
        );
        assert.equal(
          (await call("snapshot")).sessions.find((s) => s.id === shell.id)
            .state,
          "running",
        );
        await call("session.start", { id: devSession.id });
        assert.notEqual(
          (await call("snapshot")).sessions.find((s) => s.id === devSession.id)
            .pid,
          cfg.childPid,
        );
      },
    );
    await t.test(
      "YAML preview and consistent SQLite backup are usable",
      async () => {
        const yaml = await call("yaml.export", { projectId: project.id });
        assert.ok(!yaml.includes(creds.token));
        const preview = await call("yaml.preview", { yaml });
        assert.equal(preview.projectId, project.id);
        await call("yaml.import", { yaml, revision: preview.revision });
        const file = await call("backup");
        assert.ok(
          (await readFile(file)).subarray(0, 15).toString() ===
            "SQLite format 3",
        );
      },
    );
    await t.test(
      "File log viewer tails bounded text and observes appended lines",
      async () => {
        const path = join(dir, "app.log");
        await writeFile(path, "first line\n");
        const logId = randomUUID();
        await call("log.configure", { id: logId, projectId: project.id, path });
        assert.match(
          (await call("log.read", { id: logId })).text,
          /first line/,
        );
        await writeFile(path, "second line\n", { flag: "a" });
        assert.match(
          (await call("log.read", { id: logId })).text,
          /second line/,
        );
        await writeFile(path, "x".repeat(256 * 1024));
        const tail = await call("log.read", { id: logId });
        assert.equal(tail.text.length, 128 * 1024);
        assert.equal(tail.truncated, true);
      },
    );
    await t.test("Normal process exit can start a fresh shell", async () => {
      const s = await call("session.create", {
        projectId: project.id,
        title: "Exit test",
        executable: "cmd.exe",
        args: ["/c", "echo normal-exit-marker"],
        cwd: project.root,
        recovery: "never",
      });
      await call("session.start", { id: s.id });
      await until(
        async () =>
          (await call("snapshot")).sessions.find((x) => x.id === s.id).state ===
          "exited",
      );
      await call("session.start", { id: s.id });
      await until(
        async () =>
          (await call("snapshot")).sessions.find((x) => x.id === s.id).state ===
          "exited",
      );
    });
    await t.test(
      "Simulated loss of OS processes relaunches eligible shells with an accurate marker",
      async () => {
        const previous = creds.pid;
        for (const s of (await call("snapshot")).sessions) {
          try {
            const cfg = JSON.parse(
              await readFile(join(dir, "hosts", s.id + ".json"), "utf8"),
            );
            if (cfg.pid) process.kill(cfg.pid);
          } catch {}
        }
        process.kill(previous);
        await discover(previous);
        const recovered = await until(async () => {
          const s = (await call("snapshot")).sessions.find(
            (s) => s.id === shell.id,
          );
          return s.state === "running" ? s : null;
        });
        assert.equal(recovered.restarted, true);
        assert.notEqual(recovered.pid, shellPid);
        assert.equal(
          canonicalPath(recovered.lastCwd),
          canonicalPath(process.env.TEMP),
        );
        assert.ok(
          (
            await call("events.search", {
              projectId: project.id,
              type: "terminal.restarted",
            })
          ).length,
        );
      },
    );
  },
);
