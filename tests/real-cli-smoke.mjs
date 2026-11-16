// Opt-in: performs one small read-only model turn through the installed Codex TUI.
import { spawn } from "node:child_process";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const dir = resolve(".test-data", "real-cli-" + randomUUID());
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
let config, session;
async function wait(fn, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const value = await fn();
      if (value) return value;
    } catch {}
    await delay(150);
  }
  throw new Error("Timed out");
}
async function call(method, params = {}) {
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
  await wait(async () => {
    config = JSON.parse(await readFile(join(dir, "service.json"), "utf8"));
    return call("snapshot");
  });
  const project = (await call("snapshot")).projects[0];
  const mcp = process.env.TERMSANITY_SMOKE_MCP === "1";
  session = await call("session.create", {
    projectId: project.id,
    title: "Real CLI delivery smoke",
    provider: "codex",
    adapter: "cli",
    cliAutomation: true,
    executable: "powershell.exe",
    args: [],
    cliArgs: [
      "-s",
      "read-only",
      "-a",
      "on-request",
      "-c",
      'model_reasoning_effort="low"',
      ...(mcp
        ? [
            "-c",
            'mcp_servers.termsanity.tools.list_agents.approval_mode="auto"',
          ]
        : []),
    ],
    cwd: project.root,
  });
  await call("session.launchAgent", { id: session.id });
  await wait(async () => {
    const s = (await call("snapshot")).sessions.find(
      (s) => s.id === session.id,
    );
    if (s.cli?.state === "attention") {
      console.log("CLI needs input; see " + dir);
    }
    return s.cli?.state === "ready";
  }, 45000);
  console.log("Real Codex CLI ready; submitting one read-only prompt.");
  const task = await call("task.create", {
    projectId: project.id,
    assigneeId: session.agentId,
    instructions: mcp
      ? `Call the termsanity list_agents MCP tool exactly once using project_id ${project.id}. Then reply with exactly TERMSANITY_CLI_DELIVERY_OK. Do not call any other tools or change any files.`
      : "Reply with exactly TERMSANITY_CLI_DELIVERY_OK. Do not call any tools, change files, or explain anything.",
    idempotencyKey: "real-smoke",
  });
  const result = await wait(async () => {
    const snap = await call("snapshot");
    await writeFile(
      join(dir, "evidence.json"),
      JSON.stringify(
        {
          session: snap.sessions.find((s) => s.id === session.id),
          task: snap.tasks.find((t) => t.id === task.id),
          deliveries: snap.deliveries,
        },
        null,
        2,
      ),
    );
    return snap.tasks.find(
      (t) =>
        t.id === task.id &&
        ["completed", "failed", "interrupted"].includes(t.status),
    );
  }, 90000);
  if (
    result.status !== "completed" ||
    !result.result?.includes("TERMSANITY_CLI_DELIVERY_OK")
  )
    throw new Error(
      "Delivery did not return the expected response: " +
        JSON.stringify(result),
    );
  if (mcp) {
    const output = await call("session.output", { id: session.id });
    if (!output.data.includes("list_agents"))
      throw new Error("The CLI did not show the scoped MCP tool call");
    console.log(
      "PASS: the actual CLI called its automatically configured scoped TermSanity MCP tools.",
    );
  }
  console.log(
    "PASS: actual TUI paste + Enter + model response + completion hook. Evidence: " +
      dir,
  );
} finally {
  if (session) await call("session.stop", { id: session.id }).catch(() => {});
  await call("service.shutdown").catch(() => {});
  await delay(500);
  supervisor.kill();
  console.log("Smoke data: " + dir);
}
