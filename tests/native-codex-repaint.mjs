import { requireGuiIsolation } from "./gui-isolation.mjs";
requireGuiIsolation();
// Real Codex + real WebView2/ConPTY. Private home, generated transcript, loopback model.
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { WebSocket } from "ws";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { until, delay } from "./tooling-helper.mjs";
import {
  codexRepaintFixture,
  samplePaint,
  finishPaintSample,
} from "./codex-repaint-fixture.mjs";
const dir = resolve(".test-data", "native-codex-repaint-" + randomUUID());
await mkdir(dir, { recursive: true });
const fixture = await codexRepaintFixture(dir, 1800);
const port = await new Promise((r) => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => {
    const p = server.address().port;
    server.close(() => r(p));
  });
});
let app, browser, page, socket;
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
      TERMSANITY_ROOT: fixture.cwd,
      CODEX_HOME: fixture.home,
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
    name: "Codex repaint check",
    root: fixture.cwd,
  });
  const session = await rpc("session.create", {
    projectId: project.id,
    title: "Controlled Codex",
    executable: "powershell.exe",
    args: [],
    cwd: fixture.cwd,
    provider: "codex",
    adapter: "cli",
    cliAutomation: false,
    cliArgs: [
      "--no-daemon",
      "--ask-for-approval",
      "never",
      "--sandbox",
      "read-only",
      "--model",
      "local",
    ],
  });
  const tab = randomUUID();
  await rpc("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout: {
      ...project.layout,
      tabs: [
        { id: tab, kind: "agent", subjectId: session.id, title: session.title },
      ],
      active: tab,
    },
  });
  await rpc("session.launchAgent", { id: session.id });
  await until(
    async () =>
      (await rpc("snapshot")).sessions.find((s) => s.id === session.id)
        ?.activity?.state === "idle",
  );
  const config = JSON.parse(
    await readFile(join(dir, "hosts", session.id + ".json"), "utf8"),
  );
  socket = new WebSocket(`ws://127.0.0.1:${config.port}`, {
    headers: { Authorization: "Bearer " + config.token },
  });
  await new Promise((r) => socket.once("open", r));
  socket.send(
    JSON.stringify({
      type: "input",
      data: "Give the controlled test reply. Do not use tools.",
    }),
  );
  await delay(250);
  socket.send(JSON.stringify({ type: "input", data: "\r" }));
  await until(async () =>
    (await rpc("session.output", { id: session.id })).data.includes(
      "FINAL RESIZE FIXTURE LINE",
    ),
  );
  await until(
    async () =>
      (await rpc("snapshot")).sessions.find((s) => s.id === session.id)
        ?.activity?.state === "idle",
  );
  await page
    .locator(".sidebar")
    .getByRole("button", { name: /^Codex repaint check\b/ })
    .click();
  await until(async () =>
    (await page.locator(".xterm .xterm-screen").innerText()).includes(
      "FINAL RESIZE FIXTURE LINE",
    ),
  );
  await page.locator(".terminal-resize-frame").waitFor({ state: "detached" });
  await delay(300);
  const before = (await rpc("snapshot")).sessions.find(
    (s) => s.id === session.id,
  );
  // Positive control: remove just the visual hold, reproducing the old renderer.
  await page.evaluate(() => {
    window.__oldRenderer = new MutationObserver(() =>
      document
        .querySelectorAll(".terminal-resize-frame")
        .forEach((el) => el.remove()),
    );
    window.__oldRenderer.observe(document.querySelector(".terminal-surface"), {
      childList: true,
    });
  });
  await samplePaint(page, fixture.count);
  await page
    .getByRole("button", { name: "Toggle project sidebar", exact: true })
    .click();
  await delay(2000);
  await until(async () =>
    (await page.locator(".xterm .xterm-screen").innerText()).includes(
      "FINAL RESIZE FIXTURE LINE",
    ),
  );
  await delay(300);
  const control = await finishPaintSample(page);
  await writeFile(join(dir, "control-samples.json"), JSON.stringify(control));
  await page.evaluate(() => window.__oldRenderer.disconnect());
  assert.ok(
    control.some((f) => f.earlyHistory),
    "positive control must expose the old visible history replay",
  );
  await samplePaint(page, fixture.count);
  await page
    .getByRole("button", { name: "Toggle project sidebar", exact: true })
    .click();
  await page.locator(".terminal-resize-frame").waitFor();
  await page.screenshot({ path: join(dir, "codex-resize-held.png") });
  await page.locator(".terminal-resize-frame").waitFor({ state: "detached" });
  await until(async () =>
    (await page.locator(".xterm .xterm-screen").innerText()).includes(
      "FINAL RESIZE FIXTURE LINE",
    ),
  );
  const samples = await finishPaintSample(page);
  await writeFile(join(dir, "paint-samples.json"), JSON.stringify(samples));
  assert.ok(samples.some((f) => f.held));
  assert.equal(
    samples.some((f) => f.earlyHistory),
    false,
  );
  const after = (await rpc("snapshot")).sessions.find(
    (s) => s.id === session.id,
  );
  assert.equal(after.pid, before.pid);
  assert.equal(after.conversation.nativeId, before.conversation.nativeId);
  assert.equal(fixture.requests(), 1);
  await page.screenshot({ path: join(dir, "codex-resize-complete.png") });
  await writeFile(
    join(dir, "verification.json"),
    JSON.stringify(
      {
        version: JSON.parse(await readFile(join(dir, "service.json"), "utf8"))
          .version,
        realCodex: true,
        inlineMode: true,
        localMockOnly: true,
        transcriptLines: fixture.count,
        positiveControlVisibleReplay: true,
        noIntermediateHistoryFrames: true,
        samePid: true,
        sameConversation: true,
        modelRequests: fixture.requests(),
        samples: samples.length,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS: native real Codex resize paints atomically; positive control reproduces history replay. " +
      dir,
  );
} catch (e) {
  await page?.screenshot({ path: join(dir, "failure.png") }).catch(() => {});
  console.log("Native Codex repaint evidence: " + dir);
  throw e;
} finally {
  socket?.close();
  if (app?.exitCode === null) app.kill();
  await browser?.close().catch(() => {});
  try {
    for (const s of (await rpc("snapshot")).sessions)
      await rpc("session.stop", { id: s.id });
    await rpc("service.shutdown");
  } catch {}
  await fixture.close();
  await delay(300);
}
