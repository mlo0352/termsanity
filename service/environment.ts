import { existsSync, statSync, readFileSync } from "node:fs";
import { join, delimiter, isAbsolute, resolve, relative } from "node:path";

export function regularFile(path: string) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
export function directory(path: string) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
export function findExecutable(
  name: string,
  env = process.env,
  platform = process.platform,
): string | undefined {
  if (isAbsolute(name)) return regularFile(name) ? name : undefined;
  const extensions =
    platform === "win32" && !/\.(exe|cmd|bat)$/i.test(name)
      ? [".exe", ".cmd", ".bat", ""]
      : [""];
  for (const raw of (env.PATH || "").split(
    platform === "win32" ? ";" : delimiter,
  )) {
    const base = raw.trim().replace(/^"(.*)"$/, "$1");
    // An empty/relative PATH entry must not turn a project file into a tool.
    if (!base || !isAbsolute(base)) continue;
    for (const extension of extensions) {
      const file = join(base, name + extension);
      if (regularFile(file)) return file;
    }
  }
}
export function shellProfiles(env = process.env) {
  const win = env.SystemRoot || "C:\\Windows";
  const ps7 =
    findExecutable("pwsh.exe", env) ||
    [env.ProgramFiles, env.ProgramW6432]
      .filter(Boolean)
      .map((p) => join(p!, "PowerShell", "7", "pwsh.exe"))
      .find(regularFile);
  const windows =
    findExecutable("powershell.exe", env) ||
    [join(win, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")].find(
      regularFile,
    );
  const cmd =
    (env.ComSpec && regularFile(env.ComSpec) ? env.ComSpec : undefined) ||
    findExecutable("cmd.exe", env);
  return [
    {
      id: "powershell",
      label: ps7 ? "PowerShell 7" : "PowerShell",
      executable: ps7 || windows || cmd,
    },
    { id: "windows", label: "Windows PowerShell", executable: windows },
    { id: "cmd", label: "Command Prompt", executable: cmd },
    { id: "wsl", label: "WSL", executable: findExecutable("wsl.exe", env) },
    { id: "ssh", label: "SSH", executable: findExecutable("ssh.exe", env) },
  ].map((s) => ({ ...s, available: !!s.executable }));
}
export const validVersion = (version: unknown): version is string =>
  typeof version === "string" && /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version);
export function managedCodex(toolsRoot = process.env.TERMSANITY_TOOLS_ROOT) {
  if (!toolsRoot) return;
  try {
    const current = JSON.parse(
      readFileSync(join(toolsRoot, "codex", "current.json"), "utf8"),
    );
    if (
      !validVersion(current.version) ||
      typeof current.directory !== "string" ||
      !new RegExp(
        "^" + current.version.replaceAll(".", "\\.") + "-[a-f0-9-]{36}$",
      ).test(current.directory)
    )
      return;
    const root = resolve(toolsRoot, "codex", current.directory);
    if (relative(resolve(toolsRoot, "codex"), root).startsWith("..")) return;
    const launcher = join(
      root,
      "node_modules",
      "@openai",
      "codex",
      "bin",
      "codex.js",
    );
    if (!regularFile(launcher)) return;
    const target =
      process.arch === "arm64"
        ? "aarch64-pc-windows-msvc"
        : "x86_64-pc-windows-msvc";
    const vendor = join(
      root,
      "node_modules",
      "@openai",
      `codex-win32-${process.arch}`,
      "vendor",
      target,
    );
    const binary = ["codex", "bin"]
      .map((p) => join(vendor, p, "codex.exe"))
      .find(regularFile);
    if (!binary) return;
    return {
      command: binary,
      args: [] as string[],
      version: current.version,
      root,
    };
  } catch {
    return;
  }
}
