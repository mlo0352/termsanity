import { requireGuiIsolation } from "./gui-isolation.mjs";
requireGuiIsolation();
// Native downloaded-build handoff. All app data/shortcuts are isolated; no VM.
// The baseline is a real older executable, not an edited discovery version.
import { spawn, execFileSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  readFile,
  writeFile,
  readdir,
} from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { createServer } from "node:net";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { until, delay } from "./tooling-helper.mjs";
import { nativeCdp, nativeCdpEnvironment } from "./native-cdp.mjs";
if (!process.argv[3])
  throw Error("Pass an older TermSanity.exe as the second argument.");
const root = resolve(".test-data", "native-managed-" + randomUUID()),
  data = join(root, "App Data"),
  menu = join(data, "installation-test", "Start Menu");
await mkdir(menu, { recursive: true });
const installed = join(data, "termsanity.exe"),
  downloads = join(root, "Downloads"),
  oldLocation = join(root, "Old location");
await mkdir(downloads);
await mkdir(oldLocation);
const incoming = join(downloads, "TermSanity.exe"),
  oldCopy = join(oldLocation, "termsanity.exe");
await copyFile(resolve(process.argv[2] || "TermSanity.exe"), incoming);
await copyFile(resolve(process.argv[3]), installed);
await copyFile(installed, oldCopy);
const hash = async (p) =>
  createHash("sha256")
    .update(await readFile(p))
    .digest("hex");
const expectedHash = await hash(incoming),
  version = JSON.parse(await readFile("package.json", "utf8")).version;
