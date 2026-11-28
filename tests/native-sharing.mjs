import { requireGuiIsolation } from "./gui-isolation.mjs";
requireGuiIsolation();
// No virtualization. A copied executable, isolated data/accounts, and PATH
// without developer tools exercise the real WebView2/ConPTY/runtime boundary.
import { spawn } from "node:child_process";
import {
  mkdir,
  readFile,
  writeFile,
  copyFile,
  rename,
  stat,
} from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { createServer } from "node:net";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { until, delay } from "./tooling-helper.mjs";
import { nativeCdp, nativeCdpEnvironment } from "./native-cdp.mjs";
const root = resolve(".test-data", "native-sharing-" + randomUUID()),
  data = process.argv[3] ? resolve(process.argv[3]) : join(root, "data");
await mkdir(root, { recursive: true });
await mkdir(data, { recursive: true });
const binary = join(root, "TermSanity.exe");
await copyFile(resolve(process.argv[2] || "TermSanity.exe"), binary);
const port = await new Promise((r) => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => {
    const p = server.address().port;
    server.close(() => r(p));
  });
});
const profile = join(root, "empty-profile");
const restoreCdp = nativeCdp(binary, port, join(root, "webview"));
await mkdir(profile);
const env = {
  ...process.env,
  TERMSANITY_DATA: data,
  TERMSANITY_ROOT: root,
  PATH: join(process.env.SystemRoot, "System32"),
  APPDATA: profile,
  CODEX_HOME: join(profile, ".codex"),
  ...nativeCdpEnvironment(join(root, "webview"), port),
};
for (const name of Object.keys(env))
  if (/^npm_|^NODE_OPTIONS$/i.test(name)) delete env[name];
