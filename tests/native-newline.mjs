import { requireGuiIsolation } from "./gui-isolation.mjs";
requireGuiIsolation({ physicalInput: true });
// Real Codex TUI, isolated project and a loopback-only failing model provider.
// No external model call or generated command is permitted by this fixture.
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { createServer as netServer } from "node:net";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { until } from "./tooling-helper.mjs";
import { stripVTControlCharacters } from "node:util";

const binary = resolve(process.argv[2] || "TermSanity.exe");
const dir = resolve(".test-data", "native-newline-" + randomUUID());
const root = join(dir, "project");
await mkdir(root, { recursive: true });
const debugPort = await new Promise((r) => {
  const server = netServer();
  server.listen(0, "127.0.0.1", () => {
    const port = server.address().port;
    server.close(() => r(port));
  });
});
const requests = [];
const mock = createServer((req, res) => {
  let body = "";
  req.on("data", (data) => {
    body += data;
  });
  req.on("end", () => {
    if (req.method === "POST" && req.url?.includes("responses"))
      requests.push(JSON.parse(body));
    res.writeHead(503, { "Content-Type": "application/json" }).end(
      JSON.stringify({
        error: {
          message: "Local newline validation; no external model request",
        },
      }),
    );
  });
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
let app, browser, creds;
async function rpc(method, params = {}) {
  creds = JSON.parse(await readFile(join(dir, "service.json"), "utf8"));
  const response = await fetch(`http://127.0.0.1:${creds.port}/rpc`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + creds.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ method, params }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body.result;
}
function strings(value) {
  return typeof value === "string"
    ? [value]
    : value && typeof value === "object"
      ? Object.values(value).flatMap(strings)
      : [];
}
try {
  app = spawn(binary, [], {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      TERMSANITY_DATA: dir,
      TERMSANITY_ROOT: root,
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
  const project = (await rpc("snapshot")).projects[0];
  const codex = await rpc("session.create", {
    projectId: project.id,
    title: "Codex multiline",
    provider: "codex",
    adapter: "cli",
    cliAutomation: false,
    executable: "powershell.exe",
    args: [],
    cwd: root,
    cliArgs: [
      "--no-daemon",
      "--sandbox",
      "read-only",
      "--ask-for-approval",
      "never",
      "--model",
      "termsanity-test",
      "-c",
      'model_provider="termsanity_test"',
      "-c",
      `model_providers.termsanity_test={name="TermSanity local fixture",base_url="http://127.0.0.1:${mock.address().port}/v1",wire_api="responses",requires_openai_auth=false,request_max_retries=0,stream_max_retries=0}`,
    ],
  });
  const shell = await rpc("session.create", {
    projectId: project.id,
    title: "PowerShell multiline",
    executable: "powershell.exe",
    args: ["-NoLogo", "-NoProfile"],
    cwd: root,
  });
  const tabs = [codex, shell].map((s) => ({
    id: randomUUID(),
    kind: s.agentId ? "agent" : "terminal",
    title: s.title,
    subjectId: s.id,
  }));
  await rpc("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout: { ...project.layout, tabs, active: tabs[0].id },
  });
  await rpc("session.start", { id: shell.id });
  await rpc("session.launchAgent", { id: codex.id });
  await until(
    async () =>
      (await rpc("snapshot")).sessions.find((s) => s.id === codex.id)?.activity
        ?.state === "idle",
  );
  await page.reload();
  await page
    .locator('[data-testid="service-connection"][data-connected="true"]')
    .waitFor({ state: "attached" });
  const input = page.locator(".terminal-surface:visible textarea");
  await input.focus();
  await page.keyboard.type("TermSanity newline validation first");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("second line; do not run tools.");
  const expected =
    "TermSanity newline validation first\nsecond line; do not run tools.";
  await until(
    async () =>
      (await rpc("snapshot")).nativeDrafts.find((d) => d.id === codex.id)
        ?.text === expected,
  );
  assert.equal(requests.length, 0, "Shift+Enter must not send a model request");
  await page.reload();
  await page
    .locator('[data-testid="service-connection"][data-connected="true"]')
    .waitFor({ state: "attached" });
  assert.equal(
    (await rpc("snapshot")).nativeDrafts.find((d) => d.id === codex.id)?.text,
    expected,
  );
  await input.focus();
  await page.keyboard.press("Enter");
  const request = await until(() => requests[0]);
  assert.ok(
    strings(request.input).includes(expected),
    "Codex must receive one exact multiline user message",
  );
  await page.getByRole("tab", { name: /PowerShell multiline/ }).click();
  await input.focus();
  await page.keyboard.type("Write-Output 'NATIVE_FIRST'");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Write-Output 'NATIVE_SECOND'");
  const before = stripVTControlCharacters(
    (await rpc("session.output", { id: shell.id })).data,
  );
  assert.doesNotMatch(before, /(?:^|\r?\n)NATIVE_FIRST\r?\n/);
  await page.keyboard.press("Enter");
  await until(async () =>
    /NATIVE_FIRST\r?\nNATIVE_SECOND\r?\n/.test(
      stripVTControlCharacters(
        (await rpc("session.output", { id: shell.id })).data,
      ),
    ),
  );
  const report = {
    version: creds.version,
    sha256: createHash("sha256")
      .update(await readFile(binary))
      .digest("hex"),
    at: new Date().toISOString(),
    codexPrompt: expected,
    submittedBeforeEnter: false,
    modelEndpoint: "loopback only, HTTP 503",
    verified: [
      "real Codex multiline prompt",
      "draft across UI reload",
      "Enter submits the complete prompt",
      "native PowerShell AddLine",
    ],
  };
  await writeFile(
    join(dir, "verification.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(
    "PASS: native Shift+Enter with real Codex and PowerShell. Report: " +
      join(dir, "verification.json"),
  );
} finally {
  if (app?.exitCode === null) app.kill();
  await browser?.close().catch(() => {});
  try {
    const snapshot = await rpc("snapshot");
    for (const s of snapshot.sessions) await rpc("session.stop", { id: s.id });
    await rpc("service.shutdown");
  } catch {}
  await new Promise((r) => mock.close(r));
}
