import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import xterm from "@xterm/headless";
const { Terminal } = xterm;

async function loadModules() {
  const dir = resolve(".test-data", "cli-provider-" + randomUUID());
  await build({
    entryPoints: [
      "service/provider.ts",
      "service/cli-launch.ts",
      "service/cli-screen.ts",
    ],
    outdir: dir,
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    outExtension: { ".js": ".mjs" },
  });
  const load = (name) =>
    import(pathToFileURL(join(dir, name + ".mjs")).href + "?" + Date.now());
  return {
    provider: await load("provider"),
    launch: await load("cli-launch"),
    screen: await load("cli-screen"),
  };
}

async function screenOf(lines) {
  const screen = new Terminal({
    cols: 100,
    rows: 30,
    scrollback: 100,
    allowProposedApi: true,
  });
  screen.write("\x1b[?2004h");
  await new Promise((r) => screen.write(lines.join("\r\n"), r));
  return screen;
}

test("Freebuff session confirmation and retry dialogs need attention instead of looking busy", async () => {
  const { screen } = await loadModules();
  for (const action of [
    "Enter: confirm and send  Esc: back to draft",
    "Enter: retry  Esc: back to draft",
  ]) {
    const terminal = await screenOf([
      "╭────────────────────────────────────────────╮",
      "│ ▍Enter a coding task or / for commands      │",
      "╰────────────────────────────────────────────╯",
      "┌────────────────────────────────────────────┐",
      "│ " + action + " │",
      "└────────────────────────────────────────────┘",
    ]);
    try {
      assert.equal(screen.promptState(terminal, "freebuff").state, "attention");
    } finally {
      terminal.dispose();
    }
  }
});

test(
  "opencode and Freebuff resolve their binaries and launch with the configured arguments",
  { timeout: 30000 },
  async () => {
    const { provider, launch } = await loadModules();
    const saved = {
      APPDATA: process.env.APPDATA,
      PATH: process.env.PATH,
      npm_config_prefix: process.env.npm_config_prefix,
    };
    const root = resolve(".test-data", "cli-root-" + randomUUID());
    const npmOpencode = join(
      root,
      "npm",
      "node_modules",
      "opencode-ai",
      "bin",
      "opencode.exe",
    );
    const npmFreebuff = join(
      root,
      "npm",
      "node_modules",
      "freebuff",
      "index.js",
    );
    await mkdir(dirname(npmOpencode), { recursive: true });
    await writeFile(npmOpencode, "");
    await mkdir(dirname(npmFreebuff), { recursive: true });
    await writeFile(npmFreebuff, "// launcher");
    const host = join(root, "host.json");
    try {
      process.env.APPDATA = root;
      process.env.PATH = join(root, "no-binaries");
      // npm exports npm_config_prefix into test processes; a normal desktop
      // launch does not, so clear it before the temp install is resolved.
      delete process.env.npm_config_prefix;
      assert.equal(provider.opencodeCommand().command, npmOpencode);
      const buff = provider.freebuffCommand();
      // The published package is a Node launcher, not a spawnable executable.
      assert.equal(buff.command, process.execPath);
      assert.deepEqual(buff.args, [npmFreebuff]);
      // A native opencode.exe earlier on PATH wins over the npm install.
      const bin = join(root, "bin");
      await mkdir(bin);
      const pathExe = join(bin, "opencode.exe");
      await writeFile(pathExe, "");
      process.env.PATH = bin;
      assert.equal(provider.opencodeCommand().command, pathExe);
      // opencode must not upgrade the exe it is running: npm cannot unlink it,
      // and the resulting notice blocks the prompt.
      assert.deepEqual(
        launch.cliLaunch(
          { launch: "opencode", cliArgs: ["--model", "opencode/deepseek"] },
          host,
          "epoch",
        ),
        {
          command: pathExe,
          args: ["--model", "opencode/deepseek"],
          env: { OPENCODE_DISABLE_AUTOUPDATE: "1" },
        },
      );
      assert.deepEqual(
        launch.cliLaunch({ launch: "freebuff" }, host, "epoch"),
        {
          command: process.execPath,
          args: [
            join(dirname(process.argv[1]), "freebuff-launcher.cjs"),
            npmFreebuff,
            host + ".freebuff-process.json",
            "epoch",
          ],
          env: {},
        },
      );
      // A custom npm prefix is honored when the standard folder is empty.
      const prefix = join(root, "custom-prefix");
      const prefixedOpencode = join(
        prefix,
        "node_modules",
        "opencode-ai",
        "bin",
        "opencode.exe",
      );
      const prefixedFreebuff = join(
        prefix,
        "node_modules",
        "freebuff",
        "index.js",
      );
      const prefixedCodex = join(
        prefix,
        "node_modules",
        "@openai",
        "codex",
        "bin",
        "codex.js",
      );
      await mkdir(dirname(prefixedOpencode), { recursive: true });
      await mkdir(dirname(prefixedFreebuff), { recursive: true });
      await mkdir(dirname(prefixedCodex), { recursive: true });
      await writeFile(prefixedOpencode, "");
      await writeFile(prefixedFreebuff, "// launcher");
      await writeFile(prefixedCodex, "// launcher");
      process.env.APPDATA = join(root, "missing");
      process.env.PATH = "";
      process.env.npm_config_prefix = prefix;
      assert.equal(provider.opencodeCommand().command, prefixedOpencode);
      assert.deepEqual(provider.freebuffCommand(), {
        command: process.execPath,
        args: [prefixedFreebuff],
      });
      assert.deepEqual(provider.codexCommand(), {
        command: process.execPath,
        args: [prefixedCodex],
      });
      // Without any install, the error names the command to run.
      process.env.npm_config_prefix = join(root, "empty-prefix");
      assert.throws(
        () => provider.opencodeCommand(),
        /npm install -g opencode-ai/,
      );
      assert.throws(
        () => provider.freebuffCommand(),
        /npm install -g freebuff/,
      );
      assert.throws(
        () => provider.codexCommand(),
        /Codex CLI is not installed/,
      );
      assert.throws(
        () => launch.cliLaunch({ launch: "opencode" }, host, "epoch"),
        /opencode is not installed/,
      );
      // A .cmd shim is the last resort and needs cmd.exe to run.
      const shimDir = join(root, "shim");
      const shim = join(shimDir, "freebuff.cmd");
      await mkdir(shimDir);
      await writeFile(shim, "@echo off\r\n");
      process.env.PATH = shimDir;
      assert.deepEqual(provider.freebuffCommand(), {
        command: process.env.ComSpec || "cmd.exe",
        args: ["/c", shim],
      });
    } finally {
      process.env.APPDATA = saved.APPDATA ?? "";
      process.env.PATH = saved.PATH ?? "";
      if (saved.npm_config_prefix === undefined)
        delete process.env.npm_config_prefix;
      else process.env.npm_config_prefix = saved.npm_config_prefix;
    }
  },
);

