import { requireGuiIsolation } from "./gui-isolation.mjs";
requireGuiIsolation({ physicalInput: true });
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { chromium } from "playwright";
import { until, delay } from "./tooling-helper.mjs";
import { exerciseCopy } from "./terminal-copy-helper.mjs";
const dir = resolve(".test-data", "native-copy-" + randomUUID());
await mkdir(dir, { recursive: true });
const port = await new Promise((r) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => r(p));
  });
});
let app, browser, page, creds;
async function rpc(method, params = {}) {
  creds = JSON.parse(await readFile(join(dir, "service.json"), "utf8"));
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
try {
  app = spawn(resolve(process.argv[2] || "TermSanity.exe"), [], {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      TERMSANITY_DATA: dir,
      APPDATA: join(dir, "appdata"),
      TERMSANITY_ROOT: dir,
      WEBVIEW2_USER_DATA_FOLDER: join(dir, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port,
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
  await page
    .locator('[data-testid="service-connection"][data-connected="true"]')
    .waitFor({ state: "attached" });
  const project = (await rpc("snapshot")).projects[0],
    input = join(dir, "input.txt");
  let session = await rpc("session.create", {
    projectId: project.id,
    title: "Native copy",
    cwd: dir,
    executable: process.execPath,
    args: [resolve("tests/fixtures/copy-terminal.cjs"), input],
  });
  const tab = randomUUID();
  await rpc("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout: {
      ...project.layout,
      tabs: [
        {
          id: tab,
          kind: "terminal",
          title: "Native copy",
          subjectId: session.id,
        },
      ],
      active: tab,
    },
  });
  await rpc("session.start", { id: session.id });
  session = await until(async () => {
    const v = (await rpc("snapshot")).sessions.find((s) => s.id === session.id);
    return v.state === "running" && v;
  });
  await exerciseCopy(page, session, rpc, () => readFile(input, "utf8"));
  await writeFile(
    join(dir, "verification.json"),
    JSON.stringify(
      {
        version: creds.version,
        at: new Date().toISOString(),
        terminalPid: session.pid,
        verified: [
          "native xterm mouse selection copied with Ctrl+C",
          "Ctrl+Shift+C copies without an interrupt",
          "failed clipboard writes do not interrupt the CLI",
          "copy preserves the live terminal PID",
          "Ctrl+C without selection still sends an interrupt",
        ],
        note: "Clipboard writes intercepted at the browser API boundary; the user clipboard was not overwritten.",
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    "PASS: native terminal copy/interrupt behavior. " +
      join(dir, "verification.json"),
  );
} catch (e) {
  await page?.screenshot({ path: join(dir, "failure.png") }).catch(() => {});
  console.log("Native copy evidence: " + dir);
  throw e;
} finally {
  if (app?.exitCode === null) app.kill();
  await browser?.close().catch(() => {});
  try {
    const snap = await rpc("snapshot");
    for (const s of snap.sessions) await rpc("session.stop", { id: s.id });
    await rpc("service.shutdown");
  } catch {}
  await delay(300);
}