let app, browser, page, creds;
async function rpc(method, params = {}) {
  creds = JSON.parse(await readFile(join(data, "service.json"), "utf8"));
  const res = await fetch(`http://127.0.0.1:${creds.port}/rpc`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + creds.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ method, params }),
  });
  const b = await res.json();
  if (!res.ok) throw Error(b.error);
  return b.result;
}
async function launch() {
  app = spawn(binary, [], {
    cwd: root,
    env,
    windowsHide: true,
    stdio: "ignore",
  });
  await until(
    async () => (await fetch(`http://127.0.0.1:${port}/json/version`)).ok,
  );
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  page = await until(() =>
    browser
      .contexts()[0]
      ?.pages()
      .find((p) => p.url().includes("tauri.localhost")),
  );
  await page
    .locator('[data-testid="service-connection"][data-connected="true"]')
    .waitFor({ state: "attached", timeout: 30000 });
}
try {
  await launch();
  const report = await rpc("setup.inspect");
  assert.equal(report.ready, true);
  assert.equal(report.shells[0].available, true);
  assert.equal(report.checks.find((x) => x.id === "pty").status, "ready");
  const privateCodex = report.checks.find((x) => x.id === "codex");
  if (process.argv[3]) {
    assert.equal(privateCodex.managed, true);
    assert.equal(privateCodex.status, "ready");
    const pointer = join(data, "tools", "codex", "current.json"),
      held = pointer + ".native-test-held";
    await rename(pointer, held);
    try {
      assert.equal(
        (await rpc("setup.inspect")).checks.find((x) => x.id === "codex")
          .status,
        "missing",
      );
    } finally {
      await rename(held, pointer);
    }
    const project = (await rpc("snapshot")).projects[0];
    const cli = await rpc("session.create", {
      projectId: project.id,
      title: "Private Codex version",
      provider: "codex",
      cliArgs: ["--version"],
      cliAutomation: false,
      cwd: root,
      executable: report.shells[0].executable,
    });
    await rpc("session.launchAgent", { id: cli.id });
    await until(async () =>
      /codex-cli 0\./.test((await rpc("session.output", { id: cli.id })).data),
    );
  }
  const starter = (await rpc("template.starters"))[1],
    text = JSON.stringify(starter),
    preview = await rpc("template.preview", { text });
  const project = await rpc("template.import", {
    text,
    root,
    name: "Portable workbench",
    digest: preview.digest,
    requestId: randomUUID(),
  });
  let snap = await rpc("snapshot");
  assert.equal(
    snap.sessions
      .filter((x) => x.projectId === project.id)
      .every((x) => x.state === "stopped"),
    true,
  );
  const session = snap.sessions.find(
    (x) => x.projectId === project.id && !x.agentId,
  );
  await rpc("session.start", { id: session.id });
  await until(
    async () =>
      (await rpc("snapshot")).sessions.find((x) => x.id === session.id)
        ?.state === "running",
  );
  const terminalPid = (await rpc("snapshot")).sessions.find(
    (x) => x.id === session.id,
  ).pid;
  const exported = await rpc("template.export", { projectId: project.id });
  assert.equal(exported.text.includes(root), false);
  assert.equal(exported.text.includes(session.id), false);
  await rpc("template.saveFile", {
    path: join(root, "shared.json"),
    text: exported.text,
  });
  assert.equal(
    await readFile(join(root, "shared.json"), "utf8"),
    exported.text,
  );
  const support = await rpc("support.report");
  assert.equal(JSON.stringify(support).includes(root), false);
  // Corrupt a same-sized runtime file while an independent terminal host lives.
  const before = JSON.parse(await readFile(join(data, "service.json"), "utf8")),
    damaged = join(before.runtimeRoot, "typescript", "lib", "tsserver.js"),
    original = await readFile(damaged),
    originalHash = createHash("sha256").update(original).digest("hex");
  await writeFile(damaged, Buffer.alloc(original.length, 32));
  assert.equal((await stat(damaged)).size, original.length);
  // Call the real bootstrap command. It must verify before reusing a controller.
  const repaired = await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke("bootstrap"),
  );
  assert.notEqual(repaired.pid, before.pid);
  assert.notEqual(repaired.runtimeRoot, before.runtimeRoot);
  assert.match(repaired.runtimeRoot, /-repair-/);
  assert.equal(
    createHash("sha256")
      .update(
        await readFile(
          join(repaired.runtimeRoot, "typescript", "lib", "tsserver.js"),
        ),
      )
      .digest("hex"),
    originalHash,
  );
  assert.equal((await stat(damaged)).size, original.length); // original cache retained
  await until(
    async () =>
      (await rpc("snapshot")).sessions.find((x) => x.id === session.id)?.pid ===
      terminalPid,
  );
  await page.reload();
  await page
    .locator('[data-testid="service-connection"][data-connected="true"]')
    .waitFor({ state: "attached" });
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page
    .getByRole("menu")
    .getByRole("button", { name: "Setup & checks", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Setup & checks" })
    .getByText("Ready for terminals", { exact: true })
    .waitFor();
  await page.screenshot({ path: join(root, "native-setup.png") });
  const result = {
    version: repaired.version,
    at: new Date().toISOString(),
    data,
    terminalPid,
    controllerBefore: before.pid,
    controllerAfter: repaired.pid,
    runtimeBefore: before.runtimeRoot,
    runtimeAfter: repaired.runtimeRoot,
    checks: report.checks.map(({ id, status }) => ({ id, status })),
    verified: [
      "copied portable executable without adjacent runtime",
      "no global Node/npm/agent CLI on PATH",
      "usable system PowerShell profile",
      "ConPTY loaded and real terminal started",
      "app-managed native Codex --version without model calls",
      "missing Codex detected when private pointer removed",
      "templates remain stopped until explicit launch",
      "template save and allowlisted support report",
      "same-size runtime damage detected despite ready marker",
      "side-by-side runtime repair",
      "controller replaced; independent terminal PID retained",
    ],
    limits: [
      "This is environment isolation on Windows, not a clean OS or Linux test.",
      "No reboot, BSOD or virtualization used.",
    ],
  };
  await writeFile(
    join(root, "verification.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log(
    "PASS: portable setup and runtime repair. " +
      join(root, "verification.json"),
  );
} catch (error) {
  await page?.screenshot({ path: join(root, "failure.png") }).catch(() => {});
  console.log("Native sharing evidence: " + root);
  throw error;
} finally {
  if (app?.exitCode === null) app.kill();
  await browser?.close().catch(() => {});
  restoreCdp();
  try {
    const snap = await rpc("snapshot");
    for (const s of snap.sessions)
      if (["starting", "running"].includes(s.state))
        await rpc("session.stop", { id: s.id });
    await rpc("service.shutdown");
  } catch {}
  await delay(300);
}
