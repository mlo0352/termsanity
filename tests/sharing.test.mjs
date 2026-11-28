import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, readFile, stat, symlink } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { pathToFileURL } from "node:url";
import { toolingService } from "./tooling-helper.mjs";
const area = resolve(".test-data", "sharing-" + randomUUID());
await mkdir(area, { recursive: true });
await build({
  entryPoints: [
    "service/settings.ts",
    "service/storage.ts",
    "service/registry-install.ts",
    "service/tool-installer.ts",
    "service/environment.ts",
  ],
  outdir: area,
  bundle: true,
  platform: "node",
  format: "esm",
  outExtension: { ".js": ".mjs" },
});
const load = (name) => import(pathToFileURL(join(area, name + ".mjs")));
const { Store, redact } = await load("storage"),
  { loadSettings, saveSettings } = await load("settings");
const { archiveEntries, verifyArchive, extractPackageArchive } =
  await load("registry-install");
const { ToolInstaller } = await load("tool-installer"),
  { managedCodex, shellProfiles } = await load("environment");
test("persisted settings recover valid fields; nested preferences survive partial updates; invalid patches never persist", async () => {
  const dir = join(area, "settings");
  await mkdir(dir);
  const store = new Store(dir);
  try {
    store.put("settings", {
      id: "settings",
      projectId: "",
      theme: "light",
      terminal: { fontSize: 999 },
      notifications: {
        enabled: false,
        sound: "broken",
        channels: { push: true },
      },
      mcp: { burst: 50, perMinute: 0 },
      chatIndex: { enabled: true, sources: { codex: false } },
    });
    const value = loadSettings(store);
    assert.equal(value.theme, "light");
    assert.equal(value.terminal.fontSize, 12.5);
    assert.equal(value.notifications.enabled, false);
    assert.equal(value.notifications.sound, false);
    assert.equal(value.notifications.channels.email, false);
    assert.equal(value.mcp.burst, 50);
    assert.equal(value.mcp.perMinute, 120);
    assert.equal(value.chatIndex.sources.codex, false);
    saveSettings(store, { notifications: { channels: { email: true } } });
    const next = loadSettings(store);
    assert.equal(next.notifications.channels.push, true);
    assert.equal(next.notifications.channels.email, true);
    assert.equal(next.notifications.channels.sms, false);
    assert.throws(() => saveSettings(store, { terminal: { fontSize: 200 } }));
    assert.throws(() =>
      saveSettings(store, JSON.parse('{"__proto__":{"polluted":true}}')),
    );
    assert.deepEqual(loadSettings(store), next);
    assert.equal({}.polluted, undefined);
  } finally {
    store.db.close();
  }
});
test("redaction removes bearer/basic values, quoted secrets with spaces, JSON keys and URL credentials", () => {
  for (const input of [
    "Authorization: Bearer private_token_123456",
    "authorization=Basic aGVsbG86c2VjcmV0",
    '{"api_key":"PRIVATE TOKEN WITH SPACES"}',
    "password='PRIVATE TOKEN WITH SPACES'",
    "https://person:private_password@example.com?access_token=private_query",
  ]) {
    const text = redact(input);
    assert.doesNotMatch(
      text,
      /private_token|aGVsbG86c2VjcmV0|PRIVATE TOKEN|private_password|private_query/,
    );
    assert.match(text, /REDACTED/);
  }
});
test("the default shell falls back to built-in Windows PowerShell without PowerShell 7", async () => {
  const dir = join(area, "windows");
  await mkdir(join(dir, "System32", "WindowsPowerShell", "v1.0"), {
    recursive: true,
  });
  const exe = join(
    dir,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  await writeFile(exe, "fixture");
  const profiles = shellProfiles({
    PATH: "",
    SystemRoot: dir,
    ProgramFiles: join(area, "no-programs"),
    ProgramW6432: join(area, "no-programs"),
  });
  assert.equal(profiles[0].executable, exe);
  assert.equal(profiles[0].available, true);
});
function tar(entries) {
  const blocks = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.text || ""),
      h = Buffer.alloc(512);
    h.write(entry.path);
    h.write(
      (entry.size ?? data.length).toString(8).padStart(11, "0") + "\0",
      124,
    );
    h.fill(32, 148, 156);
    h[156] = (entry.type || "0").charCodeAt(0);
    h.write("ustar", 257);
    const sum = [...h].reduce((a, b) => a + b, 0);
    h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}
