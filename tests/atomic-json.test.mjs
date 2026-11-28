import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { mkdir, writeFile, readFile, readdir, open } from "node:fs/promises";
import { spawn } from "node:child_process";
import { until } from "./tooling-helper.mjs";
const root = resolve(".test-data", "atomic-json-" + randomUUID());
await mkdir(root, { recursive: true });
const module = join(root, "common.mjs");
await build({
  entryPoints: ["service/common.ts"],
  outfile: module,
  bundle: true,
  platform: "node",
  format: "esm",
});
const { atomicJSON } = await import(pathToFileURL(module));
test("a transient Windows sharing lock does not crash an atomic checkpoint or remove the prior record", async (t) => {
  const file = join(root, "checkpoint.json"),
    ready = join(root, "locked"),
    script = join(root, "lock.ps1");
  atomicJSON(file, { old: true });
  await writeFile(
    script,
    "$ErrorActionPreference='Stop'\n$taskFile=[IO.File]::Open($env:TERMSANITY_LOCK_FILE,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None)\ntry{[Console]::WriteLine('locked '+[DateTime]::UtcNow.ToString('O'));[IO.File]::WriteAllText($env:TERMSANITY_LOCK_READY,'ready');[Threading.Thread]::Sleep(200)}finally{$taskFile.Dispose();[Console]::WriteLine('released '+[DateTime]::UtcNow.ToString('O'))}\n",
  );
  const log = await open(join(root, "lock.log"), "a");
  const child = spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-File", script],
    {
      windowsHide: true,
      stdio: ["ignore", log.fd, log.fd],
      env: {
        ...process.env,
        TERMSANITY_LOCK_FILE: file,
        TERMSANITY_LOCK_READY: ready,
      },
    },
  );
  await log.close();
  t.after(() => child.kill());
  await until(async () => (await readFile(ready, "utf8")) === "ready");
  atomicJSON(file, { new: true });
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { new: true });
  assert.equal(
    (await readdir(root)).some((n) => n.endsWith(".tmp")),
    false,
  );
});
