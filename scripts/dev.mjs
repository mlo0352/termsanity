import { spawn } from "node:child_process";
import { readFile, open, mkdir, copyFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";
await mkdir("runtime", { recursive: true });
await copyFile("service/cli-hook.cjs", "runtime/cli-hook.cjs");
await build({
  entryPoints: ["service/index.ts"],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  outfile: "runtime/service.cjs",
  external: ["node-pty"],
});
const dir =
  process.env.TERMSANITY_DATA ||
  join(process.env.LOCALAPPDATA || ".", "TermSanity");
await mkdir(dir, { recursive: true });
let live = false;
try {
  const d = JSON.parse(await readFile(join(dir, "service.json"), "utf8"));
  const r = await fetch(`http://127.0.0.1:${d.port}/health`, {
    headers: { Authorization: `Bearer ${d.token}` },
    signal: AbortSignal.timeout(1000),
  });
  live = r.ok;
} catch {}
if (!live) {
  const log = await open(join(dir, "supervisor.log"), "a");
  const child = spawn(
    process.execPath,
    ["runtime/service.cjs", "--supervisor", "--data", dir],
    {
      env: { ...process.env, TERMSANITY_ROOT: process.cwd() },
      detached: true,
      windowsHide: true,
      stdio: ["ignore", log.fd, log.fd],
    },
  );
  child.unref();
  await log.close();
}
const vite = spawn(
  process.execPath,
  ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1"],
  { stdio: "inherit" },
);
process.on("SIGINT", () => {
  vite.kill();
  process.exit();
});
