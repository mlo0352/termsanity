import { requireGuiIsolation } from "./gui-isolation.mjs";
requireGuiIsolation();
import { nativeCdp, nativeCdpEnvironment } from "./native-cdp.mjs";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { toolingService, until, delay } from "./tooling-helper.mjs";
const root = resolve(".test-data", "native-startup-" + randomUUID()),
  projectRoot = join(root, "project");
await mkdir(projectRoot, { recursive: true });
await writeFile(
  join(projectRoot, "package.json"),
  JSON.stringify({ scripts: { slow: "node slow.cjs" } }),
);
await writeFile(
  join(projectRoot, "slow.cjs"),
  "console.log('active startup fixture');setInterval(()=>{},1000)",
);
const cleanup = [];
const s = await toolingService(
  { after: (fn) => cleanup.push(fn) },
  "native-startup-controller",
  join(root, "data"),
);
const port = await new Promise((r) => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => {
    const p = server.address().port;
    server.close(() => r(p));
  });
});
let app, browser, page;
let restoreCdp = () => {};
async function rpc(method, params = {}) {
  const c = JSON.parse(await readFile(join(s.dir, "service.json"), "utf8"));
  const res = await fetch(`http://127.0.0.1:${c.port}/rpc`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + c.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ method, params }),
  });
  const b = await res.json();
  if (!res.ok) throw Error(b.error);
  return b.result;
}
try {
  const project = await rpc("project.create", {
    name: "Startup preflight",
    root: projectRoot,
  });
  const shell = (await rpc("shell.profiles"))[0];
  const session = await rpc("session.create", {
    projectId: project.id,
    title: "Keep alive",
    executable: shell.executable,
    args: ["-NoLogo", "-NoProfile"],
    cwd: projectRoot,
  });
  await rpc("session.start", { id: session.id });
  const terminal = await until(async () => {
    const v = (await rpc("snapshot")).sessions.find((x) => x.id === session.id);
    return v?.state === "running" && v;
  });
  const run = await rpc("test.run", { projectId: project.id, script: "slow" });
  await until(async () =>
    /active startup fixture/.test(
      (await rpc("test.get", { id: run.id })).output,
    ),
  );
  restoreCdp = nativeCdp(
    resolve(process.argv[2] || "TermSanity.exe"),
    port,
    join(root, "webview"),
  );
  app = spawn(resolve(process.argv[2] || "TermSanity.exe"), [], {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      TERMSANITY_DATA: s.dir,
      ...nativeCdpEnvironment(join(root, "webview"), port),
    },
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
  // The existing development controller has a different runtime root. Bootstrap
  // must refuse to replace it while its project test owns a child process.
  await page
    .getByText(/Stop project tests before installing the update/)
    .waitFor({ timeout: 30000 });
  assert.equal(
    JSON.parse(await readFile(join(s.dir, "service.json"), "utf8")).pid,
    s.child.pid,
  );
  assert.equal((await rpc("test.get", { id: run.id })).state, "running");
  assert.equal(
    (await rpc("snapshot")).sessions.find((x) => x.id === session.id).pid,
    terminal.pid,
  );
  await page.screenshot({ path: join(root, "active-work-blocked.png") });
  await rpc("test.stop", { id: run.id });
  await until(
    async () => (await rpc("test.get", { id: run.id })).state !== "running",
  );
  await page
    .getByRole("button", { name: "Retry connection", exact: true })
    .click();
  await page
    .locator('[data-testid="service-connection"][data-connected="true"]')
    .waitFor({ state: "attached", timeout: 30000 });
  const after = JSON.parse(await readFile(join(s.dir, "service.json"), "utf8"));
  assert.notEqual(after.pid, s.child.pid);
  await until(
    async () =>
      (await rpc("snapshot")).sessions.find((x) => x.id === session.id).pid ===
      terminal.pid,
  );
  await writeFile(
    join(root, "verification.json"),
    JSON.stringify(
      {
        version: after.version,
        at: new Date().toISOString(),
        controllerBefore: s.child.pid,
        controllerAfter: after.pid,
        terminalPid: terminal.pid,
        verified: [
          "active project test blocks native controller replacement with a visible reason",
          "test and terminal remain alive while replacement is blocked",
          "explicit retry after stopping the test activates packaged controller",
          "independent terminal retains its PID",
        ],
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    "PASS: native startup preflight. " + join(root, "verification.json"),
  );
} catch (e) {
  await page?.screenshot({ path: join(root, "failure.png") }).catch(() => {});
  console.log("Startup evidence: " + root);
  throw e;
} finally {
  if (app?.exitCode === null) app.kill();
  await browser?.close().catch(() => {});
  restoreCdp();
  try {
    const snap = await rpc("snapshot");
    for (const session of snap.sessions)
      await rpc("session.stop", { id: session.id });
    for (const project of snap.projects) {
      const list = await rpc("test.list", { projectId: project.id });
      for (const run of list.runs)
        if (run.state === "running") await rpc("test.stop", { id: run.id });
    }
    await rpc("service.shutdown");
  } catch {}
  for (const fn of cleanup) await fn();
  await delay(300);
}
