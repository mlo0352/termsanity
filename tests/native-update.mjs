import { requireGuiIsolation } from "./gui-isolation.mjs";
requireGuiIsolation({ physicalInput: true });
// Native Windows update test with its own identifier, binary name and compiled data root.
import { readFile, writeFile, mkdir, copyFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { createHash } from "node:crypto";
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { until, delay } from "./tooling-helper.mjs";
const channel = JSON.parse(
  await readFile(".test-data/update-channel/channel.json", "utf8"),
);
const root = resolve(channel.root),
  installed = join(root, "installed"),
  data = resolve(channel.data),
  exe = join(installed, "termsanity-update-test.exe");
if (
  !root.startsWith(resolve(".test-data") + "\\") ||
  !data.startsWith(root + "\\")
)
  throw new Error("Update fixture paths escaped .test-data");
await mkdir(installed, { recursive: true });
await mkdir(join(root, "project"), { recursive: true });
await copyFile(join(root, "baseline.exe"), exe);
const expectedBytes = await readFile(join(root, "expected.exe"));
// Tauri restores the loose exe's bundle marker after packaging. NSIS carries
// the same program with its three-byte UNK -> NSS marker set by the bundler.
const bundleMarker = expectedBytes.indexOf("__TAURI_BUNDLE_TYPE_VAR_UNK");
assert.ok(bundleMarker >= 0);
expectedBytes.write("__TAURI_BUNDLE_TYPE_VAR_NSS", bundleMarker, "ascii");
const expectedHash = createHash("sha256").update(expectedBytes).digest("hex");
const port = await new Promise((r) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => r(p));
  });
});
let app, browser, credentials, call, page;
try {
  app = spawn(exe, [], {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      TERMSANITY_ROOT: join(root, "project"),
      WEBVIEW2_USER_DATA_FOLDER: join(root, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port,
    },
  });
  await until(async () => {
    const c = JSON.parse(await readFile(join(data, "service.json"), "utf8"));
    return c.version === "0.1.17" && (credentials = c);
  });
  call = async (method, params = {}) => {
    credentials = JSON.parse(
      await readFile(join(data, "service.json"), "utf8"),
    );
    const r = await fetch(`http://127.0.0.1:${credentials.port}/rpc`, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + credentials.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ method, params }),
    });
    const b = await r.json();
    if (!r.ok) throw new Error(b.error);
    return b.result;
  };
  await until(async () => {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`);
    return r.ok;
  });
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  page = await until(() =>
    browser
      .contexts()[0]
      ?.pages()
      .find((p) => p.url().includes("tauri.localhost")),
  );
  await page.waitForSelector(
    '[data-testid="service-connection"][data-connected="true"]',
    { state: "attached" },
  );
  const project = (await call("snapshot")).projects[0];
  const terminal = await call("session.create", {
    projectId: project.id,
    title: "Update survivor",
    executable: "powershell.exe",
    args: [],
    cwd: project.root,
    recovery: "prompt",
  });
  await call("session.start", { id: terminal.id });
  const original = await until(async () =>
    (await call("snapshot")).sessions.find(
      (s) => s.id === terminal.id && s.state === "running",
    ),
  );
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const updates = page.locator(".updates-section");
  await until(
    async () =>
      await updates
        .getByRole("button", { name: "Check for updates", exact: true })
        .isEnabled(),
  );
  for (const mode of ["tampered", "wrong-version"]) {
    await fetch(channel.base + "/mode/" + mode);
    await updates
      .getByRole("button", { name: "Check for updates", exact: true })
      .click();
    await updates
      .getByRole("button", { name: "Install update", exact: true })
      .waitFor();
    await updates
      .getByRole("button", { name: "Install update", exact: true })
      .click();
    await until(async () => await updates.getByRole("alert").isVisible());
    const error = await updates.getByRole("alert").innerText();
    assert.match(error, /signature|verify|version/i, error);
    await call("snapshot");
    assert.equal(credentials.version, "0.1.17");
    assert.equal(
      (await call("snapshot")).sessions.find((s) => s.id === original.id).pid,
      original.pid,
    );
  }
  await fetch(channel.base + "/mode/valid");
  await updates
    .getByRole("button", { name: "Check for updates", exact: true })
    .click();
  await updates
    .getByRole("button", { name: "Install update", exact: true })
    .waitFor();
  await page.screenshot({
    path: join(root, "signed-update.png"),
    scale: "css",
  });
  await updates
    .getByRole("button", { name: "Install update", exact: true })
    .click();
  const after = await until(async () => {
    const s = await call("snapshot");
    return credentials.version === "0.1.18" && s;
  }, 90000);
  assert.equal(
    after.sessions.find((s) => s.id === original.id).pid,
    original.pid,
  );
  assert.equal(
    after.sessions.find((s) => s.id === original.id).state,
    "running",
  );
  await copyFile(exe, join(root, "installed-result.exe"));
  assert.equal(
    createHash("sha256")
      .update(await readFile(exe))
      .digest("hex"),
    expectedHash,
  );
  const report = {
    from: "0.1.17",
    to: "0.1.18",
    tamperedRejected: true,
    signedVersionMismatchRejected: true,
    realNsisInstall: true,
    sameTerminalPid: original.pid,
    isolatedIdentifier: "local.termsanity.update-test",
    isolatedBinary: exe,
  };
  await writeFile(
    ".test-data/native-update-verification.json",
    JSON.stringify(report, null, 2),
  );
  console.log(
    "PASS: native updater rejects tampering and mismatched signed versions, installs 0.1.18 over 0.1.17, and retains the live ConPTY PID.",
  );
} catch (error) {
  if (page) {
    await page
      .screenshot({ path: join(root, "failed-update.png"), scale: "css" })
      .catch(() => {});
    console.error(
      (
        await page
          .locator("body")
          .innerText()
          .catch(() => "")
      ).slice(-6500),
    );
  }
  throw error;
} finally {
  if (call)
    try {
      for (const s of (await call("snapshot")).sessions)
        if (s.state === "running") await call("session.stop", { id: s.id });
      await call("service.shutdown");
    } catch {}
  app?.kill();
  await browser?.close().catch(() => {});
  // This executable name is used only by the fixture. Check the exact full path.
  try {
    const script =
      "$fixtureUi=Get-Process -Name termsanity-update-test -ErrorAction SilentlyContinue|Where-Object {$_.Path -eq $env:TERMSANITY_FIXTURE_EXE};foreach($p in $fixtureUi){$null=$p.CloseMainWindow();$null=$p.WaitForExit(10000)}";
    execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        windowsHide: true,
        env: { ...process.env, TERMSANITY_FIXTURE_EXE: exe },
        stdio: "ignore",
      },
    );
  } catch {}
  const uninstaller = join(installed, "uninstall.exe");
  try {
    await stat(uninstaller);
    if (!resolve(uninstaller).startsWith(root + "\\"))
      throw new Error("Unsafe uninstall path");
    await new Promise((r, j) => {
      const p = spawn(uninstaller, ["/S"], {
        windowsHide: true,
        stdio: "ignore",
      });
      p.once("error", j);
      p.once("exit", (code) =>
        code === 0 ? r() : j(new Error("Fixture uninstall failed")),
      );
    });
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
}