test(
  "boxed opencode and Freebuff prompts report ready, draft and attention",
  { timeout: 30000 },
  async () => {
    const { screen } = await loadModules();
    const ready = { state: "ready", detail: "Waiting for a prompt" };
    const draft = {
      state: "draft",
      detail: "A prompt is already being edited",
    };
    const attention = {
      state: "attention",
      detail: "The agent needs a choice or approval",
    };
    const opencode = (prompt) =>
      screenOf([
        "  opencode",
        "",
        "             ┃",
        "             ┃  " + prompt,
        "             ┃",
        "             ┃  Build · DeepSeek V4 Pro DeepSeek",
        "             ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀",
        "                                            tab agents  ctrl+p commands",
      ]);
    assert.deepEqual(
      screen.promptState(
        await opencode('Ask anything... "What is the tech stack?"'),
        "opencode",
      ),
      ready,
    );
    assert.deepEqual(
      screen.promptState(await opencode("review the failing test"), "opencode"),
      draft,
    );
    // A drawn placeholder must not hide a version dialog that owns the input.
    // The dialog sits at the top, well outside a short tail of the screen.
    assert.deepEqual(
      screen.promptState(
        await screenOf([
          " Update Available",
          " A new release is available. Would you like to update now?",
          ...Array.from({ length: 22 }, () => ""),
          "             ┃",
          "             ┃  Ask                    Skip  Confirm",
          "             ┃",
          "             ┃  Build · DeepSeek V4 Pro DeepSeek",
        ]),
        "opencode",
      ),
      attention,
    );
    const freebuff = (body) =>
      screenOf([
        "╭──────────────────────────────────────────────────────────╮",
        "│                                                          │",
        "│  " + body,
        "│                                                          │",
        "╰──────────────────────────────────────────────────────────╯",
        " DeepSeek V4.1 Flash Fast · ~\\project · /model to change",
      ]);
    assert.deepEqual(
      screen.promptState(
        await freebuff("▍Enter a coding task or / for commands"),
        "freebuff",
      ),
      ready,
    );
    assert.deepEqual(
      screen.promptState(await freebuff("pasted draft▍"), "freebuff"),
      draft,
    );
  },
);
