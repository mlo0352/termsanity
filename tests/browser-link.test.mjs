import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { WebSocket } from "ws";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function service(dir) {
  const child = spawn(
    process.execPath,
    [resolve("runtime/service.cjs"), "--data", dir],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 120; i++) {
    await sleep(250);
    try {
      const credentials = JSON.parse(
        readFileSync(join(dir, "service.json"), "utf8"),
      );
      if (credentials.port)
        return { child, credentials, log: () => log };
    } catch {}
  }
  child.kill();
  throw new Error("The service did not start. " + log);
}

test("a linked agent drives the browser pane through MCP, and an unlinked one is refused", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "termsanity-browser-link-"));
  await mkdir(dir, { recursive: true });
  const { child, credentials, log } = await service(dir);
  t.after(async () => {
    child.kill();
    await sleep(500);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  const rpc = async (method, params = {}) => {
    const response = await fetch(
      `http://127.0.0.1:${credentials.port}/rpc`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${credentials.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ method, params }),
        signal: AbortSignal.timeout(20000),
      },
    );
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "request failed");
    return body.result;
  };
  const project = await rpc("project.create", {
    name: "Browser link",
    root: process.cwd(),
  });
  const session = await rpc("session.create", {
    projectId: project.id,
    title: "Linked agent",
    executable: "powershell.exe",
    args: [],
    cwd: process.cwd(),
    provider: "codex",
    recovery: "prompt",
  });
  assert.ok(session.agentId, "the session registered an agent");
  const credential = await rpc("agent.token", { id: session.agentId });
  const token = credential.token || credential;
  const mcp = async (name, args) => {
    const response = await fetch(
      `http://127.0.0.1:${credentials.port}/mcp`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
        signal: AbortSignal.timeout(20000),
      },
    );
    return response.json();
  };

  const page = join(dir, "page.html");
  await writeFile(
    page,
    "<title>Linked pane</title><h1>Agent controlled page</h1>" +
      "<button id=go onclick=\"document.getElementById('out').textContent='clicked'\">go</button>" +
      "<span id=out>waiting</span>",
  );
  const browser = await rpc("browser.create", {
    projectId: project.id,
    browser: "chrome",
    url: pathToFileURL(page).href,
  });
  assert.ok(browser.profileDir.includes("browsers"), "the pane owns a profile");
  assert.equal(browser.agentic, false, "a new browser is not agentic");

  // The pane subscribes to frames exactly as the UI does.
  const frames = [];
  const socket = new WebSocket(`ws://127.0.0.1:${credentials.port}`);
  socket.on("message", (raw) => {
    const message = JSON.parse(raw.toString());
    if (message.type === "browser.frame") frames.push(message);
  });
  await new Promise((ok, fail) => {
    socket.on("open", () =>
      socket.send(JSON.stringify({ type: "auth", token: credentials.token })),
    );
    socket.on("message", (raw) => {
      if (JSON.parse(raw.toString()).type === "ready") ok();
    });
    socket.on("error", fail);
    setTimeout(() => fail(new Error("socket did not authenticate")), 10000);
  });
  socket.send(JSON.stringify({ type: "browser.subscribe", id: browser.id }));

  let running;
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    const current = (await rpc("snapshot")).browsers.find(
      (b) => b.id === browser.id,
    );
    if (current?.state === "error")
      throw new Error("Browser failed: " + current.error + "\n" + log());
    if (current?.state === "running") {
      running = current;
      break;
    }
  }
  assert.equal(running?.state, "running", "the pane reports a running browser");

  for (let i = 0; i < 40 && !frames.length; i++) await sleep(250);
  assert.ok(frames.length > 0, "the UI socket received screencast frames");

  // Unlinked: the agent holds a valid credential but no browser.
  const refused = await mcp("browser_read", { project_id: project.id });
  assert.match(
    JSON.stringify(refused),
    /No browser pane is linked/i,
    "an unlinked agent cannot read the page",
  );

  // Link the same page to the agent, then it drives it.
  const linked = await rpc("browser.update", {
    id: browser.id,
    agentic: true,
    agentId: session.agentId,
  });
  assert.equal(linked.agentic, true);
  assert.equal(linked.agentId, session.agentId);

  const read = await mcp("browser_read", { project_id: project.id });
  assert.match(
    read.result.content[0].text,
    /Agent controlled page/,
    "the linked agent reads the page",
  );
  const clicked = await mcp("browser_click", {
    project_id: project.id,
    selector: "#go",
  });
  assert.match(clicked.result.content[0].text, /clicked/);
  const after = await mcp("browser_read", { project_id: project.id });
  assert.match(after.result.content[0].text, /clicked/);

  const listed = await mcp("browser_list", { project_id: project.id });
  assert.match(listed.result.content[0].text, new RegExp(browser.id));

  // Every agent action is auditable, not just the state changes.
  const audited = await rpc("events.search", {
    projectId: project.id,
    type: "mcp.browser",
  });
  assert.ok(
    audited.some((e) => /click/.test(e.text)) && audited.some((e) => /read/.test(e.text)),
    "agent browser actions reach the event log",
  );

  // Restricting the pane stops an agent leaving the allowed site.
  const restricted = await rpc("browser.update", {
    id: browser.id,
    hosts: ["example.org"],
  });
  assert.deepEqual(restricted.hosts, ["example.org"]);
  const blocked = await mcp("browser_navigate", {
    project_id: project.id,
    url: "https://example.com/",
  });
  assert.match(
    JSON.stringify(blocked),
    /only allows example\.org/i,
    "an agent cannot open a host the pane does not allow",
  );

  socket.close();
  assert.equal(await rpc("browser.delete", { id: browser.id }), true);
  const remaining = (await rpc("snapshot")).browsers;
  assert.equal(remaining.length, 0, "deleting the pane removes the record");
});
