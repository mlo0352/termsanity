import { requireGuiIsolation } from "./gui-isolation.mjs";
requireGuiIsolation({ physicalInput: true });
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { createServer } from "node:net";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { until } from "./tooling-helper.mjs";
import {
  installLinkSpies,
  exerciseTerminalLinks,
  hoverLink,
} from "./terminal-links-helper.mjs";

const binary = resolve(process.argv[2] || "TermSanity.exe");
const dir = resolve(".test-data", "native-links-" + randomUUID());
await mkdir(dir, { recursive: true });
const debugPort = await new Promise((r) => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => {
    const port = server.address().port;
    server.close(() => r(port));
  });
});
let app, browser, creds;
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
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body.result;
}
try {
  app = spawn(binary, [], {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      TERMSANITY_DATA: dir,
      TERMSANITY_ROOT: process.cwd(),
      WEBVIEW2_USER_DATA_FOLDER: join(dir, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--remote-debugging-port=" + debugPort,
    },
  });
  await until(
    async () => (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).ok,
  );
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
  const page = await until(() =>
    browser
      .contexts()[0]
      ?.pages()
      .find((p) => p.url().includes("tauri.localhost")),
  );
  await page
    .locator('[data-testid="service-connection"][data-connected="true"]')
    .waitFor({ state: "attached" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const project = (await rpc("snapshot")).projects[0];
  const input = join(dir, "mouse-input.txt");
  const session = await rpc("session.create", {
    projectId: project.id,
    title: "Terminal links",
    executable: process.execPath,
    args: [resolve("tests/fixtures/terminal-links.cjs"), input],
    cwd: project.root,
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
          title: "Terminal links",
          subjectId: session.id,
        },
      ],
      active: tab,
    },
  });
  await rpc("session.start", { id: session.id });
  await page.reload();
  await page
    .locator('[data-testid="service-connection"][data-connected="true"]')
    .waitFor({ state: "attached" });
  await installLinkSpies(page, true);
  let received = "";
  try {
    await exerciseTerminalLinks(page, async () => {
      received = await readFile(input, "utf8");
    });
  } catch (e) {
    await page.screenshot({ path: join(dir, "failure.png") });
    await writeFile(
      join(dir, "failure.json"),
      JSON.stringify(
        {
          error: e.message,
          errors,
          state: await page.evaluate(() => ({
            opens: window.__linkOpens,
            copies: window.__linkCopies,
            title: document.querySelector(".terminal-surface")?.title,
            notifications: [
              ...document.querySelectorAll('[role="status"]'),
            ].map((e) => e.textContent),
          })),
        },
        null,
        2,
      ),
    );
    console.log("Native link failure evidence: " + dir);
    throw e;
  }
  assert.doesNotMatch(received, /\x1b\[B|\r|\x1b\[<1[6-9];|\x1b\[<2;/);
  assert.deepEqual(errors, []);
  await hoverLink(
    page,
    4,
    2,
    "https://example.com/hidden-target?from=codex#details",
  );
  await page.mouse.down({ button: "right" });
  await page.mouse.up({ button: "right" });
  await page.getByRole("menu", { name: "Terminal link actions" }).waitFor();
  await page.screenshot({ path: join(dir, "link-menu.png"), scale: "css" });
  const report = {
    version: creds.version,
    binary,
    sha256: createHash("sha256")
      .update(await readFile(binary))
      .digest("hex"),
    at: new Date().toISOString(),
    verified: [
      "Ctrl+click",
      "right-click menu suppresses native edit menu",
      "menu anchor and viewport bounds",
      "actual OSC 8 destination",
      "URL copy clipboard API",
      "wrapped URLs",
      "Unicode prefixes",
      "keyboard menu navigation",
      "no CLI mouse/key input from link actions",
      "normal terminal context menu retained",
    ],
    note: "OS browser opening and clipboard writes are intercepted at their API boundaries.",
  };
  await writeFile(
    join(dir, "verification.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(
    "PASS: native WebView2 terminal link controls. Report: " +
      join(dir, "verification.json"),
  );
} finally {
  if (app?.exitCode === null) app.kill();
  await browser?.close().catch(() => {});
  try {
    const snapshot = await rpc("snapshot");
    for (const session of snapshot.sessions)
      await rpc("session.stop", { id: session.id });
    await rpc("service.shutdown");
  } catch {}
}
