import { requireGuiIsolation } from "./gui-isolation.mjs";
requireGuiIsolation();
import { spawn } from "node:child_process";
import { mkdir, writeFile, readFile, copyFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer as netServer } from "node:net";
import { createServer } from "node:http";
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { until } from "./tooling-helper.mjs";
const root = resolve(".test-data", "native-tooling-" + randomUUID()),
  data = join(root, "data"),
  projectRoot = join(root, "project");
await mkdir(projectRoot, { recursive: true });
await mkdir(data);
await copyFile(
  resolve(process.argv[2] || "TermSanity.exe"),
  join(root, "TermSanity.exe"),
);
await writeFile(
  join(projectRoot, "package.json"),
  JSON.stringify({
    private: true,
    scripts: { test: 'node -e "console.log(123456)"' },
  }),
);
await writeFile(
  join(projectRoot, "a.ts"),
  'export const n: number = "native problem";\n',
);
await writeFile(
  join(projectRoot, "tsconfig.json"),
  JSON.stringify({ compilerOptions: { strict: true }, include: ["*.ts"] }),
);
const port = await new Promise((r) => {
  const s = netServer();
  s.listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => r(p));
  });
});
const fixture = createServer((req, res) =>
  res.end("<title>Native browser</title><h1>Native browser fixture</h1>"),
);
await new Promise((r) => fixture.listen(0, "127.0.0.1", r));
let app, browser, creds, call;
try {
  app = spawn(join(root, "TermSanity.exe"), [], {
    windowsHide: true,
    stdio: "ignore",
    cwd: root,
    env: {
      ...process.env,
      TERMSANITY_DATA: data,
      TERMSANITY_ROOT: projectRoot,
      WEBVIEW2_USER_DATA_FOLDER: join(data, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port,
    },
  });
  creds = await until(async () =>
    JSON.parse(await readFile(join(data, "service.json"), "utf8")),
  );
  call = async (method, params = {}) => {
    const r = await fetch(`http://127.0.0.1:${creds.port}/rpc`, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + creds.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ method, params }),
    });
    const b = await r.json();
    if (!r.ok) throw new Error(b.error);
    return b.result;
  };
  await until(async () => {
    const r = await fetch("http://127.0.0.1:" + port + "/json/version");
    return r.ok;
  });
  browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
  const page = await until(() =>
    browser
      .contexts()[0]
      ?.pages()
      .find((p) => p.url().includes("tauri.localhost")),
  );
  await page.waitForSelector(
    '[data-testid="service-connection"][data-connected="true"]',
    { state: "attached" },
  );
  const p = (await call("snapshot")).projects[0];
  const testId = randomUUID(),
    problemId = randomUUID(),
    browserId = randomUUID(),
    web = await call("browser.create", {
      projectId: p.id,
      url: `http://127.0.0.1:${fixture.address().port}`,
    });
  await until(async () => {
    const b = (await call("snapshot")).browsers.find((b) => b.id === web.id);
    if (b?.state === "error") throw new Error(b.error);
    return b.state === "running";
  });
  await call("layout.save", {
    projectId: p.id,
    revision: p.revision,
    layout: {
      ...p.layout,
      tabs: [
        { id: testId, kind: "test", title: "Bundled tests" },
        { id: problemId, kind: "diagnostics", title: "Bundled problems" },
        {
          id: browserId,
          kind: "browser",
          title: "Bundled browser",
          subjectId: web.id,
        },
      ],
      active: testId,
    },
  });
  await page.getByLabel("Test script", { exact: true }).waitFor();
  await page
    .getByRole("button", { name: "Run test script", exact: true })
    .click();
  await until(
    async () =>
      (await call("test.list", { projectId: p.id })).runs[0]?.state ===
      "passed",
  );
  await until(async () =>
    /123456/.test(
      await page.getByLabel("Test output", { exact: true }).innerText(),
    ),
  );
  await page.getByRole("tab", { name: /Bundled problems/ }).click();
  const diagnostics = await until(async () => {
    const d = await call("lsp.diagnostics", { projectId: p.id });
    return d.totals.error > 0 && d;
  });
  assert.equal(
    diagnostics.status.servers.find((s) => s.language === "typescript").origin,
    "bundled with TermSanity",
  );
  await page.locator(".diag-file").filter({ hasText: "a.ts" }).waitFor();
  const defs = await call("lsp.navigation", {
    projectId: p.id,
    action: "definition",
    path: "a.ts",
    line: 1,
    column: 14,
  });
  assert.ok(defs.locations.length);
  const symbols = await call("lsp.navigation", {
    projectId: p.id,
    action: "symbols",
    path: "a.ts",
  });
  assert.ok(symbols.symbols.some((symbol) => symbol.name === "n"));
  const hover = await call("lsp.navigation", {
    projectId: p.id,
    action: "hover",
    path: "a.ts",
    line: 1,
    column: 14,
  });
  assert.match(hover.hover.text, /number/);
  await writeFile(join(projectRoot, "a.ts"), "export const n: number = 42;\n");
  await until(
    async () =>
      (await call("lsp.diagnostics", { projectId: p.id })).totals.error === 0,
  );
  await writeFile(
    join(projectRoot, "checked.js"),
    '// @ts-check\n/** @type {number} */\nexport const count = "wrong";\n',
  );
  await until(async () => {
    const d = await call("lsp.diagnostics", { projectId: p.id });
    return d.files.some(
      (file) =>
        file.relative === "checked.js" &&
        file.diagnostics.some((row) => /not assignable/.test(row.message)),
    );
  });
  await writeFile(
    join(projectRoot, "checked.js"),
    "// @ts-check\n/** @type {number} */\nexport const count = 42;\n",
  );
  await until(
    async () =>
      (await call("lsp.diagnostics", { projectId: p.id })).totals.error === 0,
  );
  await page.getByRole("tab", { name: /Bundled browser/ }).click();
  const canvas = page.locator(".browser-pane canvas");
  const hasFrame = () =>
    canvas.evaluate(
      (c) => c.getContext("2d").getImageData(0, 0, 1, 1).data[3] === 255,
    );
  await until(hasFrame);
  await page
    .getByRole("button", { name: "Capture browser screenshot", exact: true })
    .click();
  await page.locator(".browser-shots img").waitFor();
  await until(hasFrame);
  const shots = (await call("browser.assets", { id: web.id })).shots;
  assert.equal(shots.length, 1);
  assert.equal(
    (await readFile(shots[0].path)).subarray(0, 2).toString("hex"),
    "ffd8",
  );
  const report = {
    version: creds.version,
    standaloneExe: true,
    bundledTypeScript: true,
    runner: true,
    diagnostics: true,
    navigation: true,
    typeScriptErrorClearsOnSave: true,
    javaScriptCheckJsErrorClearsOnSave: true,
    symbolsAndHover: true,
    languageServers: diagnostics.status.servers.map(
      ({ language, state, detail }) => ({ language, state, detail }),
    ),
    missingLanguages: diagnostics.status.missing.map(
      ({ language, reason }) => ({ language, reason }),
    ),
    browserScreenshot: true,
    browserFrameRetained: true,
  };
  await writeFile(
    ".test-data/native-tooling-verification.json",
    JSON.stringify(report, null, 2),
  );
  await page.screenshot({
    path: ".test-data/native-tooling.png",
    scale: "css",
  });
  console.log(
    "PASS: standalone portable exe, bundled TypeScript diagnostics/navigation, real test script output, contained browser and screenshot pane.",
  );
} finally {
  if (call) {
    try {
      for (const b of (await call("snapshot")).browsers || [])
        await call("browser.stop", { id: b.id });
      await call("service.shutdown");
    } catch {}
  }
  app?.kill();
  await browser?.close().catch(() => {});
  await new Promise((r) => fixture.close(r));
}
