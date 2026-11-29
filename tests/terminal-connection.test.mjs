import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { WebSocket } from "ws";
import { toolingService } from "./tooling-helper.mjs";
test(
  "controller reattaches many saved terminal buffers without Slow consumer and retains preferences",
  { timeout: 15000 },
  async (t) => {
    const s = await toolingService(t, "terminal-replay-burst");
    const p = (await s.rpc("snapshot")).projects[0];
    const ids = [];
    for (let i = 0; i < 10; i++) {
      const session = await s.rpc("session.create", {
        projectId: p.id,
        title: "Saved " + i,
        cwd: p.root,
        executable: process.execPath,
        args: [],
      });
      ids.push(session.id);
      await writeFile(
        join(s.dir, "hosts", session.id + ".output.json"),
        JSON.stringify({
          data: "buffer " + i + " " + "x".repeat(1100000),
          seq: i + 1,
        }),
      );
    }
    await s.rpc("session.update", {
      id: ids[0],
      terminalFontSize: 9,
      compactTerminal: true,
    });
    const saved = (await s.rpc("snapshot")).sessions.find(
      (v) => v.id === ids[0],
    );
    assert.equal(saved.terminalFontSize, 9);
    assert.equal(saved.compactTerminal, true);
    const ws = new WebSocket(`ws://127.0.0.1:${s.creds.port}`);
    t.after(() => ws.terminate());
    const seen = [];
    await new Promise((done, fail) => {
      ws.on("open", () =>
        ws.send(JSON.stringify({ type: "auth", token: s.creds.token })),
      );
      ws.on("message", (raw) => {
        const m = JSON.parse(raw);
        if (m.type === "ready")
          for (const id of ids)
            ws.send(JSON.stringify({ type: "subscribe", id }));
        if (m.type === "replay") {
          assert.ok(m.data.length > 1100000);
          seen.push(m.id);
          if (seen.length === ids.length) done();
        }
      });
      ws.on("close", (code) => fail(Error("Replay disconnected " + code)));
      ws.on("error", fail);
    });
    assert.deepEqual(seen, ids);
    assert.equal(ws.readyState, WebSocket.OPEN);
  },
);
