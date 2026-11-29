import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
const output = resolve(".test-data", "api-" + randomUUID() + ".mjs");
await build({
  entryPoints: ["src/api.ts"],
  outfile: output,
  bundle: true,
  platform: "node",
  format: "esm",
  plugins: [
    {
      name: "tauri-fixture",
      setup(b) {
        b.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({
          path: "tauri",
          namespace: "fixture",
        }));
        b.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          contents:
            "export const isTauri=()=>true;export const invoke=(...a)=>globalThis.__invoke(...a);",
        }));
      },
    },
  ],
});
const api = await import(pathToFileURL(output));
const credential = (port) => ({ port, token: "a".repeat(64) });
class Socket {
  static OPEN = 1;
  static instances = [];
  readyState = 0;
  sent = [];
  constructor(url) {
    this.url = url;
    Socket.instances.push(this);
  }
  send(value) {
    this.sent.push(JSON.parse(value));
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  message(value) {
    this.onmessage?.({
      data: typeof value === "string" ? value : JSON.stringify(value),
    });
  }
}
globalThis.WebSocket = Socket;
test("connection generations discard stale bootstrap results and socket events; invalid frames disconnect", async (t) => {
  t.after(() => api.disconnect());
  const events = [];
  const unlisten = api.onMessage((m) => events.push(m));
  t.after(unlisten);
  let first;
  globalThis.__invoke = () => new Promise((r) => (first = r));
  const old = api.connect();
  globalThis.__invoke = async () => credential(12345);
  await api.connect();
  const current = Socket.instances.at(-1);
  current.open();
  current.message({ type: "ready" });
  first(credential(54321));
  await old;
  assert.equal(Socket.instances.length, 1);
  assert.match(current.url, /:12345$/);
  assert.equal(current.sent[0].type, "auth");
  const off = api.subscribe("terminal");
  globalThis.__invoke = async () => credential(12346);
  await api.connect();
  const next = Socket.instances.at(-1);
  next.open();
  next.message({ type: "ready" });
  const count = events.length;
  current.message({ type: "stale" });
  assert.equal(events.length, count);
  assert.equal(
    next.sent.filter((m) => m.type === "subscribe" && m.id === "terminal")
      .length,
    1,
  );
  next.message("{bad");
  assert.equal(next.readyState, 3);
  assert.equal(events.at(-1).connected, false);
  off();
});
test("RPC failures and expired credentials never replay mutations; invalid discovery produces a visible error", async (t) => {
  t.after(() => api.disconnect());
  api.disconnect();
  globalThis.__invoke = async () => credential(12347);
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error("network");
  };
  await assert.rejects(api.rpc("session.create"), /retry the action/);
  assert.equal(calls, 1);
  globalThis.fetch = async () => {
    calls++;
    return new Response("{}", { status: 401 });
  };
  await assert.rejects(api.rpc("session.create"), /credentials changed/);
  assert.equal(calls, 2);
  globalThis.fetch = async () => new Response("not json", { status: 502 });
  await assert.rejects(api.rpc("snapshot"), /unreadable/);
  const events = [];
  const off = api.onMessage((m) => events.push(m));
  t.after(off);
  globalThis.__invoke = async () => ({ port: 99999, token: "bad" });
  await api.connect();
  assert.equal(
    events.some((m) => /invalid connection/.test(m.message)),
    true,
  );
  globalThis.__invoke = async () => {
    throw "plain native error";
  };
  await api.connect();
  assert.equal(
    events.some((m) => m.message === "plain native error"),
    true,
  );
});

test("concurrent workspace requests share discovery and duplicate terminal views share a replay subscription", async (t) => {
  api.disconnect();
  t.after(() => api.disconnect());
  let resolveDiscovery,
    calls = 0;
  globalThis.__invoke = () => {
    calls++;
    return new Promise((resolve) => (resolveDiscovery = resolve));
  };
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ result: { available: true } }));
  const requests = Promise.all([
    api.rpc("snapshot"),
    api.rpc("snapshot"),
    api.rpc("snapshot"),
  ]);
  assert.equal(calls, 1);
  resolveDiscovery(credential(12348));
  assert.deepEqual(await requests, [
    { available: true },
    { available: true },
    { available: true },
  ]);
  globalThis.__invoke = async () => credential(12348);
  await api.connect();
  const socket = Socket.instances.at(-1);
  socket.open();
  socket.message({ type: "ready" });
  const first = api.subscribe("shared-terminal"),
    second = api.subscribe("shared-terminal");
  assert.equal(
    socket.sent.filter(
      (m) => m.type === "subscribe" && m.id === "shared-terminal",
    ).length,
    1,
  );
  first();
  assert.equal(socket.sent.filter((m) => m.type === "unsubscribe").length, 0);
  second();
  assert.equal(
    socket.sent.filter(
      (m) => m.type === "unsubscribe" && m.id === "shared-terminal",
    ).length,
    1,
  );
});
