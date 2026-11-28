import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { atomicJSON, readJSON } from "./common";
import { managedCodex, regularFile, validVersion } from "./environment";
import { redact } from "./storage";
import { codexMetadata, installCodexPackages } from "./registry-install";

export type InstallJob = {
  id: string;
  tool: "codex";
  state: "installing" | "ready" | "failed" | "cancelled" | "interrupted";
  phase: string;
  version?: string;
  startedAt: string;
  updatedAt: string;
  detail: string;
  output: string;
};
type Options = {
  metadata?: () => Promise<{ version: string }>;
  install?: (
    root: string,
    version: string,
    signal: AbortSignal,
    output: (s: string) => void,
  ) => Promise<void>;
  verify?: (launcher: string) => Promise<string>;
};
export class ToolInstaller {
  private job?: InstallJob;
  private controller?: AbortController;
  private worker?: Promise<void>;
  readonly root: string;
  private readonly stateFile: string;
  constructor(
    dir: string,
    private changed: () => void = () => {},
    private options: Options = {},
  ) {
    this.root = join(dir, "tools");
    this.stateFile = join(this.root, "install.json");
    mkdirSync(this.root, { recursive: true });
    const stored = z
      .object({
        id: z.string().uuid(),
        tool: z.literal("codex"),
        state: z.enum([
          "installing",
          "ready",
          "failed",
          "cancelled",
          "interrupted",
        ]),
        phase: z.string().max(200),
        version: z.string().max(100).optional(),
        startedAt: z.string().max(100),
        updatedAt: z.string().max(100),
        detail: z.string().max(2000),
        output: z.string().max(24000),
      })
      .safeParse(readJSON(this.stateFile));
    this.job = stored.success
      ? {
          ...stored.data,
          detail: redact(stored.data.detail),
          output: redact(stored.data.output),
        }
      : undefined;
    if (this.job?.state === "installing") {
      this.job = {
        ...this.job,
        state: "interrupted",
        phase: "interrupted",
        detail:
          "The installation was interrupted. Retry to create a new private installation.",
        updatedAt: new Date().toISOString(),
      };
      this.persist();
    }
  }
  status() {
    return this.job || null;
  }
  active() {
    return this.job?.state === "installing";
  }
  private persist() {
    atomicJSON(this.stateFile, this.job);
    this.changed();
  }
  private update(patch: Partial<InstallJob>) {
    if (!this.job) return;
    this.job = { ...this.job, ...patch, updatedAt: new Date().toISOString() };
    this.persist();
  }
  start() {
    if (this.active()) return this.status();
    if (this.worker)
      throw new Error(
        "The previous installation is still stopping. Retry in a moment.",
      );
    this.controller = new AbortController();
    this.job = {
      id: randomUUID(),
      tool: "codex",
      state: "installing",
      phase: "Looking up Codex",
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      detail:
        "Installing a private copy. Existing CLIs and running agents are retained.",
      output: "",
    };
    this.persist();
    this.worker = this.run(this.controller.signal).finally(() => {
      this.worker = undefined;
    });
    return this.status();
  }
  cancel() {
    if (this.active()) this.controller?.abort();
    return this.status();
  }
  async settled() {
    await this.worker;
    return this.status();
  }
  private async run(signal: AbortSignal) {
    const staging = join(this.root, ".staging", this.job!.id);
    const timeout = setTimeout(
      () =>
        this.controller?.abort(
          new Error("Installation timed out after five minutes."),
        ),
      5 * 60 * 1000,
    );
    try {
      const metadata = await (this.options.metadata
        ? this.options.metadata()
        : codexMetadata("latest", signal));
      if (!validVersion(metadata.version))
        throw new Error(
          "The registry did not return a supported Codex version.",
        );
      signal.throwIfAborted();
      const current = managedCodex(this.root);
      if (current && current.version === metadata.version) {
        try {
          const launcher = join(
            current.root,
            "node_modules",
            "@openai",
            "codex",
            "bin",
            "codex.js",
          );
          const text = this.options.verify
            ? await this.options.verify(launcher)
            : await runProcess(
                process.execPath,
                [launcher, "--version"],
                { ...process.env, NODE_OPTIONS: "" },
                signal,
                () => {},
                10000,
              );
          if (
            new RegExp(
              "\\b" + metadata.version.replaceAll(".", "\\.") + "\\b",
            ).test(text)
          ) {
            signal.throwIfAborted();
            this.update({
              state: "ready",
              version: metadata.version,
              phase: "Up to date",
              detail:
                "The app-managed Codex is current. Running agents keep their current processes.",
            });
            return;
          }
        } catch {
          signal.throwIfAborted();
        }
      }
      mkdirSync(staging, { recursive: true });
      this.update({
        version: metadata.version,
        phase: "Downloading and installing",
        detail:
          "Package install scripts are disabled. Downloads stay in TermSanity’s tools folder.",
      });
      const output = (text: string) =>
        this.update({
          output: redact((this.job!.output + text).slice(-24000)),
        });
      if (this.options.install)
        await this.options.install(staging, metadata.version, signal, output);
      else
        await installCodexPackages(staging, metadata.version, signal, output);
      signal.throwIfAborted();
      this.update({
        phase: "Verifying installation",
        detail: "Checking the installed CLI before making it available.",
      });
      const launcher = join(
        staging,
        "node_modules",
        "@openai",
        "codex",
        "bin",
        "codex.js",
      );
      if (!regularFile(launcher))
        throw new Error(
          "The package did not contain the expected Codex launcher.",
        );
      const version = this.options.verify
        ? await this.options.verify(launcher)
        : await runProcess(
            process.execPath,
            [launcher, "--version"],
            { ...process.env, NODE_OPTIONS: "" },
            signal,
            () => {},
            10000,
          );
      if (
        !new RegExp(
          "\\b" + metadata.version.replaceAll(".", "\\.") + "\\b",
        ).test(version)
      )
        throw new Error(
          "The installed CLI did not report the requested version.",
        );
      signal.throwIfAborted();
      const native = join(
        staging,
        "node_modules",
        "@openai",
        `codex-win32-${process.arch}`,
        "vendor",
        `${process.arch === "arm64" ? "aarch64" : "x86_64"}-pc-windows-msvc`,
      );
      if (
        !["codex", "bin"].some((folder) =>
          regularFile(join(native, folder, "codex.exe")),
        )
      )
        throw new Error(
          "The package did not contain the expected native Codex executable.",
        );
      const directory = metadata.version + "-" + this.job!.id;
      const folder = join(this.root, "codex");
      mkdirSync(folder, { recursive: true });
      renameSync(staging, join(folder, directory));
      // The pointer changes last. A failed/cancelled update cannot replace a working copy.
      atomicJSON(join(folder, "current.json"), {
        version: metadata.version,
        directory,
        installedAt: new Date().toISOString(),
      });
      if (!managedCodex(this.root))
        throw new Error("The private installation could not be activated.");
      this.update({
        state: "ready",
        phase: "Ready",
        detail:
          "Codex is installed. Open an agent and sign in with your own account when prompted.",
      });
    } catch (error: any) {
      this.update({
        state: signal.aborted ? "cancelled" : "failed",
        phase: signal.aborted ? "Cancelled" : "Installation failed",
        detail: signal.aborted
          ? "Installation stopped. Existing installations are retained."
          : redact(error.message || String(error)),
      });
    } finally {
      clearTimeout(timeout);
    }
  }
}

function runProcess(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  output: (s: string) => void,
  ms = 5 * 60 * 1000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = "",
      child: ChildProcess;
    try {
      child = spawn(command, args, {
        cwd: process.cwd(),
        env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        signal,
      });
    } catch (e) {
      reject(e);
      return;
    }
    const timer = setTimeout(() => child.kill(), ms);
    const receive = (data: Buffer) => {
      const chunk = data.toString("utf8");
      text = (text + chunk).slice(-24000);
      output(chunk);
    };
    child.stdout?.on("data", receive);
    child.stderr?.on("data", receive);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      code === 0
        ? resolve(text)
        : reject(
            new Error(
              "The installer exited with code " +
                code +
                ". " +
                redact(text.slice(-1500)),
            ),
          );
    });
  });
}
