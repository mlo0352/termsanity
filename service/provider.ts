import {
  execFileSync,
  spawn,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { VERSION } from "./version";
import { managedCodex, findExecutable, regularFile } from "./environment";
export function codexCommand(): { command: string; args: string[] } {
  const managed = managedCodex();
  if (managed) return { command: managed.command, args: managed.args };
  const native = findExecutable("codex.exe");
  if (native) return { command: native, args: [] };
  const js = join(
    process.env.APPDATA || "",
    "npm",
    "node_modules",
    "@openai",
    "codex",
    "bin",
    "codex.js",
  );
  const target =
    process.arch === "arm64"
      ? "aarch64-pc-windows-msvc"
      : "x86_64-pc-windows-msvc";
  const vendor = join(
    process.env.APPDATA || "",
    "npm",
    "node_modules",
    "@openai",
    "codex",
    "node_modules",
    "@openai",
    `codex-win32-${process.arch}`,
    "vendor",
    target,
  );
  for (const folder of ["bin", "codex"]) {
    const binary = join(vendor, folder, "codex.exe");
    if (existsSync(binary)) return { command: binary, args: [] };
  }
  if (existsSync(js)) return { command: process.execPath, args: [js] };
  const prefixed = inNpmModules(join("@openai", "codex", "bin", "codex.js"));
  if (prefixed) return { command: process.execPath, args: [prefixed] };
  throw new Error(
    "Codex CLI is not installed. Install @openai/codex, sign in with codex login, then try again.",
  );
}
function onPath(name: string) {
  return findExecutable(name);
}
/**
 * npm can be configured with a prefix outside %APPDATA%\\npm. That lookup only
 * runs after the standard folder misses, because it starts npm itself.
 */
function npmPrefixModules(): string | undefined {
  if (!onPath("npm.cmd")) return;
  try {
    const prefix = execFileSync(
      process.env.ComSpec || "cmd.exe",
      ["/c", "npm", "prefix", "-g"],
      {
        encoding: "utf8",
        timeout: 4000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
    const modules = join(prefix, "node_modules");
    if (prefix && existsSync(modules)) return modules;
  } catch {}
}
function inNpmModules(relative: string): string | undefined {
  const roots = [
    ...(process.env.npm_config_prefix
      ? [join(process.env.npm_config_prefix, "node_modules")]
      : []),
    join(process.env.APPDATA || "", "npm", "node_modules"),
  ];
  for (const root of roots) {
    const candidate = join(root, relative);
    if (existsSync(candidate)) return candidate;
  }
  if (process.env.npm_config_prefix) return;
  const modules = npmPrefixModules();
  if (modules) {
    const candidate = join(modules, relative);
    if (existsSync(candidate)) return candidate;
  }
}
/** opencode ships a native binary; the npm shim is a shell script Windows cannot spawn. */
export function opencodeCommand(): { command: string; args: string[] } {
  const native = findExecutable("opencode.exe");
  if (native) return { command: native, args: [] };
  const binary = inNpmModules(join("opencode-ai", "bin", "opencode.exe"));
  if (binary) return { command: binary, args: [] };
  throw new Error(
    "opencode is not installed. Install it with npm install -g opencode-ai, then try again.",
  );
}
/** The published package is a Node launcher, so it runs under this runtime. */
export function freebuffCommand(): { command: string; args: string[] } {
  const launcher = inNpmModules(join("freebuff", "index.js"));
  if (launcher) return { command: process.execPath, args: [launcher] };
  const shim = onPath("freebuff.cmd");
  if (shim)
    return { command: process.env.ComSpec || "cmd.exe", args: ["/c", shim] };
  throw new Error(
    "Freebuff is not installed. Install it with npm install -g freebuff, then try again.",
  );
}
export function freePiCommand(): { command: string; args: string[] } {
  if (process.platform !== "win32") {
    const command = findExecutable("free-pi-cli");
    if (command)
      return { command: process.execPath, args: [realpathSync(command)] };
  }
  const launcher = inNpmModules(join("free-pi-cli", "dist", "index.js"));
  if (launcher) return { command: process.execPath, args: [launcher] };
  throw new Error(
    "free-pi-cli is not installed. Install it with npm install -g free-pi-cli, then sign in from its terminal.",
  );
}
export function claudeCommand(): { command: string; args: string[] } {
  const native = join(
    process.env.USERPROFILE || "",
    ".local",
    "bin",
    "claude.exe",
  );
  const command = regularFile(native) ? native : findExecutable("claude.exe");
  if (!command)
    throw new Error(
      "Claude Code native CLI was not found. Install Claude Code or use a custom executable.",
    );
  return { command, args: [] };
}
export class CodexAdapter {
  private proc?: ChildProcessWithoutNullStreams;
  private seq = 0;
  private pending = new Map<
    number,
    {
      resolve: (r: any) => void;
      reject: (e: any) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private initialized = false;
  private threadLoaded = false;
  private cancelled = false;
  private turnId?: string;
  private completion?: { resolve: (r: any) => void; reject: (e: any) => void };
  private text = "";
  constructor(
    private cwd: string,
    private threadId: string | undefined,
    private event: (method: string, params: any) => void,
    private transport?: { command: string; args: string[] },
  ) {}
  private write(data: any) {
    this.proc?.stdin.write(JSON.stringify(data) + "\n");
  }
  private request(method: string, params: any): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex timed out: ${method}`));
      }, 60000);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ id, method, params });
    });
  }
  async connect() {
    if (this.initialized) return;
    const cmd = this.transport || codexCommand();
    this.proc = spawn(cmd.command, [...cmd.args, "app-server"], {
      cwd: this.cwd,
      windowsHide: true,
      stdio: "pipe",
    });
    this.proc.stdin.on("error", (e) => this.fail(e));
    const lines = createInterface({ input: this.proc.stdout });
    let stderr = "";
    this.proc.stderr.on("data", (d) => {
      stderr = (stderr + d).slice(-4000);
    });
    this.proc.on("error", (e) => this.fail(e));
    this.proc.on("exit", (code) => {
      this.initialized = false;
      this.threadLoaded = false;
      this.fail(new Error(`Codex exited (${code}). ${stderr}`));
    });
    lines.on("line", (line) => {
      try {
        const m = JSON.parse(line);
        if (m.id !== undefined && !m.method) {
          const p = this.pending.get(m.id);
          if (p) {
            clearTimeout(p.timer);
            this.pending.delete(m.id);
            m.error
              ? p.reject(new Error(m.error.message))
              : p.resolve(m.result);
          }
          return;
        }
        if (m.id !== undefined && m.method) {
          if (
            [
              "item/commandExecution/requestApproval",
              "item/fileChange/requestApproval",
            ].includes(m.method)
          )
            this.event("approval", {
              requestId: m.id,
              method: m.method,
              ...m.params,
            });
          else
            this.write({
              id: m.id,
              error: {
                code: -32601,
                message:
                  "This interaction requires the native Codex CLI. Pause this task and use a CLI tab.",
              },
            });
          return;
        }
        if (m.method === "turn/started") this.turnId = m.params.turn.id;
        if (m.method === "item/agentMessage/delta")
          this.text = (this.text + (m.params.delta || "")).slice(-128000);
        if (m.method === "turn/completed") {
          this.turnId = undefined;
          const turn = m.params.turn;
          this.completion?.resolve({
            status:
              turn.status === "completed"
                ? "completed"
                : turn.status === "interrupted"
                  ? "interrupted"
                  : "failed",
            text: turn.error?.message || this.text,
          });
          this.completion = undefined;
        }
        this.event(m.method, m.params);
      } catch {}
    });
    await this.request("initialize", {
      clientInfo: { name: "termsanity", title: "TermSanity", version: VERSION },
    });
    this.write({ method: "initialized", params: {} });
    this.initialized = true;
  }
  async run(text: string, onThread: (id: string) => void) {
    this.cancelled = false;
    await this.connect();
    const result = this.threadLoaded
      ? { thread: { id: this.threadId } }
      : await this.request(
          this.threadId ? "thread/resume" : "thread/start",
          this.threadId
            ? {
                threadId: this.threadId,
                cwd: this.cwd,
                approvalPolicy: "on-request",
                sandbox: "workspace-write",
              }
            : {
                cwd: this.cwd,
                approvalPolicy: "on-request",
                sandbox: "workspace-write",
              },
        );
    this.threadId = result.thread.id;
    this.threadLoaded = true;
    onThread(this.threadId!);
    this.text = "";
    if (this.cancelled)
      return {
        status: "interrupted",
        text: "Interrupted before task delivery",
      };
    const done = new Promise<{ status: string; text: string }>(
      (resolve, reject) => {
        this.completion = { resolve, reject };
      },
    );
    // A provider can exit before its turn/start response. Keep that completion
    // rejection observed while the request promise is still being awaited.
    void done.catch(() => {});
    try {
      const r = await this.request("turn/start", {
        threadId: this.threadId,
        input: [{ type: "text", text }],
      });
      this.turnId = r.turn.id;
      if (this.cancelled) await this.interrupt();
    } catch (e) {
      this.completion = undefined;
      throw e;
    }
    return done;
  }
  respond(requestId: number, decision: "accept" | "decline") {
    this.write({ id: requestId, result: { decision } });
  }
  async interrupt() {
    this.cancelled = true;
    if (this.threadId && this.turnId)
      await this.request("turn/interrupt", {
        threadId: this.threadId,
        turnId: this.turnId,
      });
  }
  close() {
    this.threadLoaded = false;
    this.proc?.stdin.end();
    this.proc?.kill();
    this.fail(new Error("Provider disconnected"));
  }
  private fail(e: Error) {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(e);
    }
    this.pending.clear();
    this.completion?.reject(e);
    this.completion = undefined;
  }
}
