import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await mkdir(".test-data", { recursive: true });
const lspFile = resolve(".test-data/lsp-test.mjs");
await build({
  entryPoints: ["service/lsp.ts"],
  platform: "node",
  format: "esm",
  bundle: true,
  outfile: lspFile,
});
const serversFile = resolve(".test-data/lsp-servers-test.mjs");
await build({
  entryPoints: ["service/lsp-servers.ts"],
  platform: "node",
  format: "esm",
  bundle: true,
  outfile: serversFile,
});
const { LspService } = await import(pathToFileURL(lspFile));
const { detectServers, typescriptCandidates, spawnParts } = await import(
  pathToFileURL(serversFile)
);

async function waitFor(label, check, predicate, timeout = 60000) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeout) {
    last = await check();
    if (predicate(last)) return last;
    await sleep(250);
  }
  throw new Error(
    `Timed out waiting for ${label}: ` + JSON.stringify(last).slice(0, 800),
  );
}

test("a language server is found where it is installed, and named when not", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "termsanity-lsp-detect-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const nothing = detectServers(dir, [], () => undefined);
  assert.deepEqual(nothing.servers, []);
  assert.deepEqual(
    nothing.missing.map((item) => item.language),
    ["typescript", "python", "rust"],
  );
  assert.match(nothing.missing[0].reason, /npm install -D typescript/);
  assert.match(nothing.missing[1].reason, /pyright/i);
  assert.match(nothing.missing[2].reason, /rust-analyzer/);

  // The project's own TypeScript wins, because that is the version its code
  // was written against.
  const project = join(dir, "project");
  await mkdir(join(project, "node_modules/typescript/lib"), { recursive: true });
  await writeFile(join(project, "node_modules/typescript/lib/tsserver.js"), "//");
  const own = detectServers(project, [], () => undefined);
  assert.equal(own.servers[0].language, "typescript");
  assert.equal(own.servers[0].protocol, "tsserver");
  assert.equal(own.servers[0].origin, "this project");
  assert.deepEqual(own.missing.map((item) => item.language), [
    "python",
    "rust",
  ]);

  // Without a project copy, the runtime's bundled TypeScript is the fallback.
  const appRoot = join(dir, "app");
  await mkdir(join(appRoot, "typescript/lib"), { recursive: true });
  await writeFile(join(appRoot, "typescript/lib/tsserver.js"), "//");
  const bare = join(dir, "bare");
  await mkdir(bare);
  const bundled = detectServers(bare, [appRoot], () => undefined);
  assert.equal(
    bundled.servers.find((s) => s.language === "typescript").origin,
    "bundled with TermSanity",
  );
  assert.ok(
    typescriptCandidates(bare, [appRoot]).some((c) => c.origin === "bundled with TermSanity"),
  );

  // PATH binaries keep their Windows shims out of the pane's way.
  const onPath = detectServers(bare, [], (name) =>
    name === "pyright-langserver" ? "C:/bin/pyright-langserver.cmd" : undefined,
  );
  const python = onPath.servers.find((s) => s.language === "python");
  assert.deepEqual(python.args, ["--stdio"]);
  assert.equal(python.protocol, "lsp");
  assert.deepEqual(spawnParts(python).args.slice(0, 2), ["/d", "/s"]);
});

test("a real type error is reported and then cleared when the file is fixed", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "termsanity-lsp-ts-"));
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name: "lsp-fixture", private: true }),
  );
  await writeFile(
    join(root, "a.ts"),
    'const n: number = "text";\nexport const ok = 1;\n',
  );
  const lsp = new LspService({
    appRoots: () => [process.cwd()],
    report: () => undefined,
  });
  t.after(async () => {
    lsp.dispose();
    await rm(root, { recursive: true, force: true }).catch(() => {});
  });

  const found = await waitFor(
    "the TypeScript error",
    () => lsp.diagnostics("project-a", root),
    (data) => data.totals.error > 0,
  );
  assert.equal(found.status.servers[0].label, "TypeScript");
  assert.equal(found.status.state, "ready");
  assert.equal(found.files.length, 1);
  assert.match(found.files[0].relative, /a\.ts$/);
  const row = found.files[0].diagnostics[0];
  assert.equal(row.line, 1);
  assert.equal(row.severity, "error");
  assert.match(row.message, /not assignable to type 'number'/);
  assert.equal(row.code, "ts(2322)");
  assert.equal(row.source, "TypeScript");

  // A save is what a person does next; the watcher must notice on its own.
  writeFileSync(join(root, "a.ts"), "const n: number = 1;\nexport const ok = n;\n");
  const cleared = await waitFor(
    "the fixed file",
    () => lsp.diagnostics("project-a", root),
    (data) => data.totals.error === 0,
  );
  assert.equal(cleared.totals.error, 0);
  assert.equal(cleared.files.length, 0);

  // One file's problems can be asked for directly.
  writeFileSync(join(root, "a.ts"), 'export const bad: string = 42;\n');
  const narrowed = await waitFor(
    "the second error",
    () => lsp.diagnostics("project-a", root, join(root, "a.ts")),
    (data) => data.totals.error > 0,
  );
  assert.match(narrowed.files[0].path, /a\.ts$/);
  // Restarting is a clean slate, not a second server beside the first.
  const restarted = lsp.restart("project-a", root);
  assert.ok(["starting", "scanning", "ready"].includes(restarted.state));
});

