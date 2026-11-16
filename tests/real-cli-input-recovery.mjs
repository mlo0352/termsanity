// Opt-in live model smoke: verify native Codex Tab queue and unsent draft recovery.
import { spawn } from "node:child_process";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 30000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(80);
  }
  throw last || new Error("Real CLI input recovery timed out");
}
const dir = resolve(".test-data", "real-pending-" + randomUUID());
await mkdir(dir, { recursive: true });
const log = await open(join(dir, "controller.log"), "a");
const supervisor = spawn(
  process.execPath,
  ["runtime/service.cjs", "--supervisor", "--data", dir],
  {
    windowsHide: true,
    stdio: ["ignore", log.fd, log.fd],
    env: {
      ...process.env,
      TERMSANITY_ROOT: resolve(".test-data/real-cli-probe"),
    },
  },
);
await log.close();
let config, session, ws;
async function discover(old) {
  await until(async () => {
    const c = JSON.parse(await readFile(join(dir, "service.json"), "utf8"));
    if (c.pid === old) return;
    const r = await fetch(`http://127.0.0.1:${c.port}/health`, {
      headers: { Authorization: "Bearer " + c.token },
      signal: AbortSignal.timeout(1000),
    });
    if (r.ok) return (config = c);
  });
}
async function rpc(method, params = {}) {
  const r = await fetch(`http://127.0.0.1:${config.port}/rpc`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + config.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ method, params }),
  });
  const b = await r.json();
  if (!r.ok) throw new Error(b.error);
  return b.result;
}
try {
  await discover();
  const project = (await rpc("snapshot")).projects[0];
  session = await rpc("session.create", {
    projectId: project.id,
    title: "Live native input recovery",
    provider: "codex",
    adapter: "cli",
    cliAutomation: false,
    executable: "powershell.exe",
    args: [],
    cliArgs: [
      "--no-daemon",
      "-a",
      "never",
      "-s",
      "read-only",
      "-c",
      'model_reasoning_effort="low"',
    ],
    cwd: project.root,
  });
  await rpc("session.launchAgent", { id: session.id });
  await until(
    async () =>
      (await rpc("snapshot")).sessions.find((s) => s.id === session.id).activity
        ?.state === "idle",
  );
  ws = new WebSocket(`ws://127.0.0.1:${config.port}`);
  const events = [];
  ws.on("message", (m) => events.push(JSON.parse(m)));
  await new Promise((r) => ws.once("open", r));
  ws.send(JSON.stringify({ type: "auth", token: config.token }));
  await until(() => events.some((e) => e.type === "ready"));
  ws.send(JSON.stringify({ type: "claim", id: session.id }));
  await until(() => events.some((e) => e.type === "claimed"));
  const write = (data) =>
    ws.send(JSON.stringify({ type: "input", id: session.id, data }));
  write(
    "\x1b[200~Use your shell tool to run only Start-Sleep -Seconds 8, then reply DONE. Do not edit any files or run other commands.\x1b[201~",
  );
  await sleep(200);
  write("\r");
  await until(
    async () =>
      (await rpc("snapshot")).sessions.find((s) => s.id === session.id).activity
        ?.state === "working",
  );
  const queued =
    "NATIVE_TAB_RECOVERY_" + randomUUID() + "\nAfter this turn, reply OK. λ 😀";
  write("\x1b[200~" + queued + "\x1b[201~");
  await sleep(200);
  write("\t");
  await sleep(250);
  const draft = "UNSENT_NATIVE_DRAFT_" + randomUUID();
  write(draft);
  await until(async () => {
    const d = await rpc("snapshot");
    return (
      d.promptBackups.some((b) => b.kind === "queued" && b.text === queued) &&
      d.nativeDrafts.some((d) => d.id === session.id && d.text === draft)
    );
  });
  await writeFile(
    join(dir, "before-crash.json"),
    JSON.stringify(
      {
        queued,
        draft,
        snapshot: await rpc("snapshot"),
        output: await rpc("session.output", { id: session.id }),
      },
      null,
      2,
    ),
  );
  await rpc("session.stop", { id: session.id });
  const old = config.pid;
  process.kill(old);
  await discover(old);
  const after = await rpc("snapshot");
  assert(
    after.promptBackups.some(
      (b) =>
        b.kind === "queued" && b.text === queued && b.status === "needs-review",
    ),
  );
  assert(
    after.promptBackups.some(
      (b) =>
        b.kind === "draft" && b.text === draft && b.status === "needs-review",
    ),
  );
  await writeFile(
    join(dir, "after-crash.json"),
    JSON.stringify(after, null, 2),
  );
  console.log(
    "PASS: actual Codex native Tab follow-up and unsent terminal draft survived CLI host loss and controller restart. Evidence: " +
      dir,
  );
} finally {
  ws?.close();
  if (session) await rpc("session.stop", { id: session.id }).catch(() => {});
  await rpc("service.shutdown").catch(() => {});
  await sleep(500);
  supervisor.kill();
}
