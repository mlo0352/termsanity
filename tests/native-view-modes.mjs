import { requireGuiIsolation } from "./gui-isolation.mjs";
requireGuiIsolation({ physicalInput: true });
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { until, delay } from "./tooling-helper.mjs";
const dir = resolve(".test-data", "native-modes-" + randomUUID());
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
  const r = await fetch(`http://127.0.0.1:${creds.port}/rpc`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + creds.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ method, params }),
  });
  const b = await r.json();
  if (!r.ok) throw Error(b.error);
  return b.result;
}
const actualFullscreen = (p, label = "main") =>
  p.evaluate(
    (label) =>
      window.__TAURI_INTERNALS__.invoke("plugin:window|is_fullscreen", {
        label,
      }),
    label,
  );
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
    input = join(dir, "keys.txt"),
    session = await rpc("session.create", {
      projectId: project.id,
      title: "Native mode terminal",
      cwd: dir,
      executable: process.execPath,
      args: [resolve("tests/fixtures/terminal-links.cjs"), input],
    });
  const tab = randomUUID(),
    note = randomUUID();
  await rpc("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout: {
      ...project.layout,
      tabs: [
        {
          id: tab,
          kind: "terminal",
          title: "Native mode terminal",
          subjectId: session.id,
        },
        { id: note, kind: "notes", title: "Native mode notes" },
      ],
      active: tab,
    },
  });
  await rpc("session.start", { id: session.id });
  const live = await until(async () => {
    const s = (await rpc("snapshot")).sessions.find((x) => x.id === session.id);
    return s?.state === "running" && s;
  });
  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.press("Control+b");
  await until(async () => (await readFile(input, "utf8")).includes("\x02"));
  assert.equal(await actualFullscreen(page), false);
  await page.keyboard.press("F11");
  await until(() => actualFullscreen(page));
  await until(
    async () =>
      (await page.locator(".app-shell").getAttribute("data-fullscreen")) ===
      "true",
  );
  assert.equal(await page.locator(".titlebar").isVisible(), true);
  await page.keyboard.press("Shift+F11");
  await page.getByRole("toolbar", { name: "Focus controls" }).waitFor();
  assert.equal(await actualFullscreen(page), true);
  assert.equal(await page.locator(".sidebar").isVisible(), false);
  assert.equal(await page.locator(".workspace-heading").isVisible(), false);
  await page.getByRole("tab", { name: /Native mode notes/ }).click();
  await page.getByRole("tab", { name: /Native mode terminal/ }).click();
  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.press("Control+b");
  await until(async () => (await page.getByRole("menubar").count()) === 0);
  await page
    .getByRole("button", { name: "Show focus menu", exact: true })
    .click();
  await page.getByRole("menubar").waitFor();
  await page.screenshot({
    path: join(dir, "focus-fullscreen.png"),
    scale: "css",
  });
  await page
    .getByRole("button", { name: "Exit full screen", exact: true })
    .click();
  await until(async () => !(await actualFullscreen(page)));
  assert.equal(
    await page.getByRole("toolbar", { name: "Focus controls" }).isVisible(),
    true,
  );
  await page
    .getByRole("button", { name: "Exit focus mode", exact: true })
    .click();
  await page.locator(".titlebar").waitFor();
  const keys = await readFile(input, "utf8");
  assert.equal(keys.split("\x02").length - 1, 1);
  assert.doesNotMatch(keys, /\x1b\[(?:23|24)(?:;\d+)?~/);
  assert.equal(
    (await rpc("snapshot")).sessions.find((s) => s.id === session.id).pid,
    live.pid,
  );
  // A detached pane is another independent native window, not a global mode.
  await page.evaluate(
    ({ projectId, paneId }) =>
      window.__TAURI_INTERNALS__.invoke("new_window", { projectId, paneId }),
    { projectId: project.id, paneId: project.layout.id },
  );
  const detached = await until(() =>
    browser
      .contexts()[0]
      .pages()
      .find((p) => p.url().includes("pane=" + project.layout.id)),
  );
  await detached
    .locator('[data-testid="service-connection"][data-connected="true"]')
    .waitFor({ state: "attached" });
  const label = "pane-" + project.layout.id;
  await detached.keyboard.press("F11");
  await until(() => actualFullscreen(detached, label));
  assert.equal(await actualFullscreen(page), false);
  await detached.keyboard.press("F11");
  await until(async () => !(await actualFullscreen(detached, label)));
  await detached
    .evaluate(
      (label) =>
        window.__TAURI_INTERNALS__.invoke("plugin:window|close", { label }),
      label,
    )
    .catch(() => {});
  await writeFile(
    join(dir, "verification.json"),
    JSON.stringify(
      {
        version: creds.version,
        at: new Date().toISOString(),
        terminalPid: live.pid,
        verified: [
          "real native full-screen state, not a CSS simulation",
          "F11 and Shift+F11 work from terminal input",
          "full-screen and focus states are independent",
          "focus hides workspace chrome and preserves nested tabs",
          "visible exits and menu toggle remain accessible",
          "Ctrl+B outside focus reaches the CLI; mode shortcuts do not",
          "same terminal PID after mode changes",
          "detached pane full screen is independent of main window",
        ],
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    "PASS: native full screen and focus. " + join(dir, "verification.json"),
  );
} catch (e) {
  await page?.screenshot({ path: join(dir, "failure.png") }).catch(() => {});
  console.log("Native mode evidence: " + dir);
  throw e;
} finally {
  try {
    if (page && !page.isClosed())
      await page.evaluate(() =>
        window.__TAURI_INTERNALS__.invoke("plugin:window|set_fullscreen", {
          label: "main",
          value: false,
        }),
      );
  } catch {}
  if (app?.exitCode === null) app.kill();
  await browser?.close().catch(() => {});
  try {
    const snap = await rpc("snapshot");
    for (const s of snap.sessions) await rpc("session.stop", { id: s.id });
    await rpc("service.shutdown");
  } catch {}
  await delay(300);
}