test("the TypeScript shipped in the runtime is complete", async (t) => {
  // The repository's copy works even when this one does not: the runtime copy
  // is what a project without node_modules actually runs.
  const bundled = resolve("runtime/typescript/lib/tsserver.js");
  assert.ok(
    existsSync(bundled),
    "runtime/typescript is missing; run node scripts/build-service.mjs first",
  );
  const root = await mkdtemp(join(tmpdir(), "termsanity-lsp-bundled-"));
  await writeFile(join(root, "a.ts"), 'const n: number = "text";\n');
  const lsp = new LspService({
    appRoots: () => [resolve("runtime")],
    report: () => undefined,
  });
  t.after(async () => {
    lsp.dispose();
    await rm(root, { recursive: true, force: true }).catch(() => {});
  });
  const found = await waitFor(
    "the bundled server's diagnostic",
    () => lsp.diagnostics("project-c", root),
    (data) => data.totals.error > 0,
  );
  assert.equal(found.status.servers[0].origin, "bundled with TermSanity");
  assert.equal(found.status.servers[0].state, "ready");
  assert.match(found.files[0].diagnostics[0].message, /not assignable/);
});

test("an LSP server's pushed diagnostics reach the same pane", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "termsanity-lsp-fixture-"));
  await writeFile(join(root, "script.py"), "x = 1\n");
  const fixture = resolve("tests/fixtures/lsp-server.mjs");
  const lsp = new LspService({
    detect: () => ({
      servers: [
        {
          language: "python",
          label: "Fixture",
          protocol: "lsp",
          file: process.execPath,
          args: [fixture],
          extensions: [".py"],
          origin: "fixture",
        },
      ],
      missing: [],
    }),
    report: () => undefined,
  });
  t.after(async () => {
    lsp.dispose();
    await rm(root, { recursive: true, force: true }).catch(() => {});
  });

  const found = await waitFor(
    "the pushed diagnostic",
    () => lsp.diagnostics("project-b", root),
    (data) => data.totals.error > 0,
  );
  const row = found.files[0].diagnostics[0];
  assert.equal(row.line, 1);
  assert.equal(row.column, 1);
  assert.equal(row.severity, "error");
  assert.equal(row.code, "FIXTURE1");
  assert.equal(row.source, "fixture");
  assert.match(found.files[0].relative, /script\.py$/);

  writeFileSync(join(root, "script.py"), "x = 2\n");
  const cleared = await waitFor(
    "the cleared diagnostic",
    () => lsp.diagnostics("project-b", root),
    (data) => data.totals.error === 0,
  );
  assert.equal(cleared.totals.error, 0);
});

async function service(dir) {
  const child = spawn(
    process.execPath,
    [resolve("runtime/service.cjs"), "--data", dir],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 120; i++) {
    await sleep(250);
    try {
      const credentials = JSON.parse(
        readFileSync(join(dir, "service.json"), "utf8"),
      );
      if (credentials.port) return { child, credentials, log: () => log };
    } catch {}
  }
  child.kill();
  throw new Error("The service did not start. " + log);
}

test("MCP reads the same problems the pane shows", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "termsanity-lsp-service-"));
  const root = join(dir, "project");
  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, "a.ts"),
    'export const wrong: number = "nope";\n',
  );
  const { child, credentials } = await service(dir);
  t.after(async () => {
    child.kill();
    await sleep(500);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  const rpc = async (method, params = {}) => {
    const response = await fetch(`http://127.0.0.1:${credentials.port}/rpc`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credentials.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ method, params }),
      signal: AbortSignal.timeout(60000),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "request failed");
    return body.result;
  };
  const project = await rpc("project.create", { name: "LSP", root });
  const status = await rpc("lsp.status", { projectId: project.id });
  assert.equal(status.state, "starting");
  assert.equal(status.servers[0].label, "TypeScript");

  const found = await waitFor(
    "diagnostics through RPC",
    () => rpc("lsp.diagnostics", { projectId: project.id }),
    (data) => data.totals.error > 0,
  );
  assert.match(found.files[0].diagnostics[0].message, /not assignable/);

  const session = await rpc("session.create", {
    projectId: project.id,
    title: "Reader",
    executable: "powershell.exe",
    args: [],
    cwd: root,
    provider: "codex",
    recovery: "prompt",
  });
  const credential = await rpc("agent.token", { id: session.agentId });
  const token = credential.token || credential;
  const tool = async (name, args) => {
    const response = await fetch(
      `http://127.0.0.1:${credentials.port}/mcp`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
        signal: AbortSignal.timeout(60000),
      },
    );
    return response.json();
  };
  const listed = await tool("diagnostics", { project_id: project.id });
  assert.equal(listed.error, undefined, JSON.stringify(listed.error));
  const answer = JSON.parse(listed.result.content[0].text);
  assert.match(answer.files[0].diagnostics[0].message, /not assignable/);
  assert.equal(answer.files[0].diagnostics[0].severity, "error");

  // The event log says which language server is running and what it found.
  const events = await rpc("events.search", {
    projectId: project.id,
    type: "lsp.ready",
  });
  assert.ok(events.some((e) => /TypeScript/.test(e.text)));
});
