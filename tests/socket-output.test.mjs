import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
await build({
  entryPoints: ["service/socket-output.ts"],
  outfile: ".test-data/socket-output.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
});
const { createSocketSender } = await import(
  pathToFileURL(resolve(".test-data/socket-output.mjs"))
);
test(
  "large simultaneous terminal replays drain in order and retain the connection",
  { timeout: 15000 },
  async (t) => {
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await once(server, "listening");
    const send = createSocketSender();
    server.on("connection", (ws) => {
      for (let i = 0; i < 16; i++)
        send(ws, { type: "replay", id: String(i), data: "x".repeat(1100000) });
      send(ws, { type: "ready-after-replays" });
      ws.on("message", () => send(ws, { type: "input-still-works" }));
    });
    const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
    t.after(() => {
      client.terminate();
      for (const c of server.clients) c.terminate();
      server.close();
    });
    const replays = [];
    await new Promise((done, fail) => {
      client.on("message", (raw) => {
        const m = JSON.parse(raw);
        if (m.type === "replay") replays.push(m.id);
        if (m.type === "ready-after-replays") client.send("input");
        if (m.type === "input-still-works") done();
      });
      client.on("close", (code) => fail(Error("Unexpected close " + code)));
      client.on("error", fail);
    });
    assert.deepEqual(
      replays,
      Array.from({ length: 16 }, (_, i) => String(i)),
    );
    assert.equal(client.readyState, WebSocket.OPEN);
  },
);
