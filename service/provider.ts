import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { VERSION } from "./version";
export function codexCommand(): { command: string; args: string[] } {
  for (const base of (process.env.PATH || "").split(";"))
    if (existsSync(join(base, "codex.exe")))
      return { command: join(base, "codex.exe"), args: [] };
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
  throw new Error(
    "Codex CLI is not installed. Install @openai/codex, sign in with codex login, then try again.",
  );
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
