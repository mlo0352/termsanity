import { build } from "esbuild";
import { mkdir, cp, copyFile } from "node:fs/promises";
await mkdir("runtime", { recursive: true });
await build({
  entryPoints: ["service/index.ts"],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  outfile: "runtime/service.cjs",
  external: ["node-pty"],
});
await copyFile(process.execPath, "runtime/node.exe");
await cp("node_modules/node-pty", "runtime/node_modules/node-pty", {
  recursive: true,
});
// The installed executable bundles Node and Microsoft's ConPTY bindings.
// Preserve the runtime's embedded third-party license text alongside the binary.
await copyFile("docs/NODE-LICENSE.txt", "runtime/NODE-LICENSE.txt");
await copyFile("service/cli-hook.cjs", "runtime/cli-hook.cjs");
