import { requireGuiIsolation } from "./gui-isolation.mjs";
requireGuiIsolation();
// Real WebView2/ConPTY, isolated data, no VM or user conversations.
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { until, delay } from "./tooling-helper.mjs";
const dir = resolve(".test-data", "native-resize-recovery-" + randomUUID());
await mkdir(dir, { recursive: true });
const port = await new Promise((r) => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => {
    const p = server.address().port;
    server.close(() => r(p));
  });
});
let app, browser, page;
async function rpc(method, params = {}) {
  const c = JSON.parse(await readFile(join(dir, "service.json"), "utf8"));
  const r = await fetch(`http://127.0.0.1:${c.port}/rpc`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + c.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ method, params }),
  });
  const b = await r.json();
  if (!r.ok) throw new Error(b.error);
  return b.result;
}
try {
  app = spawn(resolve(process.argv[2] || "TermSanity.exe"), [], {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      TERMSANITY_DATA: dir,
      TERMSANITY_ROOT: dir,
      APPDATA: join(dir, "appdata"),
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
  await rpc("settings.update", { theme: "dark" });
  const project = await rpc("project.create", {
    name: "Native resize check",
    root: dir,
  });
  const session = await rpc("session.create", {
    projectId: project.id,
    title: "Scrollback",
    cwd: dir,
    executable: process.execPath,
    args: [
      resolve("tests/fixtures/resize-terminal.cjs"),
      join(dir, "resizes.jsonl"),
    ],
  });
  await rpc("session.start", { id: session.id });
  const running = await until(async () => {
    const s = (await rpc("snapshot")).sessions.find((s) => s.id === session.id);
    return s.state === "running" && s.pid && s;
  });
  const tab = randomUUID(),
    note = randomUUID();
  await rpc("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout: {
      id: randomUUID(),
      type: "split",
      direction: "row",
      ratio: 0.7,
      children: [
        {
          id: randomUUID(),
          type: "group",
          tabs: [
            {
              id: tab,
              kind: "terminal",
              subjectId: session.id,
              title: session.title,
            },
          ],
          active: tab,
        },
        {
          id: randomUUID(),
          type: "group",
          tabs: [{ id: note, kind: "notes", title: "Notes" }],
          active: note,
        },
      ],
    },
  });
  const db = new DatabaseSync(join(dir, "workspace.sqlite"));
  for (const [kind, status, text] of [
    ["queued", "needs-review", "Pending after interruption"],
    ["queued", "dismissed", "Already dismissed"],
    ["submitted", "sent", "Previously sent message"],
  ]) {
    const b = {
      id: randomUUID(),
      projectId: project.id,
      sessionId: session.id,
      kind,
      status,
      text,
      createdAt: new Date().toISOString(),
    };
    db.prepare(
      "INSERT INTO resources(kind,id,project_id,json) VALUES('prompt-backup',?,?,?)",
    ).run(b.id, project.id, JSON.stringify(b));
  }
  db.close();
  await page.addInitScript(() => {
    window.__sizes = [];
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      try {
        const m = JSON.parse(data);
        if (m.type === "resize") window.__sizes.push(m);
      } catch {}
      return send.call(this, data);
    };
  });
  await page.reload();
  await page
    .locator(".sidebar")
    .getByRole("button", { name: /^Native resize check\b/ })
    .click();
  const terminal = page.locator(".xterm");
  await until(async () =>
    (await terminal.innerText()).includes("READY FOR RESIZE"),
  );
  await delay(450);
  await page.evaluate(() => {
    window.__sizes = [];
  });
  for (let i = 0; i < 4; i++)
    await terminal.click({ position: { x: 100, y: 75 } });
  await delay(200);
  assert.equal(await page.evaluate(() => window.__sizes.length), 0);
  const bottomLine = await page.locator(".xterm-rows>div").first().innerText();
  await terminal.hover();
  await page.mouse.wheel(0, -300);
  await delay(200);
  const firstLine = await page.locator(".xterm-rows>div").first().innerText();
  assert.notEqual(firstLine, bottomLine);
  const divider = page.getByRole("separator").first();
  const bounds = await divider.boundingBox();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 100);
  await page.mouse.down();
  await page.mouse.move(bounds.x - 110, bounds.y + 100, { steps: 8 });
  await page.mouse.up();
  await delay(700);
  assert.equal(await page.evaluate(() => window.__sizes.length), 1);
  assert.equal(
    await page.locator(".xterm-rows>div").first().innerText(),
    firstLine,
  );
  await page.screenshot({ path: join(dir, "resized-history.png") });
  const recovery = page.locator(".input-recovery");
  await recovery.locator(":scope>summary").click();
  await recovery
    .getByRole("button", { name: "Dismiss saved copy", exact: true })
    .click();
  await until(async () =>
    (await recovery.locator(":scope>summary").innerText()).includes(
      "Input history",
    ),
  );
  assert.equal(
    await recovery
      .getByRole("button", { name: "Dismiss saved copy", exact: true })
      .count(),
    0,
  );
  await recovery.locator(".sent-input-history>summary").click();
  assert.ok((await recovery.innerText()).includes("Previously sent message"));
  assert.ok(!(await recovery.innerText()).includes("Already dismissed"));
  await page.screenshot({ path: join(dir, "sent-history.png") });
  await page
    .locator(".project-folder")
    .getByRole("button", { name: "Project details", exact: true })
    .click();
  await page.getByRole("dialog").waitFor();
  assert.equal(
    await page
      .getByRole("dialog")
      .getByRole("textbox", { name: "Project name" })
      .inputValue(),
    project.name,
  );
  assert.equal(
    (await rpc("snapshot")).sessions.find((s) => s.id === session.id).pid,
    running.pid,
  );
  await writeFile(
    join(dir, "verification.json"),
    JSON.stringify(
      {
        version: JSON.parse(await readFile(join(dir, "service.json"), "utf8"))
          .version,
        clicksDoNotResize: true,
        dragSendsOneResize: true,
        scrollbackPositionRetained: true,
        livePidRetained: true,
        dismissalClearsOnlyUnsentWarning: true,
        sentHistoryKept: true,
        projectDetailsLabeled: true,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS: native resize, input recovery and project details. " + dir,
  );
} catch (e) {
  await page?.screenshot({ path: join(dir, "failure.png") }).catch(() => {});
  console.log("Native resize/recovery evidence: " + dir);
  throw e;
} finally {
  if (app?.exitCode === null) app.kill();
  await browser?.close().catch(() => {});
  try {
    for (const s of (await rpc("snapshot")).sessions)
      await rpc("session.stop", { id: s.id });
    await rpc("service.shutdown");
  } catch {}
  await delay(300);
}
