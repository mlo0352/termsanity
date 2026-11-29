import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { requireGuiIsolation } from "./gui-isolation.mjs";
import { toolingService, until } from "./tooling-helper.mjs";

// The installed, unmodified Freebuff TUI talks only to a synthetic loopback
// account/model. This proves terminal paste/submission/response, not inference
// by Freebuff's production model or access to its production account service.
test(
  "real Freebuff TUI accepts automatic multiline delivery and returns its response",
  { timeout: 150000 },
  async (t) => {
    requireGuiIsolation({ physicalInput: true });
    const dir = resolve(".test-data", "freebuff-tui-" + randomUUID());
    const config = join(dir, "config");
    await mkdir(config, { recursive: true });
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
    const model = "anthropic/claude-sonnet-4.5";
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks).toString();
      requests.push({ method: req.method, path: req.url, body });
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
        send({ role: "assistant", content: "FREEBUFF_TUI_" });
        await new Promise((r) => setTimeout(r, 2000));
        send({ content: "RESPONSE_OK" });
        send({}, "stop");
        res.end("data: [DONE]\n\n");
      } else if (path === "/api/v1/me")
        json({
          id: "termsanity-fixture",
          email: "fixture@example.invalid",
          name: "Terminal fixture",
          credits: 10000,
        });
      else if (path.includes("freebuff/session"))
        json({
          status: "active",
          accessTier: "full",
          model,
          instanceId: "fixture-instance",
          admittedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          remainingMs: 3600000,
        });
      else if (path.includes("catalog")) json({ error: "legacy fixture" }, 404);
      else if (path.includes("/agents/"))
        json({
          version: "1.0.0",
          data: {
            id: "base",
            displayName: "Fixture agent",
            model,
            systemPrompt: "Answer the user.",
            instructionsPrompt: "Answer the user.",
            toolNames: [],
          },
        });
      else if (path === "/api/v1/agent-runs")
        json({ runId: "fixture-run-" + requests.length });
      else json({ success: true, credits: 10000, usage: 0 });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const s = await toolingService(t, "freebuff-tui", dir, {
      FREEBUFF_CONFIG_DIR: config,
      NEXT_PUBLIC_CODEBUFF_APP_URL: origin,
      NEXT_PUBLIC_FREEBUFF_APP_URL: origin,
      CODEBUFF_API_KEY: "loopback-only-fixture-token",
      DO_NOT_TRACK: "1",
    });
    const project = await s.rpc("project.create", {
      name: "Freebuff terminal fixture",
      root: dir,
    });
    const session = await s.rpc("session.create", {
      projectId: project.id,
      title: "Freebuff TUI",
      cwd: dir,
      executable: process.execPath,
      args: [],
      provider: "freebuff",
      adapter: "cli",
      cliAutomation: true,
    });
    let task;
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
        "Read this two-line prompt.\nReply with FREEBUFF_TUI_RESPONSE_OK without tools.";
      task = await s.rpc("task.create", {
        projectId: project.id,
        assigneeId: session.agentId,
        instructions: prompt,
        idempotencyKey: "freebuff-real-tui",
      });
      const done = await until(async () => {
        const state = await snapshot();
        return state.task?.status === "completed" && state;
      }, 50000);
      assert.match(done.task.result, /FREEBUFF_TUI_RESPONSE_OK/);
      assert.ok(completions >= 1, "the actual TUI requested a response");
      const submissions = requests.filter((v) =>
        v.path.includes("chat/completions"),
      );
      assert.ok(
        submissions.some(
          (v) =>
            v.body.includes("Read this two-line prompt.") &&
            v.body.includes("Reply with FREEBUFF_TUI_RESPONSE_OK"),
        ),
        "the TUI submitted both pasted lines",
      );
      console.log(
        "Actual Freebuff TUI + automatic paste + Enter + streamed loopback reply + completed task verified.",
      );
    } finally {
      await writeFile(
        join(dir, "verification.json"),
        JSON.stringify(
          {
            scope:
              "real Freebuff TUI; synthetic loopback account/model; no production inference",
            ...(await snapshot()),
            requests,
            completions,
          },
          null,
          2,
        ),
      );
      await writeFile(
        join(dir, "terminal.json"),
        JSON.stringify(await s.rpc("session.output", { id: session.id })),
      );
      console.log("Freebuff TUI evidence: " + dir);
    }
  },
);
