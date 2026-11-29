import { existsSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { atomicJSON } from "./common";
import {
  codexCommand,
  freebuffCommand,
  opencodeCommand,
  claudeCommand,
  freePiCommand,
} from "./provider";
import { CODEX_DEFAULT_ARGS, providerDefaultArgs } from "../src/cli-defaults";
import { freebuffCwd, verifyFreebuffResume } from "./freebuff-history";
import { argumentConversationId } from "./conversation";

export type CliLaunch = {
  command: string;
  args: string[];
  env?: Record<string, string>;
  tools?: {
    state: "configured" | "unsupported" | "error";
    detail: string;
    version?: string;
  };
};
type Probe = (
  command: string,
  args: string[],
) => { status: number | null; text: string; error?: string };
const probeCache = new Map<string, ReturnType<Probe>>();
export const probeCli: Probe = (command, args) => {
  let mtime = 0;
  try {
    mtime = statSync(command).mtimeMs;
  } catch {}
  const key = command + ":" + mtime + ":" + args.join("\0");
  const cached = probeCache.get(key);
  if (cached) return cached;
  const r = spawnSync(command, args, {
    windowsHide: true,
    encoding: "utf8",
    timeout: 7000,
    maxBuffer: 100000,
    env: { ...process.env, OPENCODE_DISABLE_AUTOUPDATE: "1" },
  });
  const value = {
    status: r.status,
    text: String(r.stdout || "") + String(r.stderr || ""),
    error: r.error?.message,
  };
  probeCache.set(key, value);
  return value;
};
export function openCodeMcpConfig(version: string, url: string) {
  const match = /^(\d+)\.\d+\.\d+/.exec(version.trim());
  if (!match)
    throw new Error("OpenCode did not report a supported semantic version");
  const major = Number(match[1]);
  if (major !== 1 && major !== 2)
    throw new Error(`OpenCode ${version} has an unverified MCP config format`);
  const entry = {
    type: "remote",
    url,
    oauth: false,
    headers: { Authorization: "Bearer {env:TERMSANITY_MCP_TOKEN}" },
  };
  return {
    $schema: "https://opencode.ai/config.json",
    mcp:
      major === 1 ? { termsanity: entry } : { servers: { termsanity: entry } },
  };
}

export function cliLaunch(
  config: any,
  hostFile: string,
  epoch: string,
  probe: Probe = probeCli,
): CliLaunch {
  const hook = join(dirname(process.argv[1]), "cli-hook.cjs");
  if (config.localProfile) {
    return {
      command: process.execPath,
      args: [
        join(dirname(process.argv[1]), "jsonl-agent.cjs"),
        hostFile,
        epoch,
      ],
      tools: {
        state: "configured",
        detail:
          "Agent-scoped command bridge available. The agent must call whoami from its shell to verify access.",
      },
    };
  }
  if (config.launch === "free-pi") {
    const cli = freePiCommand();
    const args: string[] = config.cliArgs || [];
    if (args.some((a) => a === "--continue" || a === "--resume"))
      throw new Error(
        "Choose an exact Free Pi conversation ID instead of a recent-chat picker",
      );
    return {
      command: cli.command,
      args: [
        "--require",
        join(dirname(process.argv[1]), "pi-session-observer.cjs"),
        ...cli.args,
        ...args,
        ...(argumentConversationId("free-pi", args) || args.includes("--new")
          ? []
          : ["--new"]),
      ],
      env: { FREEPI_NO_AUTO_UPDATE: "1" },
      tools: {
        state: "configured",
        detail:
          "Agent-scoped shell bridge available; native global/project MCP settings are unchanged. Give this agent the connection brief to use its tools.",
      },
    };
  }
  if (config.launch === "codex") {
    const cliArgs: string[] = config.cliArgs ?? CODEX_DEFAULT_ARGS;
    const cli = codexCommand();
    const help =
      spawnSync(cli.command, [...cli.args, "--help"], {
        windowsHide: true,
        encoding: "utf8",
        timeout: 5000,
      }).stdout || "";
    const notify = JSON.stringify([
      process.execPath,
      hook,
      "--provider",
      "codex",
      "--host",
      hostFile,
      "--epoch",
      epoch,
    ]);
    const mcp = config.mcp
      ? [
          "-c",
          "mcp_servers.termsanity.url=" + JSON.stringify(config.mcp.url),
          "-c",
          'mcp_servers.termsanity.bearer_token_env_var="TERMSANITY_MCP_TOKEN"',
        ]
      : [];
    const lifecycle: string[] = [];
    if (help.includes("--dangerously-bypass-hook-trust")) {
      const parts = [
        process.execPath,
        hook,
        "--provider",
        "codex-lifecycle",
        "--host",
        hostFile,
        "--epoch",
        epoch,
      ];
      const script = `$OutputEncoding=[System.Text.UTF8Encoding]::new($false);[Console]::In.ReadToEnd() | & ${parts.map((v) => "'" + v.replace(/'/g, "''") + "'").join(" ")}`;
      const command =
        process.platform === "win32"
          ? `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}`
          : parts.map((v) => "'" + v.replace(/'/g, "'\\''") + "'").join(" ");
      for (const name of [
        "SessionStart",
        "UserPromptSubmit",
        "SessionEnd",
        "Interrupt",
      ])
        lifecycle.push(
          "-c",
          `hooks.${name}=[{hooks=[{type="command",command=${JSON.stringify(command)},timeout=${["SessionEnd", "Interrupt"].includes(name) ? 2 : 5}}]}]`,
        );
      const trusted = spawnSync(
        process.execPath,
        [join(dirname(process.argv[1]), "codex-hook-trust.cjs")],
        {
          windowsHide: true,
          encoding: "utf8",
          timeout: 6500,
          maxBuffer: 100000,
          input: JSON.stringify({
            command: cli.command,
            args: [...cli.args, ...lifecycle],
            cwd: config.lastCwd || config.cwd,
            hookCommand: command,
          }),
        },
      );
      try {
        if (trusted.status !== 0)
          throw new Error("Hook introspection unavailable");
        const result = JSON.parse(trusted.stdout);
        const hashes = result.hooks;
        if (hashes.length !== 4)
          throw new Error("Incomplete hook introspection");
        const state = { ...result.state };
        for (const h of hashes)
          state[h.key] = { ...state[h.key], trusted_hash: h.hash };
        const inline = Object.entries(state)
          .map(
            ([key, value]: [string, any]) =>
              `${JSON.stringify(key)}={${Object.entries(value)
                .filter(([k]) =>
                  ["enabled", "trusted_hash", "trusted_content_hash"].includes(
                    k,
                  ),
                )
                .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
                .join(",")}}`,
          )
          .join(",");
        lifecycle.push("-c", `hooks.state={${inline}}`);
      } catch {
        lifecycle.length = 0;
      }
    }
    return {
      command: cli.command,
      args: [
        ...cli.args,
        ...(help.includes("--no-daemon") && !cliArgs.includes("--no-daemon")
          ? ["--no-daemon"]
          : []),
        "--no-alt-screen",
        "-c",
        "notify=" + notify,
        "-c",
        'tui.notification_condition="always"',
        "-c",
        'tui.notification_method="osc9"',
        "-c",
        'tui.status_line=["session-id","model-with-reasoning","current-dir"]',
        ...mcp,
        ...lifecycle,
        ...cliArgs,
      ],
    };
  }
  if (config.launch === "claude") {
    const executable = claudeCommand().command;
    const command =
      '"' +
      process.execPath +
      '" "' +
      hook +
      '" --provider claude --host "' +
      hostFile +
      '" --epoch "' +
      epoch +
      '"';
    const hooks = Object.fromEntries(
      [
        "SessionStart",
        "UserPromptSubmit",
        "Stop",
        "StopFailure",
        "PermissionRequest",
        "Notification",
      ].map((name) => [name, [{ hooks: [{ type: "command", command }] }]]),
    );
    const settings = hostFile + ".claude-settings.json";
    atomicJSON(settings, { hooks });
    const mcpFile = hostFile + ".mcp.json";
    if (config.mcp)
      atomicJSON(mcpFile, {
        mcpServers: {
          termsanity: {
            type: "http",
            url: config.mcp.url,
            headers: { Authorization: "Bearer ${TERMSANITY_MCP_TOKEN}" },
          },
        },
      });
    return {
      command: executable,
      args: [
        "--settings",
        settings,
        ...(config.mcp ? ["--mcp-config", mcpFile] : []),
        ...(config.cliArgs ?? providerDefaultArgs("claude")),
      ],
    };
  }
  if (config.launch === "opencode" || config.launch === "freebuff") {
    if (config.launch === "freebuff") {
      const nativeId = argumentConversationId("freebuff", config.cliArgs);
      if (
        !nativeId &&
        (config.cliArgs || []).some(
          (v: string) => v === "--continue" || v.startsWith("--continue="),
        )
      )
        throw Error(
          "Choose a saved Freebuff chat to resume. An unspecified recent chat was not opened.",
        );
      if (nativeId)
        verifyFreebuffResume(
          freebuffCwd(config.lastCwd || config.cwd, config.cliArgs),
          nativeId,
        );
    }
    const cli =
      config.launch === "opencode" ? opencodeCommand() : freebuffCommand();
    const base: CliLaunch = {
      command: cli.command,
      args: [...cli.args, ...(config.cliArgs || [])],
      // A managed session must not upgrade the binary it is running: opencode
      // reinstalls itself through npm mid-turn, and npm cannot unlink the exe
      // it is executing, so the upgrade fails half-applied and its notice
      // blocks the prompt behind a dialog.
      env:
        config.launch === "opencode"
          ? { OPENCODE_DISABLE_AUTOUPDATE: "1" }
          : ({} as Record<string, string>),
    };
    if (
      config.launch === "freebuff" &&
      cli.command === process.execPath &&
      cli.args.length === 1
    )
      base.args = [
        join(dirname(process.argv[1]), "freebuff-launcher.cjs"),
        cli.args[0],
        hostFile + ".freebuff-process.json",
        epoch,
        ...(config.cliArgs || []),
      ];
    if (!config.mcp) return base;
    if (config.launch === "opencode") {
      const result = probe(cli.command, [...cli.args, "--version"]),
        version =
          result.text
            .trim()
            .split(/\s+/)
            .find((v) => /^\d+\.\d+\.\d+/.test(v)) || "";
      try {
        if (result.status !== 0)
          throw new Error(result.error || "Version probe failed");
        const file = hostFile + ".opencode.json";
        atomicJSON(file, openCodeMcpConfig(version, config.mcp.url));
        base.env = { ...base.env, OPENCODE_CONFIG: file };
        base.tools = {
          state: "configured",
          version,
          detail: `OpenCode ${version}: workspace MCP configured; waiting for the CLI to request tools`,
        };
      } catch (e: any) {
        base.tools = { state: "error", version, detail: e.message };
      }
    } else {
      const help = probe(cli.command, [...cli.args, "--help"]),
        mcp = probe(cli.command, [...cli.args, "mcp", "--help"]);
      const scoped = /--(?:mcp-config|mcp-config-file)\b/.test(
        help.text + "\n" + mcp.text,
      );
      base.tools = {
        state: "unsupported",
        detail: scoped
          ? "This Freebuff release advertises an MCP config option, but its remote configuration format has not been verified. No config was written."
          : /mcp\.json/i.test(help.text + "\n" + mcp.text)
            ? "This Freebuff release loads repository .agents/mcp.json but offers no per-instance MCP config override. Repository and global settings were left unchanged."
            : "This Freebuff CLI exposes no verified remote MCP configuration option. No config was written.",
      };
      if (help.error && mcp.error)
        base.tools = {
          state: "error",
          detail: "Freebuff MCP probe failed: " + help.error,
        };
    }
    return base;
  }
  return { command: config.executable, args: config.args || [] };
}
