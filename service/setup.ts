import { join, dirname } from "node:path";
import {
  openSync,
  writeFileSync,
  fsyncSync,
  closeSync,
  unlinkSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { VERSION } from "./version";
import type { Store } from "./storage";
import type { Project } from "../src/types";
import type { SetupCheck, SetupReport } from "../src/support-types";
import {
  shellProfiles,
  directory,
  managedCodex,
  findExecutable,
} from "./environment";
import {
  codexCommand,
  claudeCommand,
  opencodeCommand,
  freebuffCommand,
  freePiCommand,
} from "./provider";
import { detectServers } from "./lsp-servers";

export async function inspectSetup(
  store: Store,
  dir: string,
  project?: Project,
): Promise<SetupReport> {
  const checks: SetupCheck[] = [];
  checks.push({
    id: "node",
    name: "Bundled runtime",
    group: "core",
    status:
      Number(process.versions.node.split(".")[0]) >= 22 ? "ready" : "error",
    required: true,
    detail:
      "Node runs inside TermSanity. A separate Node installation is not needed.",
    version: process.versions.node,
  });
  try {
    const pty = await import("node-pty");
    if (typeof pty.spawn !== "function") throw new Error();
    checks.push({
      id: "pty",
      name: "Terminal engine",
      group: "core",
      status: "ready",
      required: true,
      detail: "Native terminal bindings loaded.",
    });
  } catch {
    checks.push({
      id: "pty",
      name: "Terminal engine",
      group: "core",
      status: "error",
      required: true,
      detail:
        "The terminal engine could not load. Reopen the app to repair its bundled runtime.",
    });
  }
  let writable = false;
  const probe = join(dir, ".write-check-" + randomUUID());
  let fd: number | undefined;
  try {
    fd = openSync(probe, "wx", 0o600);
    writeFileSync(fd, "TermSanity");
    fsyncSync(fd);
    writable = true;
  } catch {
  } finally {
    if (fd !== undefined) {
      closeSync(fd);
      try {
        unlinkSync(probe);
      } catch {}
    }
  }
  checks.push({
    id: "storage",
    name: "Workspace storage",
    group: "core",
    status: writable ? "ready" : "error",
    required: true,
    detail: writable
      ? "Workspace data can be saved."
      : "The data folder is not writable. Check its permissions.",
    path: dir,
  });
  let healthy = false;
  try {
    healthy = Object.values(
      store.db.prepare("PRAGMA quick_check(1)").get() || {},
    ).every((v) => v === "ok");
  } catch {}
  checks.push({
    id: "database",
    name: "Workspace database",
    group: "core",
    status: healthy ? "ready" : "error",
    required: true,
    detail: healthy
      ? "SQLite integrity check passed."
      : "The database did not pass its integrity check. Keep a copy before attempting recovery.",
  });
  const shells = shellProfiles();
  for (const shell of shells)
    checks.push({
      id: "shell-" + shell.id,
      name: shell.label,
      group: "shell",
      status: shell.available ? "ready" : "missing",
      required: shell.id === "powershell",
      detail: shell.available
        ? shell.id === "wsl"
          ? "Launcher found. No distributions were started or checked."
          : "Available for new terminal tabs."
        : "Not installed or not on PATH.",
      path: shell.executable,
    });
  const providers = [
    [
      "codex",
      "Codex",
      codexCommand,
      "https://developers.openai.com/codex/cli/",
    ],
    [
      "claude",
      "Claude Code",
      claudeCommand,
      "https://code.claude.com/docs/en/overview",
    ],
    ["opencode", "opencode", opencodeCommand, "https://opencode.ai/docs/"],
    ["freebuff", "Freebuff", freebuffCommand, "https://www.freebuff.com/"],
    [
      "free-pi",
      "Free Pi",
      freePiCommand,
      "https://github.com/dennisonbertram/free-pi-cli",
    ],
  ] as const;
  const managed = managedCodex();
  for (const [id, name, resolve, url] of providers) {
    try {
      const command = resolve();
      checks.push({
        id,
        name,
        group: "agent",
        status: "ready",
        required: false,
        detail:
          "Installed. Sign-in and model access are handled by the CLI when you open it.",
        path: command.command,
        version: id === "codex" ? managed?.version : undefined,
        managed: id === "codex" && !!managed,
        url,
      });
    } catch {
      checks.push({
        id,
        name,
        group: "agent",
        status: "missing",
        required: false,
        detail:
          "Optional. Terminals, notes and logs work without an agent account.",
        url,
      });
    }
  }
  if (project) {
    checks.push({
      id: "project",
      name: "Project folder",
      group: "project",
      status: directory(project.root) ? "ready" : "error",
      required: true,
      detail: directory(project.root)
        ? "The working folder exists."
        : "This working folder is missing. Open the project from its current location.",
      path: project.root,
    });
    const detected = detectServers(project.root, [
      dirname(process.argv[1]),
      process.cwd(),
    ]);
    for (const server of detected.servers)
      checks.push({
        id: "language-" + server.language,
        name: server.label,
        group: "project",
        status: "ready",
        required: false,
        detail: "Language tools are available from " + server.origin + ".",
        path: server.file,
      });
  }
  checks.push({
    id: "git",
    name: "Git",
    group: "project",
    status: findExecutable("git") ? "ready" : "missing",
    required: false,
    detail: findExecutable("git")
      ? "Available for change summaries."
      : "Optional. Install Git to use repository change summaries.",
    url: "https://git-scm.com/downloads",
  });
  return {
    version: VERSION,
    at: new Date().toISOString(),
    ready: checks.every((c) => !c.required || c.status === "ready"),
    checks,
    shells,
  };
}
/** Allowlisted support metadata. No free-form messages, paths, project names,
 * IDs, logs, prompts, command arguments, environment or credentials travel here. */
export function supportReport(store: Store, checks?: SetupReport) {
  const count = (kind: string) =>
    Number(
      (
        store.db
          .prepare("SELECT COUNT(*) count FROM resources WHERE kind=?")
          .get(kind) as any
      )?.count,
    ) || 0;
  return {
    format: "termsanity.support-summary",
    version: 1,
    appVersion: VERSION,
    generatedAt: new Date().toISOString(),
    runtime: {
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
    },
    workspace: {
      projects: count("project"),
      terminals: count("session"),
      agents: count("agent"),
      tasks: count("task"),
    },
    checks: checks?.checks.map(({ id, status, version }) => ({
      id,
      status,
      ...(version && /^\d+(?:\.\d+){1,2}(?:-[\w.-]+)?$/.test(version)
        ? { version }
        : {}),
    })),
    excludes: [
      "logs",
      "terminal output",
      "prompts",
      "paths",
      "project names",
      "credentials",
    ],
  };
}
