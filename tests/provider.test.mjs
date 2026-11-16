import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
test(
  "Codex structured transport handles initialization, approval, thread resume and interruption",
  { timeout: 15000 },
  async () => {
    await mkdir(".test-data", { recursive: true });
    const file = resolve(".test-data/provider-test.mjs");
    await build({
      entryPoints: ["service/provider.ts"],
      bundle: true,
      platform: "node",
      target: "node22",
      format: "esm",
      outfile: file,
    });
    const { CodexAdapter } = await import(pathToFileURL(file));
    let provider,
      approvals = 0,
      messages = 0,
      resumed = false,
      thread;
    const create = (threadId) =>
      new CodexAdapter(
        process.cwd(),
        threadId,
        (method, p) => {
          if (method === "approval") {
            approvals++;
            provider.respond(p.requestId, "accept");
          }
          if (method === "item/completed") messages++;
          if (method === "test/resumed") resumed = true;
        },
        {
          command: process.execPath,
          args: [resolve("tests/fixtures/codex-server.mjs")],
        },
      );
    provider = create();
    try {
      const first = await provider.run("Test a task", (t) => {
        thread = t;
      });
      assert.equal(thread, "test-thread");
      assert.equal(first.status, "completed");
      assert.match(first.text, /structured provider/);
      provider.close();
      provider = create(thread);
      const next = await provider.run("Continue this task", (t) =>
        assert.equal(t, thread),
      );
      assert.equal(next.status, "completed");
      assert.equal(approvals, 2);
      assert.equal(messages, 2);
      assert.equal(resumed, true);
      const work = provider.run("wait", () => {});
      await new Promise((r) => setTimeout(r, 100));
      await provider.interrupt();
      assert.equal((await work).status, "interrupted");
      await assert.rejects(
        provider.run("crash", () => {}),
        /Codex exited/,
      );
    } finally {
      provider.close();
    }
  },
);
