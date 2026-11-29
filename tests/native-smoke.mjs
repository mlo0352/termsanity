import { requireGuiIsolation } from "./gui-isolation.mjs";
requireGuiIsolation({ physicalInput: true });
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile, open } from "node:fs/promises";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { stripVTControlCharacters } from "node:util";
import { nativeCdp, nativeCdpEnvironment } from "./native-cdp.mjs";
const binary = resolve(
  process.argv[2] || "src-tauri/target/release/termsanity.exe",
);
const dir = resolve(".test-data", "native-" + randomUUID());
const debugPort = await new Promise((r) => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => {
    const port = server.address().port;
    server.close(() => r(port));
  });
});
await mkdir(dir, { recursive: true });
const restoreCdp = nativeCdp(binary, debugPort, join(dir, "webview"));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 30000) {
  let last;
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (e) {
      last = e;
    }
    await pause(150);
  }
  throw last || new Error("Native test timed out");
}
let app, browser, creds;
async function launch() {
  const log = await open(join(dir, "desktop.log"), "a");
  app = spawn(binary, [], {
    windowsHide: true,
    env: {
      ...process.env,
      TERMSANITY_DATA: dir,
      TERMSANITY_ROOT: process.cwd(),
      ...nativeCdpEnvironment(join(dir, "webview"), debugPort),
    },
    stdio: ["ignore", log.fd, log.fd],
  });
  await log.close();
  await until(async () => {
    if (app.exitCode !== null)
      throw Error(
        "Packaged UI exited " +
          app.exitCode +
          ". Check desktop.log and startup.log.",
      );
    const r = await fetch("http://127.0.0.1:" + debugPort + "/json/version");
    return r.ok;
  });
  browser = await chromium.connectOverCDP("http://127.0.0.1:" + debugPort);
  return until(() =>
    browser
      .contexts()[0]
      ?.pages()
      .find((p) => p.url().includes("tauri.localhost")),
  );
}
async function rpc(method, params = {}) {
  creds = JSON.parse(await readFile(join(dir, "service.json"), "utf8"));
  const r = await fetch(`http://127.0.0.1:${creds.port}/rpc`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${creds.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ method, params }),
  });
  const b = await r.json();
  if (!r.ok) throw new Error(b.error);
  return b.result;
}
try {
  let page = await launch();
  await page
    .locator('[data-testid="service-connection"][data-connected="true"]')
    .waitFor({ state: "attached", timeout: 30000 });
  assert.equal(await page.getByTestId("pane-group").count(), 1);
  assert.equal(
    await page
      .locator(".brand-mark")
      .evaluate((img) => img.complete && img.naturalWidth === 256),
    true,
  );
  assert.ok(
    !/LOCAL WORKSPACE|Service connected/.test(
      await page.locator(".titlebar").innerText(),
    ),
  );
  assert.equal((await rpc("snapshot")).agents.length, 0);
  assert.equal((await rpc("snapshot")).sessions.length, 0);
  await page
    .getByTestId("pane-group")
    .getByRole("button", { name: "Terminal", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByLabel("Tab name", { exact: true })
    .fill("Terminal");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Add tab", exact: true })
    .click();
  const terminals = page.getByTestId("pane-group").filter({
    has: page.locator(".pane-name").getByText("Terminal", { exact: true }),
  });
  const session = await until(async () =>
    (await rpc("snapshot")).sessions.find(
      (s) => !s.agentId && s.state === "running",
    ),
  );
  let servicePid = creds.pid;
  await until(async () =>
    (await page.locator(".statusbar").innerText()).includes(
      "1 running terminal",
    ),
  );
  assert.ok(
    !/LOCAL|agents|ConPTY/.test(await page.locator(".statusbar").innerText()),
  );
  const input = terminals.locator(".xterm-helper-textarea");
  await input.focus();
  await page.keyboard.type("[Console]::WriteLine('NATIVE-UI-VERIFIED')");
  await page.keyboard.press("Enter");
  await until(async () =>
    stripVTControlCharacters(
      (await rpc("session.output", { id: session.id })).data,
    )
      .split(/\r?\n/)
      .includes("NATIVE-UI-VERIFIED"),
  );
  await page.getByRole("button", { name: "Layout", exact: true }).click();
  await page.screenshot({
    path: "test-results/native-layout-menu.png",
    scale: "css",
  });
  await page.getByRole("button", { name: "Main + stack", exact: true }).click();
  assert.equal(await page.getByTestId("pane-group").count(), 3);
  await page.getByRole("button", { name: "Layout", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Layout name" })
    .fill("Native saved arrangement");
  await page.getByRole("button", { name: "Save layout", exact: true }).click();
  await page
    .locator(".saved-layout-list")
    .getByText("Native saved arrangement", { exact: true })
    .waitFor();
  await page.getByRole("spinbutton", { name: "Grid rows" }).fill("2");
  await page.getByRole("spinbutton", { name: "Grid columns" }).fill("3");
  await page.getByRole("button", { name: "Apply grid", exact: true }).click();
  assert.equal(await page.getByTestId("pane-group").count(), 6);
  await page
    .getByRole("button", { name: "Split pane top and bottom", exact: true })
    .last()
    .click();
  assert.equal(await page.getByTestId("pane-group").count(), 7);
  await terminals
    .getByRole("button", { name: "Pane menu", exact: true })
    .click();
  await page.getByRole("button", { name: "Open pane in a window" }).click();
  const extra = await until(() =>
    browser
      .contexts()[0]
      .pages()
      .find((p) => p.url().includes("pane=")),
  );
  await extra
    .locator('[data-testid="service-connection"][data-connected="true"]')
    .waitFor({ state: "attached", timeout: 30000 });
  assert.equal(await extra.getByTestId("pane-group").count(), 1);
  await extra
    .getByRole("button", { name: "Close window", exact: true })
    .click();
  process.kill(servicePid);
  await until(async () => {
    const s = await rpc("snapshot");
    return s.service.pid !== servicePid;
  });
  servicePid = creds.pid;
  await page
    .locator('[data-testid="service-connection"][data-connected="true"]')
    .waitFor({ state: "attached", timeout: 30000 });
  await input.focus();
  await page.keyboard.type("[Console]::WriteLine('INPUT-AFTER-RECONNECT')");
  await page.keyboard.press("Enter");
  await until(async () =>
    stripVTControlCharacters(
      (await rpc("session.output", { id: session.id })).data,
    )
      .split(/\r?\n/)
      .includes("INPUT-AFTER-RECONNECT"),
  );
  await page.screenshot({
    path: "test-results/native-workspace.png",
    scale: "css",
  });
  app.kill();
  await browser.close().catch(() => {});
  await pause(1200);
  const survivor = (await rpc("snapshot")).sessions.find(
    (s) => s.id === session.id,
  );
  assert.equal(survivor.pid, session.pid);
  assert.equal(survivor.state, "running");
  assert.equal(creds.pid, servicePid);
  // A new UI must replace an older controller without ending detached terminals.
  const previousDiscovery = JSON.parse(
    await readFile(join(dir, "service.json"), "utf8"),
  );
  await writeFile(
    join(dir, "service.json"),
    JSON.stringify({ ...previousDiscovery, version: "0.1.3" }),
  );
  page = await launch();
  await page
    .locator('[data-testid="service-connection"][data-connected="true"]')
    .waitFor({ state: "attached", timeout: 30000 });
  assert.equal(await page.getByTestId("pane-group").count(), 7);
  await page.getByRole("button", { name: "Layout", exact: true }).click();
  await page
    .locator(".saved-layout-list>div")
    .filter({ hasText: "Native saved arrangement" })
    .getByRole("button", { name: "Restore", exact: true })
    .click();
  assert.equal(await page.getByTestId("pane-group").count(), 3);
  assert.equal(
    (await rpc("snapshot")).sessions.find((s) => s.id === session.id).pid,
    session.pid,
  );
  assert.notEqual(creds.pid, servicePid);
  assert.equal(
    JSON.parse(await readFile(join(dir, "service.json"), "utf8")).version,
    JSON.parse(await readFile(resolve("package.json"), "utf8")).version,
  );
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page
    .getByRole("checkbox", {
      name: "Automatic CLI delivery by default",
      exact: true,
    })
    .check();
  await until(
    async () =>
      (await rpc("snapshot")).projects[0].cliAutomationDefault === true,
  );
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page
    .getByRole("button", { name: "New nested tab", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "AI agent", exact: true }).click();
  assert.equal(
    await dialog
      .getByRole("checkbox", { name: "Automatic CLI delivery", exact: false })
      .isChecked(),
    true,
  );
  await dialog
    .getByLabel("Tab name", { exact: true })
    .fill("Native receiving agent");
  await dialog.getByLabel("Provider", { exact: true }).selectOption("generic");
  await dialog
    .getByLabel("Executable path", { exact: true })
    .fill(process.execPath);
  await dialog
    .getByLabel("Arguments", { exact: true })
    .fill(
      [
        resolve("tests/fixtures/interactive-agent.cjs"),
        join(dir, "native-submissions.jsonl"),
        "700",
      ]
        .map((value) => '"' + value + '"')
        .join(" "),
    );
  await dialog.getByRole("button", { name: "Add agent", exact: true }).click();
  const cli = await until(async () =>
    (await rpc("snapshot")).sessions.find(
      (s) => s.title === "Native receiving agent" && s.cli?.state === "ready",
    ),
  );
  // Exercise an actual Windows OLE directory drop, not a synthetic DOM File.
  const folder = join(dir, "Folder with spaces");
  await mkdir(folder);
  const composer = page.getByRole("textbox", {
    name: "Message to agent",
    exact: true,
  });
  await composer.scrollIntoViewIfNeeded();
  const box = await composer.boundingBox();
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  await new Promise((done, fail) => {
    const drag = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-Sta",
        "-File",
        resolve("tests/fixtures/drop-folder.ps1"),
        "-Folder",
        folder,
        "-AppProcessId",
        String(app.pid),
        "-ClientX",
        String(Math.round((box.x + box.width / 2) * dpr)),
        "-ClientY",
        String(Math.round((box.y + box.height / 2) * dpr)),
      ],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    let error = "";
    drag.stderr.on("data", (chunk) => (error += chunk));
    drag.once("error", fail);
    drag.once("exit", (code) =>
      code === 0
        ? done()
        : fail(Error(error || "File drop fixture failed " + code)),
    );
  });
  await until(async () => (await composer.inputValue()) === '"' + folder + '"');
  assert.equal(
    (await rpc("snapshot")).deliveries.filter((d) => d.agentId === cli.agentId)
      .length,
    0,
    "dropping a folder must never submit a prompt",
  );
  await page
    .getByRole("textbox", { name: "Message to agent", exact: true })
    .fill("Native CLI delivery works");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await until(async () =>
    (await page.locator(".delivery-list>summary").innerText()).includes(
      "Answered",
    ),
  );
  await page
    .getByRole("switch", { name: "Automatic CLI delivery", exact: true })
    .click();
  await until(
    async () =>
      (await rpc("snapshot")).agents.find((a) => a.id === cli.agentId).mode ===
      "human_takeover",
  );
  assert.equal(
    (await rpc("snapshot")).sessions.find((s) => s.id === cli.id).pid,
    cli.pid,
  );
  // Native file drops replace WebView2's HTML OLE drag target. Pointer tab moves
  // must therefore keep working and retain the exact terminal process.
  const agentTab = page.getByRole("tab", { name: /^Native receiving agent/ });
  const sourceGroup = await agentTab.evaluate(
    (el) => el.closest("[data-group-id]").dataset.groupId,
  );
  const destination = page
    .locator("[data-group-id]")
    .filter({ hasNot: agentTab })
    .first();
  const destinationId = await destination.getAttribute("data-group-id");
  assert.notEqual(sourceGroup, destinationId);
  const from = await agentTab.boundingBox();
  const to = await destination.locator(".pane-header").boundingBox();
  await page.mouse.move(from.x + 24, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 50, to.y + to.height / 2, { steps: 20 });
  await page.mouse.up();
  await until(
    async () =>
      (await agentTab.evaluate(
        (el) => el.closest("[data-group-id]").dataset.groupId,
      )) === destinationId,
  );
  assert.equal(
    (await rpc("snapshot")).sessions.find((s) => s.id === cli.id).pid,
    cli.pid,
  );
  await page.locator(".delivery-list>summary").click();
  await page.getByText("Agent response", { exact: true }).click();
  await page.screenshot({
    path: "test-results/native-cli-modes.png",
    scale: "css",
  });
  console.log(
    "PASS: packaged Tauri/WebView2 boots its bundled runtime, delivers CLI messages, preserves per-instance modes and project defaults, accepts ConPTY input, and survives controller/UI recovery with identical terminal PIDs.",
  );
} finally {
  if (app?.exitCode === null) app.kill();
  await browser?.close().catch(() => {});
  restoreCdp();
  try {
    const s = await rpc("snapshot");
    for (const session of s.sessions)
      await rpc("session.stop", { id: session.id });
    await rpc("service.shutdown");
  } catch {}
}
