import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { mkdir, readFile, writeFile, cp, utimes } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { requireGuiIsolation } from "./gui-isolation.mjs";
import { toolingService, until } from "./tooling-helper.mjs";
import xterm from "@xterm/headless";

// The installed, unmodified Freebuff TUI talks only to a synthetic loopback
// account/model. This proves terminal paste/submission/response, not inference
// by Freebuff's production model or access to its production account service.
test(
  "real Freebuff TUI accepts automatic multiline delivery and returns its response",
  { timeout: 240000 },
  async (t) => {
    requireGuiIsolation({ physicalInput: true });
    const dir = resolve(".test-data", "freebuff-tui-" + randomUUID());
    const config = join(dir, "config");
    const workspace = join(dir, "workspace");
    await mkdir(config, { recursive: true });
    await mkdir(workspace, { recursive: true });
    const git = spawnSync("git", ["init", workspace], {
      windowsHide: true,
      encoding: "utf8",
    });
    assert.equal(git.status, 0, git.stderr);
    await writeFile(
      join(config, "credentials.json"),
      JSON.stringify({
        default: {
          id: "termsanity-fixture",
          name: "Terminal fixture",
          email: "fixture@example.invalid",
          authToken: "loopback-only-fixture-token",
        },
      }),
    );
    const requests = [];
    let completions = 0;
    let admission = { status: "none", accessTier: "full" };
    const reply = "FREEBUFF_REPLY_" + randomUUID().replaceAll("-", "");
    const model = "anthropic/claude-sonnet-4.5";
    const handler = async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks).toString();
      requests.push({
        method: req.method,
        path: req.url,
        tls: !!req.socket.encrypted,
        body,
      });
      const path = new URL(req.url, "http://localhost").pathname;
      const json = (data, status = 200) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(data));
      };
      if (path.includes("chat/completions")) {
        completions++;
        res.writeHead(200, { "content-type": "text/event-stream" });
        const send = (delta, finish_reason = null) =>
          res.write(
            "data: " +
              JSON.stringify({
                id: "fixture-completion",
                object: "chat.completion.chunk",
                created: 1,
                model,
                choices: [{ index: 0, delta, finish_reason }],
              }) +
              "\n\n",
          );
        send({ role: "assistant", content: reply.slice(0, 15) });
        await new Promise((r) => setTimeout(r, 2000));
        send({ content: reply.slice(15) });
        send({}, "stop");
        res.end("data: [DONE]\n\n");
      } else if (path === "/api/healthz") json({ status: "ok" });
      else if (path === "/api/v1/me")
        json({
          id: "termsanity-fixture",
          email: "fixture@example.invalid",
          name: "Terminal fixture",
          credits: 10000,
        });
      else if (path.includes("freebuff/session")) {
        if (req.method === "POST")
          admission = {
            status: "active",
            accessTier: "full",
            model: req.headers["x-freebuff-model"] || model,
            instanceId:
              req.headers["x-freebuff-instance-id"] || "fixture-instance",
            admittedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 3600000).toISOString(),
            remainingMs: 3600000,
          };
        json(admission);
      } else if (path.includes("catalog"))
        json({ error: "legacy fixture" }, 404);
      else if (path.includes("/agents/"))
        json({
          version: "1.0.0",
          data: {
            id: "base",
            displayName: "Fixture agent",
            model,
            systemPrompt: "Answer the user.",
            instructionsPrompt: "Answer the user.",
            stepPrompt: "",
            toolNames: [],
          },
        });
      else if (path === "/api/v1/agent-runs")
        json({ runId: "fixture-run-" + requests.length });
      else json({ success: true, credits: 10000, usage: 0 });
    };
    const server = createServer(handler);
    const certFile = resolve(".test-data/freebuff-tls/cert.pem");
    const httpsServer = createHttpsServer(
      {
        cert: await readFile(certFile),
        key: await readFile(resolve(".test-data/freebuff-tls/key.pem")),
      },
      handler,
    );
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    t.after(() => {
      server.closeAllConnections();
      server.close();
      httpsServer.closeAllConnections();
      httpsServer.close();
    });
    const hostsFile = join(
      process.env.SystemRoot,
      "System32/drivers/etc/hosts",
    );
    const oldHosts = await readFile(hostsFile);
    t.after(() => writeFile(hostsFile, oldHosts));
    await writeFile(
      hostsFile,
      Buffer.concat([
        oldHosts,
        Buffer.from(
          "\n127.0.0.1 codebuff.com freebuff.com www.codebuff.com www.freebuff.com\n",
        ),
      ]),
    );
    await new Promise((r, reject) => {
      httpsServer.once("error", reject);
      httpsServer.listen(443, "127.0.0.1", r);
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const s = await toolingService(t, "freebuff-tui", dir, {
      FREEBUFF_CONFIG_DIR: config,
      NEXT_PUBLIC_CODEBUFF_APP_URL: origin,
      NEXT_PUBLIC_FREEBUFF_APP_URL: origin,
      CODEBUFF_API_KEY: "loopback-only-fixture-token",
      NODE_EXTRA_CA_CERTS: certFile,
      SSL_CERT_FILE: certFile,
      DO_NOT_TRACK: "1",
    });
    const project = await s.rpc("project.create", {
      name: "Freebuff terminal fixture",
      root: workspace,
    });
    const session = await s.rpc("session.create", {
      projectId: project.id,
      title: "Freebuff TUI",
      cwd: workspace,
      executable: process.execPath,
      args: [],
      provider: "freebuff",
      adapter: "cli",
      cliAutomation: true,
    });
    let task;
    let recoveryProof;
    let passed = false;
    const snapshot = async () => {
      const snap = await s.rpc("snapshot");
      return {
        session: snap.sessions.find((v) => v.id === session.id),
        task: snap.tasks.find((v) => v.id === task?.id),
        deliveries: snap.deliveries,
      };
    };
    try {
      await s.rpc("session.launchAgent", { id: session.id });
      await until(async () => {
        const state = await snapshot();
        if (state.session.state === "error") throw Error(state.session.error);
        return state.session.cli?.state === "ready";
      }, 65000);
      const prompt =
        "Read this two-line prompt.\nConfirm receipt without using tools.";
      task = await s.rpc("task.create", {
        projectId: project.id,
        assigneeId: session.agentId,
        instructions: prompt,
        idempotencyKey: "freebuff-real-tui",
      });
      const done = await until(async () => {
        const state = await snapshot();
        return (
          ["completed", "failed", "interrupted"].includes(state.task?.status) &&
          state
        );
      }, 50000);
      assert.equal(done.task.status, "completed", done.task.result);
      assert.ok(
        done.task.result.includes(reply),
        "the result contains the response nonce, which never appeared in the prompt",
      );
      assert.ok(completions >= 1, "the actual TUI requested a response");
      const submissions = requests.filter((v) =>
        v.path.includes("chat/completions"),
      );
      assert.ok(
        submissions.some(
          (v) =>
            v.body.includes("Read this two-line prompt.") &&
            v.body.includes("Confirm receipt without using tools."),
        ),
        "the TUI submitted both pasted lines",
      );
      console.log(
        "Actual Freebuff TUI + automatic paste + Enter + streamed loopback reply + completed task verified.",
      );
      const originalId = await until(
        async () => (await snapshot()).session.conversation?.nativeId,
        20000,
      );
      assert.ok(originalId, "the actual child's native chat ID was recorded");
      await s.rpc("session.stop", { id: session.id });
      await until(async () => (await snapshot()).session.state === "stopped");
      await until(
        async () =>
          !(
            await s.rpc("session.conversationPreview", {
              id: session.id,
              nativeId: originalId,
            })
          ).conversation.active,
        25000,
      );
      const source = join(config, "projects", "workspace", "chats", originalId);
      const decoyId = "2099-01-01T00-00-00.000Z",
        decoy = join(config, "projects", "workspace", "chats", decoyId);
      await cp(source, decoy, { recursive: true });
      for (const name of ["chat-messages.json", "run-state.json"]) {
        const file = join(decoy, name);
        await writeFile(
          file,
          (await readFile(file, "utf8")).replaceAll(reply, "WRONG_RECENT_CHAT"),
        );
        const future = new Date(Date.now() + 120000);
        await utimes(file, future, future);
      }
      admission = { status: "none", accessTier: "full" };
      const requestsBeforeResume = completions;
      await s.rpc("session.launchAgent", {
        id: session.id,
        intent: "resume",
        nativeId: originalId,
      });
      await until(
        async () =>
          (await snapshot()).session.resumeRequest?.state === "confirmed",
        30000,
      );
      await until(
        async () => (await snapshot()).session.cli?.state === "ready",
        30000,
      );
      const resumedEpoch = (await snapshot()).session.cli.epoch;
      const transcript = await until(async () => {
        const frame = JSON.parse(
          await readFile(
            join(dir, "hosts", session.id + ".output.json"),
            "utf8",
          ),
        );
        if (
          frame.epoch !== resumedEpoch ||
          !Number.isInteger(frame.currentStart)
        )
          return false;
        const terminal = new xterm.Terminal({
          cols: 100,
          rows: 30,
          scrollback: 1000,
          allowProposedApi: true,
        });
        try {
          await new Promise((resolve) =>
            terminal.write(frame.data.slice(frame.currentStart), resolve),
          );
          const text = Array.from(
            { length: terminal.buffer.active.length },
            (_, i) =>
              terminal.buffer.active.getLine(i)?.translateToString(true) || "",
          ).join("\n");
          return text.includes(reply) && text;
        } finally {
          terminal.dispose();
        }
      }, 20000);
      assert.ok(
        transcript.includes(reply),
        "the real CLI rendered the original saved response",
      );
      assert.ok(
        !transcript.includes("WRONG_RECENT_CHAT"),
        "the newer decoy was not selected",
      );
      assert.equal(
        completions,
        requestsBeforeResume,
        "resuming does not replay a model prompt",
      );
      assert.equal(
        (await snapshot()).session.conversation.nativeId,
        originalId,
      );
      console.log(
        "Actual Freebuff exact resume restored the original chat, rejected a newer decoy and submitted no model prompt.",
      );
      recoveryProof = {
        originalId,
        decoyId,
        renderedFromCurrentEpochOnly: true,
        restoredOriginalReply: true,
        modelRequestsOnResume: completions - requestsBeforeResume,
      };
      passed = true;
    } finally {
      const state = await snapshot();
      const output = await s.rpc("session.output", { id: session.id });
      await writeFile(
        join(dir, "verification.json"),
        JSON.stringify(
          {
            scope:
              "real Freebuff TUI; synthetic loopback account/model; no production inference",
            ...state,
            requests,
            completions,
            recoveryProof,
          },
          null,
          2,
        ),
      );
      await writeFile(join(dir, "terminal.json"), JSON.stringify(output));
      if (!passed) {
        console.log(
          "Freebuff failure state: " +
            JSON.stringify({
              cli: state.session.cli,
              task: state.task,
              completions,
              requests: requests.map((v) => ({
                method: v.method,
                path: v.path,
                tls: v.tls,
              })),
            }),
        );
        const view = new xterm.Terminal({
          cols: 100,
          rows: 30,
          scrollback: 400,
          allowProposedApi: true,
        });
        await new Promise((r) => view.write(output.data, r));
        for (let i = 0; i < view.rows; i++)
          console.log(
            view.buffer.active
              .getLine(view.buffer.active.viewportY + i)
              ?.translateToString(true),
          );
        view.dispose();
      }
      console.log("Freebuff TUI evidence: " + dir);
    }
  },
);
