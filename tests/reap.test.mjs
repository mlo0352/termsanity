import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

await mkdir(".test-data", { recursive: true });
const file = resolve(".test-data/reap-test.mjs");
await build({
  entryPoints: ["service/browser.ts"],
  platform: "node",
  format: "esm",
  bundle: true,
  external: ["ws"],
  outfile: file,
});
const { browserExecutable, browserProcessAlive, reapBrowserProcess } =
  await import(pathToFileURL(file));

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

test("a browser left behind by a killed service is reaped on the next start", async (t) => {
  const kind = browserExecutable("chrome")
    ? "chrome"
    : browserExecutable("edge")
      ? "edge"
      : "";
  assert.ok(kind, "No Chrome or Edge installation was found, so there is nothing to reap.");
  const executable = browserExecutable(kind);
  const profileDir = await mkdtemp(join(tmpdir(), "termsanity-reap-"));
  const orphan = spawn(
    executable,
    [
      "--headless=new",
      "--user-data-dir=" + profileDir,
      "--no-first-run",
      "about:blank",
    ],
    { windowsHide: true, stdio: "ignore" },
  );
  t.after(() => {
    try {
      execFileSync("taskkill", ["/PID", String(orphan.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } catch {}
  });
  // The host writes this at launch; a service killed with /F leaves it behind.
  await writeFile(
    join(profileDir, "proc.json"),
    JSON.stringify({
      pid: orphan.pid,
      executable,
      profileDir,
      startedAt: new Date().toISOString(),
    }),
  );
  for (let i = 0; i < 60 && !browserProcessAlive(orphan.pid); i++) await delay(100);
  assert.ok(browserProcessAlive(orphan.pid), "the orphan is running before the reap");
  const saved={pid:orphan.pid,executable,profileDir,startedAt:new Date().toISOString()};
  await writeFile(join(profileDir,'proc.json'),JSON.stringify({...saved,profileDir:join(profileDir,'different-profile')}));assert.equal(reapBrowserProcess(profileDir),false,'a PID and matching browser image without the recorded profile are insufficient');assert.ok(browserProcessAlive(orphan.pid));
  await writeFile(join(profileDir,'proc.json'),JSON.stringify({...saved,startedAt:'2000-01-01T00:00:00Z'}));assert.equal(reapBrowserProcess(profileDir),false,'a recycled PID must not authorize reaping another launch');assert.ok(browserProcessAlive(orphan.pid));
  await writeFile(join(profileDir,'proc.json'),JSON.stringify(saved));

  assert.equal(reapBrowserProcess(profileDir), true, "the orphan was found and stopped");
  for (let i = 0; i < 60 && browserProcessAlive(orphan.pid); i++) await delay(100);
  assert.equal(browserProcessAlive(orphan.pid), false, "no browser is left holding the profile");

  // A second start must not kill an unrelated process that reused the PID.
  assert.equal(reapBrowserProcess(profileDir), false, "reaping is idempotent");
  await rm(profileDir, { recursive: true, force: true }).catch(() => {});
});
