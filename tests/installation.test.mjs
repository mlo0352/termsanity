import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import {
  mkdir,
  writeFile,
  readFile,
  readdir,
  utimes,
  lstat,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import version from "../shared/version.cjs";
const area = resolve(".test-data", "installation-" + randomUUID());
await mkdir(area, { recursive: true });
await build({
  entryPoints: ["service/installation.ts"],
  outfile: join(area, "installation.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { installApplication, cleanupInstalled } = await import(
  pathToFileURL(join(area, "installation.mjs"))
);
const current = JSON.parse(await readFile("package.json", "utf8")).version;
async function fixture(installedVersion = "0.1.6") {
  const root = join(area, randomUUID()),
    data = join(root, "data"),
    source = join(root, "download.exe");
  await mkdir(data, { recursive: true });
  await writeFile(source, "incoming:" + current);
  const target = join(data, "termsanity.exe");
  if (installedVersion)
    await writeFile(target, "installed:" + installedVersion);
  const calls = [];
  const windows = (op, args) => {
    calls.push({ op, args });
    if (op === "inspect") {
      let info = null;
      if (existsSync(args.executable)) {
        info = {
          product: "TermSanity",
          version:
            args.executable === source ? current : installedVersion || current,
        };
        if (
          args.executable === target &&
          String(readFileSync(target)).startsWith("incoming:")
        )
          info.version = current;
      }
      return {
        info,
        uis: [{ pid: 123, created: "original identity" }],
        processes: [],
      };
    }
    if (op === "links") return { removed: ["old shortcut"], warnings: [] };
    return {};
  };
  return {
    root,
    data,
    source,
    target,
    calls,
    windows,
    request: { source, version: current, data },
  };
}
import { readFileSync } from "node:fs";
test("semantic versions order prereleases and numeric versions, without accepting malformed versions", () => {
  for (const [a, b] of [
    ["0.2.10", "0.2.9"],
    ["1.0.0", "1.0.0-rc.1"],
    ["1.0.0-beta.11", "1.0.0-beta.2"],
  ])
    assert(version.compareVersions(a, b) > 0);
  assert.equal(version.compareVersions("1.0.0+a", "1.0.0+b"), 0);
  assert.equal(version.validVersion("1.0"), false);
});
test("a download upgrades the managed copy, retains a rollback copy, and only closes the inspected app identities", async () => {
  const f = await fixture();
  const result = await installApplication(f.request, f.windows);
  assert.equal(result.handoff, true);
  assert.equal(await readFile(f.target, "utf8"), "incoming:" + current);
  const backups = await readdir(join(f.data, "updates", "installed"));
  assert.equal(backups.length, 1);
  assert.equal(
    await readFile(
      join(f.data, "updates", "installed", backups[0], "termsanity.exe"),
      "utf8",
    ),
    "installed:0.1.6",
  );
  assert.deepEqual(f.calls.find((c) => c.op === "close").args.uis, [
    { pid: 123, created: "original identity" },
  ]);
  assert.equal(existsSync(f.source), true);
  assert.equal(existsSync(join(f.data, "installation.lock")), false);
});
test("an older or same-version download redirects to the managed copy and cannot overwrite it", async () => {
  for (const installed of ["99.0.0", current]) {
    const f = await fixture(installed);
    const before = await readFile(f.target, "utf8");
    const result = await installApplication(f.request, f.windows);
    assert.equal(result.handoff, true);
    assert.equal(result.version, installed);
    assert.equal(await readFile(f.target, "utf8"), before);
    assert(!f.calls.some((c) => c.op === "close"));
  }
});
test("an unrecognized program cannot be replaced and leaves no partial installation lock", async () => {
  const f = await fixture();
  const windows = (op, args) => {
    const value = f.windows(op, args);
    if (op === "inspect" && args.executable === f.target)
      value.info.product = "Other program";
    return value;
  };
  await assert.rejects(installApplication(f.request, windows), /unrecognized/);
  assert.equal(await readFile(f.target, "utf8"), "installed:0.1.6");
  assert.equal(existsSync(join(f.data, "installation.lock")), false);
});
test("an interrupted install's dead lock is reclaimed and aged staging files are removed", async () => {
  const f = await fixture();
  await writeFile(
    join(f.data, "installation.lock"),
    JSON.stringify({ pid: 2147483647 }),
  );
  const partial = join(f.data, ".install-" + randomUUID() + ".exe");
  await writeFile(partial, "partial");
  await utimes(
    partial,
    new Date(Date.now() - 2 * 86400000),
    new Date(Date.now() - 2 * 86400000),
  );
  await installApplication(f.request, f.windows);
  assert.equal(existsSync(partial), false);
  assert.equal(existsSync(join(f.data, "installation.lock")), false);
});
test("active-work denials and invalid backup acknowledgments leave the installed app and windows intact", async () => {
  for (const active of [true, false]) {
    const f = await fixture();
    const server = createServer((req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/health") return res.end(JSON.stringify({ ok: true }));
      res.statusCode = active ? 400 : 200;
      res.end(
        JSON.stringify(
          active
            ? { error: "Stop project tests before installing the update." }
            : { result: null },
        ),
      );
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    await writeFile(
      join(f.data, "service.json"),
      JSON.stringify({
        port: server.address().port,
        token: "a".repeat(64),
        pid: process.pid,
        version: "0.2.13",
      }),
    );
    try {
      await assert.rejects(
        installApplication(f.request, f.windows),
        active ? /Stop project tests/ : /backup was not confirmed/,
      );
      assert.equal(await readFile(f.target, "utf8"), "installed:0.1.6");
      assert(!f.calls.some((c) => c.op === "close"));
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  }
});
test("cleanup retains recent caches, active runtimes, unmarked folders and workspace data", async () => {
  const root = join(area, randomUUID()),
    runtimes = join(root, "runtime");
  await mkdir(runtimes, { recursive: true });
  const now = Date.now(),
    names = [
      "0.1.1-1111111111111111",
      "0.1.2-2222222222222222",
      "0.1.3-3333333333333333",
      "0.1.4-4444444444444444",
      "0.1.5-5555555555555555",
    ];
  for (let i = 0; i < names.length; i++) {
    const dir = join(runtimes, names[i]);
    await mkdir(dir);
    await writeFile(join(dir, ".ready"), "ok");
    await utimes(
      dir,
      new Date(now - (30 - i) * 86400000),
      new Date(now - (30 - i) * 86400000),
    );
  }
  await mkdir(join(runtimes, "user-files"));
  await writeFile(join(root, "workspace.sqlite"), "never delete this");
  const removed = await cleanupInstalled(
    root,
    [join(runtimes, names[0], "node.exe")],
    now,
  );
  assert.equal(removed.length, 2);
  assert(existsSync(join(runtimes, names[0])));
  assert(existsSync(join(runtimes, names[3])));
  assert(existsSync(join(runtimes, names[4])));
  assert(existsSync(join(runtimes, "user-files")));
  assert.equal(
    await readFile(join(root, "workspace.sqlite"), "utf8"),
    "never delete this",
  );
});