test("tool package integrity and extraction reject tampering, traversal, aliases, links, duplicates and truncated payloads", async () => {
  const valid = tar([{ path: "package/bin/tool.js", text: "valid" }]);
  const digest =
    "sha512-" + createHash("sha512").update(valid).digest("base64");
  verifyArchive(valid, digest);
  assert.throws(() => verifyArchive(Buffer.from("altered"), digest));
  assert.equal(archiveEntries(valid)[0].path, "bin/tool.js");
  for (const entries of [
    [{ path: "package/../../escape", text: "bad" }],
    [{ path: "package/C:/escape", text: "bad" }],
    [{ path: "package/NUL", text: "bad" }],
    [{ path: "package/link", type: "2" }],
    [
      { path: "package/A", text: "one" },
      { path: "package/a", text: "two" },
    ],
    [{ path: "package/PaxHeader", type: "x", text: "28 path=../../escape\n" }],
  ])
    assert.throws(() => archiveEntries(tar(entries)));
  assert.throws(() =>
    archiveEntries(tar([{ path: "package/file", text: "x", size: 99999 }])),
  );
  const file = join(area, "valid.tgz"),
    target = join(area, "unpacked");
  await writeFile(file, gzipSync(valid));
  await extractPackageArchive(file, target, new AbortController().signal);
  assert.equal(await readFile(join(target, "bin", "tool.js"), "utf8"), "valid");
  const outside = join(area, "outside");
  await mkdir(outside);
  const linked = join(area, "linked");
  await mkdir(linked);
  await symlink(outside, join(linked, "bin"), "junction");
  await assert.rejects(
    extractPackageArchive(file, linked, new AbortController().signal),
    /escaped/,
  );
  await assert.rejects(stat(join(outside, "tool.js")));
});
async function fakePackage(root) {
  const files = [
    "node_modules/@openai/codex/bin/codex.js",
    `node_modules/@openai/codex-win32-${process.arch}/vendor/${process.arch === "arm64" ? "aarch64" : "x86_64"}-pc-windows-msvc/codex/codex.exe`,
  ];
  for (const file of files) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), "fixture");
  }
}
test("private tool installation is serialized and atomic; errors, mismatches, cancellation and interrupted jobs retain the working version", async () => {
  const dir = join(area, "installer");
  await mkdir(dir);
  let installs = 0;
  const first = new ToolInstaller(dir, () => {}, {
    metadata: async () => ({ version: "1.2.3" }),
    install: async (root) => {
      installs++;
      await fakePackage(root);
    },
    verify: async () => "codex-cli 1.2.3",
  });
  const job = first.start();
  assert.equal(first.start().id, job.id);
  await first.settled();
  assert.equal(first.status().state, "ready");
  assert.equal(managedCodex(join(dir, "tools")).version, "1.2.3");
  first.start();
  await first.settled();
  assert.equal(installs, 1);
  for (const verify of [
    async () => "codex-cli 0.0.1",
    async () => {
      throw new Error("verification failed");
    },
  ]) {
    const next = new ToolInstaller(dir, () => {}, {
      metadata: async () => ({ version: "1.2.4" }),
      install: fakePackage,
      verify,
    });
    next.start();
    await next.settled();
    assert.equal(next.status().state, "failed");
    assert.equal(managedCodex(join(dir, "tools")).version, "1.2.3");
  }
  const cancelled = new ToolInstaller(dir, () => {}, {
    metadata: async () => ({ version: "1.2.4" }),
    install: async (_root, _version, signal) =>
      new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("cancel")), {
          once: true,
        }),
      ),
  });
  cancelled.start();
  await new Promise((r) => setTimeout(r, 20));
  cancelled.cancel();
  await cancelled.settled();
  assert.equal(cancelled.status().state, "cancelled");
  assert.equal(managedCodex(join(dir, "tools")).version, "1.2.3");
  await writeFile(
    join(dir, "tools", "install.json"),
    JSON.stringify({ ...job, state: "installing" }),
  );
  assert.equal(new ToolInstaller(dir).status().state, "interrupted");
});
test("support summaries contain allowlisted metadata and no workspace names, paths, tokens, prompts or logs", async (t) => {
  const s = await toolingService(t, "support-safe");
  const p = (await s.rpc("snapshot")).projects[0];
  await s.rpc("project.update", { id: p.id, name: "PRIVATE_PROJECT_NAME" });
  await s.rpc("session.create", {
    projectId: p.id,
    title: "PRIVATE_TERMINAL",
    executable: process.execPath,
    cwd: p.root,
    args: ["PRIVATE_COMMAND"],
  });
  const report = await s.rpc("support.report"),
    text = JSON.stringify(report);
  assert.equal(report.format, "termsanity.support-summary");
  assert.equal(report.workspace.terminals, 1);
  assert.doesNotMatch(
    text,
    /PRIVATE_|\\Users\\|C:\\|Bearer|service\.log|workspace\.sqlite/,
  );
  const checks = await s.rpc("setup.inspect", { projectId: p.id });
  assert.equal(checks.shells[0].available, true);
});
