import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { toolingService, until } from "./tooling-helper.mjs";
await build({
  entryPoints: ["service/cli-launch.ts", "service/provider.ts"],
  outdir: ".test-data/cli-mcp-api",
  bundle: true,
  platform: "node",
  format: "esm",
  outExtension: { ".js": ".mjs" },
});
const { cliLaunch, openCodeMcpConfig } = await import(
  pathToFileURL(resolve(".test-data/cli-mcp-api/cli-launch.mjs"))
);
const { opencodeCommand } = await import(
  pathToFileURL(resolve(".test-data/cli-mcp-api/provider.mjs"))
);
test(
  "a missing CLI records its actual startup error instead of timing out",
  { timeout: 15000 },
  async (t) => {
    const missing = resolve(".test-data", "missing-cli-prefix");
    const s = await toolingService(t, "missing-cli-launch", undefined, {
      APPDATA: missing,
      PATH: "",
      npm_config_prefix: missing,
    });
    const project = await s.rpc("project.create", {
      name: "Missing CLI",
      root: s.dir,
    });
    const session = await s.rpc("session.create", {
      projectId: project.id,
      title: "Missing Codex",
      provider: "codex",
      adapter: "cli",
      executable: process.execPath,
      args: [],
      cwd: s.dir,
    });
    await assert.rejects(
      s.rpc("session.launchAgent", { id: session.id }),
      /Codex CLI is not installed/,
    );
    const failed = (await s.rpc("snapshot")).sessions.find(
      (v) => v.id === session.id,
    );
    assert.equal(failed.state, "error");
    assert.match(failed.error, /Codex CLI is not installed/);
  },
);
test("OpenCode v1/v2 configuration uses the actual schema, env token references and isolated host files; Freebuff reports its real limit", async (t) => {
  const s = await toolingService(t, "cli-config"),
    host = join(s.dir, "host.json"),
    url = `http://127.0.0.1:${s.creds.port}/mcp`,
    config = { launch: "opencode", mcp: { url, token: "must-not-be-written" } };
  const cli = cliLaunch(config, host, "epoch", () => ({
    status: 0,
    text: "1.19.6\n",
  }));
  const v1 = JSON.parse(await readFile(host + ".opencode.json", "utf8"));
  assert.equal(v1.mcp.termsanity.type, "remote");
  assert.equal(v1.mcp.termsanity.url, url);
  assert.equal(v1.mcp.termsanity.oauth, false);
  assert.equal(
    v1.mcp.termsanity.headers.Authorization,
    "Bearer {env:TERMSANITY_MCP_TOKEN}",
  );
  assert.ok(!JSON.stringify(v1).includes(config.mcp.token));
  assert.equal(cli.env.OPENCODE_CONFIG, host + ".opencode.json");
  assert.equal(cli.tools.state, "configured");
  const v2 = openCodeMcpConfig("2.0.0", url);
  assert.ok(v2.mcp.servers.termsanity);
  assert.throws(() => openCodeMcpConfig("3.0.0", url), /unverified/);
  const probes = [];
  const buff = cliLaunch(
    { ...config, launch: "freebuff" },
    host + "-buff",
    "epoch",
    (command, args) => {
      probes.push(args);
      return {
        status: 0,
        text: "Usage: freebuff --cwd <directory> --trust-agents Load repository .agents and mcp.json",
      };
    },
  );
  assert.equal(buff.tools.state, "unsupported");
  assert.match(buff.tools.detail, /per-instance/);
  assert.equal(probes.length, 2);
  assert.equal(existsSync(host + "-buff.mcp.json"), false);
  assert.equal(existsSync(host + "-buff.opencode.json"), false);
});
test(
  "the installed OpenCode client connects through the generated config and is acknowledged without a model turn",
  { timeout: 45000 },
  async (t) => {
    const s = await toolingService(t, "real-opencode-mcp"),
      root = join(s.dir, "project"),
      home = join(s.dir, "home");
    await mkdir(root);
    await mkdir(home);
    const p = await s.rpc("project.create", {
        name: "OpenCode MCP check",
        root,
      }),
      session = await s.rpc("session.create", {
        projectId: p.id,
        title: "MCP client only",
        provider: "opencode",
        executable: process.execPath,
        args: [],
        cwd: root,
      }),
      credential = await s.rpc("agent.token", { id: session.agentId });
    const host = join(s.dir, "real-host.json");
    const launch = cliLaunch(
      { launch: "opencode", mcp: credential },
      host,
      "epoch",
    );
    assert.equal(launch.tools.state, "configured", launch.tools.detail);
    const command = opencodeCommand();
    const child = spawn(
      command.command,
      [...command.args, "--pure", "mcp", "list"],
      {
        cwd: root,
        windowsHide: true,
        env: {
          ...process.env,
          ...launch.env,
          TERMSANITY_MCP_TOKEN: credential.token,
          TERMSANITY_MCP_URL: credential.url,
          XDG_CONFIG_HOME: join(home, "config"),
          XDG_DATA_HOME: join(home, "data"),
          OPENCODE_CONFIG_DIR: join(home, "config"),
          OPENCODE_DISABLE_AUTOUPDATE: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let text = "";
    child.stdout.on("data", (b) => (text += b));
    child.stderr.on("data", (b) => (text += b));
    t.after(() => child.kill());
    const exit = await Promise.race([
      new Promise((r) => child.on("close", r)),
      new Promise((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error(
                "OpenCode MCP verification timed out: " + text.slice(-1200),
              ),
            ),
          30000,
        ).unref(),
      ),
    ]);
    assert.equal(exit, 0, text);
    assert.match(text, /termsanity/);
    assert.match(text, /connected/i);
    await until(async () => {
      const snap = await s.rpc("snapshot");
      return (
        snap.sessions.find((v) => v.id === session.id)?.tools?.state ===
        "connected"
      );
    });
  },
);
