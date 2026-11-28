import { requireGuiIsolation } from "./gui-isolation.mjs";
requireGuiIsolation();
// Run against an actual archived early runtime, never the user's workspace.
// node tests/native-legacy-startup.mjs TermSanity.exe <legacy-runtime-folder>
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { createServer } from "node:net";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { until, delay } from "./tooling-helper.mjs";

if (!process.argv[3])
  throw Error(
    "Pass an archived 0.1.0–0.1.6 runtime folder. Only its code is read; all data is isolated.",
  );
const archived = resolve(process.argv[3]);
const dir = resolve(".test-data", "native-legacy-startup-" + randomUUID());
const data = join(dir, "data"),
  projectRoot = join(dir, "project");
await mkdir(data, { recursive: true });
await mkdir(projectRoot);
const oldService = join(archived, "service.cjs"),
  oldNode = join(archived, "node.exe");
const sha = async (file) =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
const beforeHash = await sha(oldService);
const port = await new Promise((r) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => r(p));
  });
});
const env = {
  ...process.env,
  TERMSANITY_DATA: data,
  TERMSANITY_ROOT: projectRoot,
  WEBVIEW2_USER_DATA_FOLDER: join(dir, "webview"),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port,
};
let old,
  app,
  browser,
  page,
  log = "";
async function discovery() {
  return JSON.parse(await readFile(join(data, "service.json"), "utf8"));
}
async function rpc(method, params = {}) {
  const c = await discovery();
  const r = await fetch(`http://127.0.0.1:${c.port}/rpc`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + c.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ method, params }),
  });
  const b = await r.json();
  if (!r.ok) throw Error(b.error);
  return b.result;
}
try {
  old = spawn(oldNode, [oldService, "--supervisor", "--data", data], {
    cwd: data,
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  old.stdout.on("data", (d) => (log = (log + d).slice(-4000)));
  old.stderr.on("data", (d) => (log = (log + d).slice(-4000)));
  const original = await until(async () => {
    const c = await discovery();
    return Number.isInteger(c.pid) && /^0\.1\.[0-6]$/.test(c.version) && c;
  });
  assert.match(original.version, /^0\.1\.[0-6]$/);
  await assert.rejects(rpc("update.prepare"), /Unknown operation/);
  const project = await rpc("project.create", {
    name: "Legacy startup work",
    root: projectRoot,
  });
  const session = await rpc("session.create", {
    projectId: project.id,
    title: "Retained legacy terminal",
    executable: oldNode,
    args: [
      "-e",
      "console.log('legacy terminal retained');setInterval(()=>{},1000)",
    ],
    cwd: projectRoot,
    recovery: "never",
  });
  await rpc("session.start", { id: session.id });
  const running = await until(async () => {
    const s = (await rpc("snapshot")).sessions.find((s) => s.id === session.id);
    return s.state === "running" && s.pid && s;
  });
  const tab = {
    id: randomUUID(),
    kind: "terminal",
    title: session.title,
    subjectId: session.id,
  };
  await rpc("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout: { ...project.layout, tabs: [tab], active: tab.id },
  });
  const marker = join(projectRoot, "keep.txt");
  await writeFile(marker, "Existing work survives startup.");
  app = spawn(resolve(process.argv[2] || "TermSanity.exe"), [], {
    cwd: data,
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
    .waitFor({ state: "attached", timeout: 45000 });
  const after = await discovery();
  assert.notEqual(after.pid, original.pid);
  assert.equal(
    after.version,
    JSON.parse(await readFile("package.json", "utf8")).version,
  );
  const retained = await until(async () => {
    const s = (await rpc("snapshot")).sessions.find((s) => s.id === session.id);
    return s.pid === running.pid && s.state === "running" && s;
  });
  assert.equal(
    await readFile(marker, "utf8"),
    "Existing work survives startup.",
  );
  assert.equal(await sha(oldService), beforeHash);
  const backups = (await readdir(data)).filter((n) =>
    /^backup-.*\.sqlite$/.test(n),
  );
  assert(backups.length > 0);
  await page
    .locator(".sidebar")
    .getByRole("button", { name: /^Legacy startup work/ })
    .click();
  await page.getByRole("tab", { name: /^Retained legacy terminal/ }).waitFor();
  await page.screenshot({ path: join(dir, "legacy-upgraded.png") });
  await writeFile(
    join(dir, "verification.json"),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        version: after.version,
        legacyVersion: original.version,
        legacyController: original.pid,
        controller: after.pid,
        terminalPid: retained.pid,
        realMissingPreparationMethod: true,
        automaticUpgrade: true,
        onlineBackup: backups,
        terminalRetained: true,
        projectFileRetained: true,
        archivedServiceUnchanged: true,
        retryClicks: 0,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS: actual legacy service upgrades automatically, backs up and retains its terminal. " +
      dir,
  );
} catch (e) {
  await page?.screenshot({ path: join(dir, "failure.png") }).catch(() => {});
  console.log(
    "Legacy startup evidence: " + dir + (old?.exitCode ? "\n" + log : ""),
  );
  throw e;
} finally {
  if (app?.exitCode === null) app.kill();
  await browser?.close().catch(() => {});
  try {
    for (const s of (await rpc("snapshot")).sessions)
      await rpc("session.stop", { id: s.id });
    await rpc("service.shutdown");
  } catch {}
  await delay(400);
  if (old?.exitCode === null) old.kill();
}
