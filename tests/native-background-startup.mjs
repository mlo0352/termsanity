import { requireGuiIsolation } from "./gui-isolation.mjs";
requireGuiIsolation();
// Exercise the exact login command with only the portable executable and OS PATH.
import { spawn } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { until, delay } from "./tooling-helper.mjs";
const root = resolve(".test-data", "native-background-" + randomUUID()),
  data = join(root, "Workspace Data");
await mkdir(data, { recursive: true });
const exe = join(root, "TermSanity copy.exe");
await copyFile(resolve(process.argv[2] || "TermSanity.exe"), exe);
const env = {
  ...process.env,
  TERMSANITY_ROOT: root,
  PATH: join(process.env.SystemRoot, "System32"),
  APPDATA: join(root, "profile"),
};
delete env.TERMSANITY_DATA;
delete env.NODE_OPTIONS;
const children = [];
async function discovery() {
  return JSON.parse(await readFile(join(data, "service.json"), "utf8"));
}
async function rpc(method) {
  const c = await discovery();
  const r = await fetch(`http://127.0.0.1:${c.port}/rpc`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + c.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ method }),
  });
  const b = await r.json();
  if (!r.ok) throw Error(b.error);
  return b.result;
}
function launch() {
  const child = spawn(exe, ["--background", "--data", data], {
    cwd: data,
    env,
    windowsHide: true,
    stdio: "ignore",
  });
  children.push(child);
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0 ? resolve() : reject(Error("Background startup exit " + code)),
    );
  });
}
try {
  // Concurrent login/manual starts must converge on a single service.
  await Promise.all([launch(), launch()]);
  const first = await discovery();
  assert.equal(
    first.version,
    JSON.parse(await readFile("package.json", "utf8")).version,
  );
  assert(first.runtimeRoot.startsWith(join(data, "runtime")));
  await rpc("snapshot");
  await launch();
  assert.equal((await discovery()).pid, first.pid);
  await rpc("service.shutdown");
  await until(async () => {
    try {
      process.kill(first.pid, 0);
      return false;
    } catch {
      return true;
    }
  });
  await launch();
  const recovered = await discovery();
  assert.notEqual(recovered.pid, first.pid);
  await rpc("snapshot");
  await writeFile(
    join(root, "verification.json"),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        version: recovered.version,
        executableOnly: true,
        systemNodeUnavailableOnPath: true,
        explicitDataArgument: true,
        noGuiNeeded: true,
        concurrentStartup: true,
        existingServiceReused: true,
        missingServiceRestarted: true,
        controllerBefore: first.pid,
        controllerAfter: recovered.pid,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS: standalone login command, concurrent launch, reuse and restart. " +
      root,
  );
} finally {
  for (const child of children) if (child.exitCode === null) child.kill();
  try {
    await rpc("service.shutdown");
  } catch {}
  await delay(400);
}
