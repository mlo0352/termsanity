import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { build } from "esbuild";
import xterm from "@xterm/headless";
import { requireGuiIsolation } from "./gui-isolation.mjs";
requireGuiIsolation();
async function child(file, args = [], env = {}, input = "") {
  return new Promise((done, fail) => {
    const p = spawn(process.execPath, [file, ...args], {
      windowsHide: true,
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "",
      err = "";
    p.stdout.on("data", (b) => (out += b));
    p.stderr.on("data", (b) => (err += b));
    p.once("error", fail);
    p.on("exit", (code) => done({ code, out, err }));
    p.stdin.end(input);
  });
}
test("shell bridge calls the scoped MCP tool with literal JSON; rejects external endpoints and missing credentials", async (t) => {
  let request;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const b of req) body += b;
    request = { auth: req.headers.authorization, body: JSON.parse(body) };
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        result: {
          content: [{ type: "text", text: '{"agent_id":"scoped-fixture"}' }],
        },
      }),
    );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const env = {
    TERMSANITY_MCP_URL: `http://127.0.0.1:${server.address().port}/mcp`,
    TERMSANITY_MCP_TOKEN: "fixture-agent-credential",
  };
  const args = {
    to_agent_id: randomUUID(),
    project_id: randomUUID(),
    text: "Literal ` $() ; & text",
    idempotency_key: "same-request",
  };
  const r = await child(
    "service/agent-bridge.cjs",
    ["send", "-"],
    env,
    JSON.stringify(args),
  );
  assert.equal(r.code, 0, r.err);
  assert.equal(request.auth, "Bearer fixture-agent-credential");
  assert.deepEqual(request.body.params, {
    name: "send_message",
    arguments: args,
  });
  assert.ok(r.out.includes("scoped-fixture"));
  assert.notEqual(
    (
      await child("service/agent-bridge.cjs", [], {
        ...env,
        TERMSANITY_MCP_URL: "https://example.invalid/mcp",
      })
    ).code,
    0,
  );
  assert.notEqual(
    (
      await child("service/agent-bridge.cjs", [], {
        ...env,
        TERMSANITY_MCP_TOKEN: "",
      })
    ).code,
    0,
  );
});
test("Free Pi telemetry records only native session writes from its own process, with ordered completion hooks", async (t) => {
  const dir = resolve(".test-data", "pi-observer-" + randomUUID()),
    folder = join(dir, ".free-pi", "agent", "sessions", "fixture");
  await mkdir(folder, { recursive: true });
  const id = randomUUID(),
    events = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const b of req) body += b;
    events.push(JSON.parse(body));
    res.end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const host = join(dir, "host.json");
  await writeFile(
    host,
    JSON.stringify({ port: server.address().port, token: "fixture-host" }),
  );
  const fixture = join(dir, "writer.cjs"),
    native = join(folder, "owned.jsonl");
  await writeFile(
    fixture,
    `const fs=require('node:fs');const fd=fs.openSync(${JSON.stringify(native)},'wx');for(const e of ${JSON.stringify(
      [
        { type: "session", id, cwd: dir },
        { type: "message", message: { role: "user", content: "test" } },
        {
          type: "message",
          message: {
            role: "assistant",
            stopReason: "stop",
            content: [{ type: "text", text: "NATIVE_REPLY" }],
          },
        },
      ],
    )})fs.writeFileSync(fd,JSON.stringify(e)+'\\n');fs.closeSync(fd);fs.writeFileSync(${JSON.stringify(join(dir, "unrelated.jsonl"))},JSON.stringify({type:'session',id:${JSON.stringify(randomUUID())}}));setTimeout(()=>{},500);`,
  );
  const r = await child(
    "--require",
    [resolve("service/pi-session-observer.cjs"), fixture],
    { TERMSANITY_HOST_FILE: host, TERMSANITY_CLI_EPOCH: "fixture-epoch" },
  );
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(
    events.map((e) => e.kind),
    ["session", "busy", "complete"],
  );
  assert.ok(events.every((e) => e.sessionId === id));
  assert.equal(events.at(-1).result, "NATIVE_REPLY");
  const journal = await readFile(host + ".conversations.jsonl", "utf8");
  assert.ok(journal.includes(id));
});
test("resumed Free Pi append-only writes recover the ID from that exact file before completing", async (t) => {
  const dir = resolve(".test-data", "pi-resumed-" + randomUUID()),
    folder = join(dir, ".free-pi", "agent", "sessions", "fixture");
  await mkdir(folder, { recursive: true });
  const id = randomUUID(),
    path = join(folder, "old.jsonl"),
    host = join(dir, "host.json"),
    events = [];
  await writeFile(
    path,
    JSON.stringify({ type: "session", id, cwd: dir }) + "\n",
  );
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const b of req) body += b;
    events.push(JSON.parse(body));
    res.end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  await writeFile(
    host,
    JSON.stringify({ port: server.address().port, token: "fixture-host" }),
  );
  const append = {
    type: "message",
    message: {
      role: "assistant",
      stopReason: "stop",
      content: [{ type: "text", text: "RESUMED_NATIVE_REPLY" }],
    },
  };
  const code = `require('node:fs').appendFileSync(${JSON.stringify(path)},${JSON.stringify(JSON.stringify(append) + "\n")});setTimeout(()=>{},300)`;
  const r = await child(
    "--require",
    [resolve("service/pi-session-observer.cjs"), "-e", code],
    { TERMSANITY_HOST_FILE: host, TERMSANITY_CLI_EPOCH: "resumed-epoch" },
  );
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(
    events.map((e) => e.kind),
    ["session", "complete"],
  );
  assert.ok(events.every((e) => e.sessionId === id));
  assert.equal(events.at(-1).result, "RESUMED_NATIVE_REPLY");
});
test("Free Pi boxed input distinguishes a real empty editor, a draft and a busy agent", async () => {
  const dir = resolve(".test-data", "pi-screen-" + randomUUID());
  await mkdir(dir);
  await build({
    entryPoints: ["service/cli-screen.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: join(dir, "screen.mjs"),
  });
  const { promptState } = await import(
    new URL("file:///" + join(dir, "screen.mjs").replaceAll("\\", "/"))
  );
  async function screen(text) {
    const t = new xterm.Terminal({
      cols: 100,
      rows: 30,
      allowProposedApi: true,
    });
    await new Promise((r) => t.write("\x1b[?2004h" + text, r));
    return t;
  }
  const empty = await screen(
    '────────────────────\r\n  Try "explain this repo" · /help for commands\r\n────────────────────\r\nFree Pi',
  );
  assert.equal(promptState(empty, "free-pi").state, "ready");
  empty.dispose();
  const draft = await screen(
    "────────────────────\r\n  unfinished human input\r\n────────────────────\r\nFree Pi",
  );
  assert.equal(promptState(draft, "free-pi").state, "draft");
  draft.dispose();
  const busy = await screen(
    "thinking… esc to interrupt\r\n────────────────────\r\n\r\n────────────────────\r\nFree Pi",
  );
  assert.equal(promptState(busy, "free-pi").state, "busy");
  busy.dispose();
  const wrapped = await screen(
    "READY_OK\r\n› " + "long retained input ".repeat(30),
  );
  assert.equal(promptState(wrapped, "generic").state, "draft");
  wrapped.dispose();
  const transcript = await screen("› an old prompt\r\ncompleted output\r\n");
  assert.equal(promptState(transcript, "generic").state, "unknown");
  transcript.dispose();
  const freebuffDraft = await screen(
    "╭────────────────────╮\r\n│ a queued multiline task │\r\n│ ▍ │\r\n╰────────────────────╯",
  );
  assert.equal(promptState(freebuffDraft, "freebuff").state, "draft");
  freebuffDraft.dispose();
});
