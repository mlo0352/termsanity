import { build } from "esbuild";
import { mkdir, cp, copyFile, readFile, writeFile } from "node:fs/promises";
import { readdirSync } from "node:fs";
import { hidePtyHelper } from "./hide-pty-helper.mjs";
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
// node-pty's process-list probe is an ordinary Node child, not the PTY itself.
// Prevent Windows Terminal delegation from creating an empty helper window.
const ptyAgent = "runtime/node_modules/node-pty/lib/windowsPtyAgent.js";
await writeFile(ptyAgent, hidePtyHelper(await readFile(ptyAgent, "utf8")));
// The installed executable bundles Node and Microsoft's ConPTY bindings.
// Preserve the runtime's embedded third-party license text alongside the binary.
await copyFile("docs/NODE-LICENSE.txt", "runtime/NODE-LICENSE.txt");
await copyFile("service/cli-hook.cjs", "runtime/cli-hook.cjs");
await copyFile("service/agent-bridge.cjs", "runtime/agent-bridge.cjs");
await copyFile("service/jsonl-agent.cjs", "runtime/jsonl-agent.cjs");
await copyFile(
  "service/pi-session-observer.cjs",
  "runtime/pi-session-observer.cjs",
);
await copyFile("service/identity-journal.cjs", "runtime/identity-journal.cjs");
await copyFile(
  "service/freebuff-launcher.cjs",
  "runtime/freebuff-launcher.cjs",
);
await copyFile("service/codex-hook-trust.cjs", "runtime/codex-hook-trust.cjs");
// TypeScript's language service ships with the runtime, so a project without
// node_modules still gets diagnostics. tsserver reads its lib.*.d.ts files from
// its own folder, so they travel with it rather than being bundled by esbuild.
await mkdir("runtime/typescript/lib", { recursive: true });
for (const name of readdirSync("node_modules/typescript/lib"))
  if (
    /^lib.*\.d\.ts$/.test(name) ||
    (name.endsWith(".js") &&
      !["_tsc.js", "tsc.js", "tsserverLibrary.js"].includes(name))
  )
    await copyFile(
      `node_modules/typescript/lib/${name}`,
      `runtime/typescript/lib/${name}`,
    );
await copyFile(
  "node_modules/typescript/LICENSE.txt",
  "runtime/typescript/LICENSE.txt",
);
// The nearest package.json decides whether a .js file is CommonJS. TypeScript's
// server is CommonJS, and a checkout's root package.json says "module".
await copyFile(
  "node_modules/typescript/package.json",
  "runtime/typescript/package.json",
);
await import("./third-party-notices.mjs");