const profile = join(root, "profile");
await mkdir(profile);
const env = {
  ...process.env,
  TERMSANITY_DATA: data,
  TERMSANITY_ROOT: root,
  APPDATA: profile,
  ...nativeCdpEnvironment(join(root, "webview"), null),
};
delete env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS;
const shell = join(
  process.env.SystemRoot,
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);
function ps(script, request) {
  return execFileSync(
    shell,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "[Console]::InputEncoding=[Text.Encoding]::UTF8;[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;" +
        script,
    ],
    {
      input: JSON.stringify(request),
      encoding: "utf8",
      windowsHide: true,
      timeout: 15000,
    },
  ).trim();
}
ps(
  `$s=New-Object -ComObject WScript.Shell;foreach($n in @('TermSanity.lnk','TermSanity old.lnk')){$l=$s.CreateShortcut((Join-Path $r.menu $n));$l.TargetPath=$r.old;$l.Save()};$l=$s.CreateShortcut((Join-Path $r.menu 'TermSanity unrelated.lnk'));$l.TargetPath=(Join-Path $env:SystemRoot 'System32/cmd.exe');$l.Save()`,
  { menu, old: oldCopy },
);
let old, downloaded, app, browser, page;
let restoreCdp = () => {};
const restoreProfile = nativeCdp(installed, null, join(root, "webview"));
async function creds() {
  return JSON.parse(await readFile(join(data, "service.json"), "utf8"));
}
async function rpc(method, params = {}) {
  const c = await creds(),
    r = await fetch(`http://127.0.0.1:${c.port}/rpc`, {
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
async function closeManaged() {
  ps(
    `Get-Process -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $r.executable} | ForEach-Object {Stop-Process -Id $_.Id -Force}`,
    { executable: installed },
  );
}
try {
  old = spawn(installed, [], {
    cwd: data,
    env,
    windowsHide: true,
    stdio: "ignore",
  });
  const before = await until(async () => {
    const c = await creds();
    return c.version !== version && (await rpc("snapshot")) && c;
  }, 45000);
  const project = await rpc("project.create", {
    name: "Managed upgrade work",
    root,
  });
  const terminal = await rpc("session.create", {
    projectId: project.id,
    title: "Keep this terminal",
    executable: process.execPath,
    args: [
      "-e",
      "console.log('retained during downloaded update');setInterval(()=>{},1000)",
    ],
    cwd: root,
    recovery: "never",
  });
  await rpc("session.start", { id: terminal.id });
  const original = await until(async () => {
    const s = (await rpc("snapshot")).sessions.find(
      (s) => s.id === terminal.id,
    );
    return s.state === "running" && s.pid && s;
  });
  const tab = {
    id: randomUUID(),
    kind: "terminal",
    title: terminal.title,
    subjectId: terminal.id,
  };
  await rpc("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout: { ...project.layout, tabs: [tab], active: tab.id },
  });
  await writeFile(
    join(root, "work.txt"),
    "Keep project files and terminal identity.",
  );
  downloaded = spawn(incoming, ["--managed", "--data", data], {
    cwd: downloads,
    env,
    windowsHide: true,
    stdio: "ignore",
  });
  const after = await until(async () => {
    const c = await creds();
    return c.version === version && (await rpc("snapshot")) && c;
  }, 90000);
  await until(() => downloaded.exitCode === 0, 30000);
  assert.equal(await hash(installed), expectedHash);
  assert.equal(await hash(incoming), expectedHash);
  const retained = await until(async () => {
    const s = (await rpc("snapshot")).sessions.find(
      (s) => s.id === terminal.id,
    );
    return s.pid === original.pid && s.state === "running" && s;
  });
  const receipt = JSON.parse(
    await readFile(join(data, "installation.json"), "utf8"),
  );
  assert.equal(receipt.version, version);
  assert.equal(receipt.executable.toLowerCase(), installed.toLowerCase());
  const names = await readdir(menu);
  assert(!names.includes("TermSanity old.lnk"));
  assert(names.includes("TermSanity unrelated.lnk"));
  assert(names.includes("TermSanity.lnk"));
  const target = ps(
    `$s=New-Object -ComObject WScript.Shell;$s.CreateShortcut((Join-Path $r.menu 'TermSanity.lnk')).TargetPath`,
    { menu },
  );
  assert.equal(target.toLowerCase(), installed.toLowerCase());
  assert.equal(
    await readFile(join(root, "work.txt"), "utf8"),
    "Keep project files and terminal identity.",
  );
  assert((await readdir(join(data, "updates", "installed"))).length > 0);
  assert((await readdir(data)).some((n) => /^backup-.*\.sqlite$/.test(n)));
  // Reopen the installed copy with isolated CDP for actual WebView validation.
  await closeManaged();
  const port = await new Promise((r) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => r(p));
    });
  });
  restoreCdp = nativeCdp(installed, port, join(root, "webview"));
  app = spawn(installed, ["--managed", "--data", data], {
    cwd: data,
    env: {
      ...env,
      ...nativeCdpEnvironment(join(root, "webview"), port),
    },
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
    .waitFor({ state: "attached", timeout: 30000 });
  await page
    .locator(`[data-project-id="${project.id}"] .project-select`)
    .click();
  await page.getByRole("tab", { name: /^Keep this terminal/ }).waitFor();
  await page.screenshot({ path: join(root, "managed-updated.png") });
  await writeFile(
    join(root, "verification.json"),
    JSON.stringify(
      {
        version,
        at: new Date().toISOString(),
        baselineVersion: before.version,
        downloadedAppHandedOff: true,
        managedHashMatchesDownload: true,
        sourceDownloadRetained: true,
        previousAppBackedUp: true,
        duplicateShortcutRemoved: true,
        unrelatedShortcutRetained: true,
        canonicalShortcutRepaired: true,
        workspaceBackedUp: true,
        terminalPidRetained: retained.pid,
        projectFileRetained: true,
        realInstalledWebViewConnected: true,
        controllerBefore: before.pid,
        controllerAfter: after.pid,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS: downloaded app updates managed install/shortcuts and retains live work. " +
      root,
  );
} catch (error) {
  await page?.screenshot({ path: join(root, "failure.png") }).catch(() => {});
  console.log("Managed installation evidence: " + root);
  throw error;
} finally {
  if (downloaded?.exitCode === null) downloaded.kill();
  if (app?.exitCode === null) app.kill();
  await browser?.close().catch(() => {});
  restoreCdp();
  restoreProfile();
  await closeManaged().catch(() => {});
  try {
    for (const s of (await rpc("snapshot")).sessions)
      await rpc("session.stop", { id: s.id });
    await rpc("service.shutdown");
  } catch {}
  await delay(400);
  if (old?.exitCode === null) old.kill();
}
