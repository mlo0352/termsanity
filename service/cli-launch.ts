import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { atomicJSON } from "./common";
import { codexCommand, freebuffCommand, opencodeCommand } from "./provider";
import { CODEX_DEFAULT_ARGS } from "../src/cli-defaults";

export function cliLaunch(config: any, hostFile: string, epoch: string) {
  const hook = join(dirname(process.argv[1]), "cli-hook.cjs");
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
        ...mcp,
        ...cliArgs,
      ],
    };
  }
  if (config.launch === "claude") {
    const candidates = [
      join(process.env.USERPROFILE || "", ".local", "bin", "claude.exe"),
      ...(process.env.PATH || "").split(";").map((p) => join(p, "claude.exe")),
    ];
    const executable = candidates.find(existsSync);
    if (!executable)
      throw new Error(
        "Claude Code native CLI was not found. Install Claude Code or use a custom executable.",
      );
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
        ...(config.cliArgs || []),
      ],
    };
  }
  if (config.launch === "opencode" || config.launch === "freebuff") {
    const cli =
      config.launch === "opencode" ? opencodeCommand() : freebuffCommand();
    return {
      command: cli.command,
      args: [...cli.args, ...(config.cliArgs || [])],
    };
  }
  return { command: config.executable, args: config.args || [] };
}
