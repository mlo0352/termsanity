// Opt-in: launches an installed opencode or Freebuff TUI through the real
// service, waits for its prompt, and (optionally) delivers one small turn.
// Usage: node tests/real-cli-launch.mjs opencode [prompt]
// TERMSANITY_SMOKE_CLI_ARGS='["-m","nvidia/z-ai/glm-5.3-flash"]' pins the
// provider arguments the same way the launcher's CLI options field does.
import { spawn } from "node:child_process";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
const provider = process.argv[2];
if (!["opencode", "freebuff"].includes(provider)) {
  console.error("Usage: node tests/real-cli-launch.mjs <opencode|freebuff>");
  process.exit(2);
}
const prompt = process.argv.slice(3).join(" ");
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const dir = resolve(".test-data", "real-" + provider + "-" + randomUUID());
await mkdir(dir, { recursive: true });
const log = await open(join(dir, "controller.log"), "a");
const supervisor = spawn(
  process.execPath,
  ["runtime/service.cjs", "--supervisor", "--data", dir],
  {
    windowsHide: true,
    stdio: ["ignore", log.fd, log.fd],
    env: { ...process.env, TERMSANITY_ROOT: resolve(".test-data/real-cli-probe") },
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
  if (!r.ok) throw new Error(b.error?.message || b.error);
  return b.result;
}
const PROVIDER_FAILURE =
  /insufficient (?:balance|quota|credits)|out of credits|quota exceeded|payment required|rate limit(?:ed)?|too many requests|unauthorized|invalid api key|authentication (?:failed|required)/i;
const ANSI =
  /(?:\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))|(?:\x1b\[[0-9;?]*[ -/]*[@-~])/g;
const plain = (data) => data.replace(ANSI, "").replace(/\r/g, "");
async function diagnose(reason) {
  console.error("\n--- " + reason + " ---");
  try {
    const snap = await call("snapshot");
    const current = session && snap.sessions.find((s) => s.id === session.id);
    console.error("CLI:", JSON.stringify(current?.cli));
    console.error("activity:", JSON.stringify(current?.activity));
    const related = snap.deliveries.filter(
      (d) => !session || d.agentId === session.agentId,
    );
    for (const d of related.slice(-5))
      console.error("delivery:", d.status, "|", d.error || d.result || "");
  } catch (e) {
    console.error("snapshot unavailable:", e.message);
  }
  if (session) {
    try {
      const saved = JSON.parse(
        await readFile(join(dir, "hosts", session.id + ".output.json"), "utf8"),
      );
      const lines = plain(saved.data)
        .split("\n")
        .map((line) => line.trimEnd())
        .filter((line) => line.trim())
        .slice(-25);
      // Redrawn TUIs leave cursor moves behind, so trim long rows instead of
      // dumping an entire frame into the console.
      console.error(
        "last screen lines:\n" +
          lines.map((line) => line.slice(0, 240)).join("\n"),
      );
      const failures = [
        ...new Set(
          lines
            .map((line) => {
              const hit = line.match(PROVIDER_FAILURE);
              if (!hit) return "";
              return line
                .slice(hit.index ?? 0, (hit.index ?? 0) + 160)
                .replace(/[┃│]/g, " ")
                .replace(/\s+/g, " ")
                .trim();
            })
            .filter(Boolean),
        ),
      ];
      if (failures.length)
        console.error("provider errors:\n" + failures.join("\n"));
    } catch (e) {
      console.error("host output unavailable:", e.message);
    }
  }
  console.error("--- end diagnosis ---\n");
}
try {
  await wait(async () => {
    config = JSON.parse(await readFile(join(dir, "service.json"), "utf8"));
    return call("snapshot");
  });
  const project = (await call("snapshot")).projects[0];
  session = await call("session.create", {
    projectId: project.id,
    title: `Real ${provider} launch`,
    provider,
    adapter: "cli",
    cliAutomation: true,
    executable: "powershell.exe",
    args: [],
    cliArgs: JSON.parse(process.env.TERMSANITY_SMOKE_CLI_ARGS || "[]"),
    cwd: project.root,
  });
  await call("session.launchAgent", { id: session.id });
  const snapshot = async () =>
    (await call("snapshot")).sessions.find((s) => s.id === session.id);
  // A first-run dialog (opencode's update offer) is reported as attention.
  // Dismiss it the way a user would, then wait for the prompt again.
  let dismissed = false;
  async function dismiss() {
    const agent = (await call("snapshot")).agents.find(
      (a) => a.terminalId === session.id,
    );
    await call("agent.mode", { id: agent.id, mode: "human_takeover" });
    const ws = new WebSocket(`ws://127.0.0.1:${config.port}`);
    const messages = [];
    ws.on("message", (m) => messages.push(JSON.parse(m)));
    await new Promise((r) => ws.once("open", r));
    ws.send(JSON.stringify({ type: "auth", token: config.token }));
    await wait(() => messages.some((m) => m.type === "ready"));
    ws.send(JSON.stringify({ type: "claim", id: session.id }));
    await wait(() => messages.some((m) => m.type === "claimed"));
    ws.send(JSON.stringify({ type: "input", id: session.id, data: "\x1b" }));
    ws.close();
    await call("agent.mode", { id: agent.id, mode: "orchestrated" });
    dismissed = true;
  }
  const ready = await wait(async () => {
    const s = await snapshot();
    if (s.cli?.state === "attention") {
      console.log(`${provider} needs input: ${s.cli.detail}; see ${dir}`);
      if (!dismissed) await dismiss();
    }
    return s.cli?.state === "ready" ? s : undefined;
  }, 120000);
  console.log(`${provider} is ready: ${ready.cli.detail}`);
  if (!prompt) {
    console.log("PASS: the real " + provider + " TUI reached its prompt.");
  } else {
    const task = await call("task.create", {
      projectId: project.id,
      assigneeId: session.agentId,
      instructions: prompt,
      idempotencyKey: "real-launch",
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
      // Reasoning models can stream for minutes; the live turn is the point.
    }, Number(process.env.TERMSANITY_SMOKE_TASK_MS) || 180000);
    if (result.status !== "completed" || !result.result?.includes("READY_OK"))
      throw new Error(
        "Delivery did not return the expected answer: " +
          JSON.stringify(result),
      );
    console.log(
      `PASS: real ${provider} paste + Enter + response completed through the service.`,
    );
  }
} catch (e) {
  console.error("FAIL:", e?.message || e);
  await diagnose("diagnosis").catch(() => {});
  process.exitCode = 1;
} finally {
  if (session) await call("session.stop", { id: session.id }).catch(() => {});
  await call("service.shutdown").catch(() => {});
  await delay(500);
  supervisor.kill();
  console.log("Smoke data: " + dir);
}
