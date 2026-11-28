import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  existsSync,
  readFileSync,
  mkdirSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import type { TestRun, TestScript } from "../src/types";
import { atomicJSON, readJSON } from "./common";
import { windowsProcess } from "./process-identity";

// Only a script the project itself declares can ever reach the shell, so the
// name is matched against package.json rather than sanitized and trusted.
const scriptName = /^[A-Za-z0-9:._-]{1,80}$/;
const maxOutput = 300_000;
const maxRuns = 20;

const active = new Set<ChildProcess>();

/** A run outliving the service is an orphaned shell, so exit cleans up. */
process.on("exit", () => {
  for (const child of active) killTree(child);
});

function killTree(child: ChildProcess) {
  if (!child.pid) return;
  try {
    if (process.platform === "win32")
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    else process.kill(-child.pid, "SIGKILL");
  } catch {}
}

/** Windows needs the command shell to resolve the npm/pnpm/yarn shims. */
function shellFor(command: string) {
  return process.platform === "win32"
    ? {
        file: process.env.ComSpec || "cmd.exe",
        args: ["/d", "/s", "/c", command],
      }
    : { file: "/bin/sh", args: ["-c", command] };
}

export function packageManager(root: string): TestScript["manager"] {
  if (existsSync(join(root, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(root, "yarn.lock"))) return "yarn";
  if (existsSync(join(root, "bun.lockb")) || existsSync(join(root, "bun.lock")))
    return "bun";
  return "npm";
}

export function testScripts(root: string): TestScript[] {
  let pkg: any;
  try {
    pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  } catch {
    return [];
  }
  const scripts = pkg?.scripts;
  if (!scripts || typeof scripts !== "object") return [];
  const manager = packageManager(root);
  return Object.keys(scripts)
    .filter((name) => scriptName.test(name))
    .map((name) => ({ name, manager, command: `${manager} run ${name}` }));
}

export class TestRunner {
  private runs = new Map<string, TestRun>();
  private children = new Map<string, ChildProcess>();
  private ticks = new Map<string, ReturnType<typeof setTimeout>>();
  private opened = new Set<string>();
  private root?: string;
  constructor(
    private updated: (run: TestRun) => void = () => {},
    dataDir?: string,
  ) {
    if (!dataDir) return;
    this.root = join(dataDir, "test-runs");
    mkdirSync(this.root, { recursive: true });
    for (const name of readdirSync(this.root)) {
      if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
      const run = readJSON(join(this.root, name)) as TestRun;
      if (
        !run ||
        run.id + ".json" !== name ||
        typeof run.projectId !== "string" ||
        typeof run.output !== "string"
      )
        continue;
      if (run.state === "running") {
        const process = run.pid ? windowsProcess(run.pid) : undefined;
        if (
          process &&
          resolve(process.path).toLowerCase() ===
            resolve(
              globalThis.process.env.ComSpec || "cmd.exe",
            ).toLowerCase() &&
          process.command.includes(run.command) &&
          Math.abs(Date.parse(process.created) - Date.parse(run.startedAt)) <
            10000
        )
          killTree({ pid: run.pid } as ChildProcess);
        run.state = "error";
        run.error =
          "The service restarted during this run. Output below is the last saved tail; rerun the script to verify its result.";
        run.finishedAt = new Date().toISOString();
      }
      this.runs.set(run.id, run);
      this.save(run);
    }
    for (const project of new Set(
      [...this.runs.values()].map((r) => r.projectId),
    ))
      this.prune(project);
  }
  private save(run: TestRun) {
    if (this.root)
      try {
        atomicJSON(join(this.root, run.id + ".json"), run);
      } catch (e: any) {
        run.error = "Could not save test history: " + e.message;
      }
  }
  private changed(run: TestRun, immediate = false) {
    if (immediate) {
      const timer = this.ticks.get(run.id);
      if (timer) clearTimeout(timer);
      this.ticks.delete(run.id);
      this.save(run);
      this.updated({ ...run, output: "" });
    } else if (!this.ticks.has(run.id)) {
      const timer = setTimeout(() => {
        this.ticks.delete(run.id);
        this.save(run);
        this.updated({ ...run, output: "" });
      }, 250);
      timer.unref();
      this.ticks.set(run.id, timer);
    }
  }
  clear(projectId: string, id?: string) {
    for (const [key, run] of this.runs)
      if (
        run.projectId === projectId &&
        (!id || id === key) &&
        run.state !== "running"
      ) {
        this.runs.delete(key);
        if (this.root) rmSync(join(this.root, key + ".json"), { force: true });
      }
  }
  onOpen(projectId: string, root: string, script: string, requestId: string) {
    if (this.opened.has(requestId)) return;
    this.opened.add(requestId);
    if (this.opened.size > 1000)
      this.opened.delete(this.opened.values().next().value!);
    if (
      [...this.runs.values()].some(
        (r) => r.projectId === projectId && r.state === "running",
      )
    )
      return;
    return this.start(projectId, root, script);
  }

  scripts(root: string) {
    return testScripts(root);
  }

  /** Recent runs without their output, because a list of them is a UI strip. */
  list(projectId?: string): TestRun[] {
    return [...this.runs.values()]
      .filter((run) => !projectId || run.projectId === projectId)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .map((run) => ({ ...run, output: "" }));
  }

  get(runId: string): TestRun | undefined {
    const run = this.runs.get(runId);
    // A tail we expose to a client must be in the recovery checkpoint first.
    if (run) this.save(run);
    return run ? { ...run } : undefined;
  }

  start(projectId: string, root: string, script: string): TestRun {
    const scripts = testScripts(root);
    const found = scripts.find((s) => s.name === script);
    if (!found)
      throw Object.assign(
        new Error(
          scripts.length
            ? `This project has no "${script}" script. Available: ${scripts
                .map((s) => s.name)
                .join(", ")}`
            : "This project has no package.json scripts to run.",
        ),
        { status: 400 },
      );
    if (
      [...this.runs.values()].some(
        (run) => run.projectId === projectId && run.state === "running",
      )
    )
      throw new Error(
        "A test run is already going in this project. Stop it first.",
      );
    const run: TestRun = {
      id: randomUUID(),
      projectId,
      script: found.name,
      command: found.command,
      state: "running",
      startedAt: new Date().toISOString(),
      output: "",
      truncated: false,
    };
    this.runs.set(run.id, run);
    this.changed(run, true);
    const shell = shellFor(found.command);
    let child: ChildProcess;
    try {
      child = spawn(shell.file, shell.args, {
        cwd: root,
        windowsHide: true,
        detached: process.platform !== "win32",
        // CI keeps watch-mode runners from waiting forever on a missing TTY.
        env: { ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" },
      });
    } catch (e: any) {
      run.state = "error";
      run.error = e.message;
      run.finishedAt = new Date().toISOString();
      this.prune(projectId);
      this.changed(run, true);
      return run;
    }
    if (child.pid) run.pid = child.pid;
    this.save(run);
    this.children.set(run.id, child);
    active.add(child);
    const append = (text: string) => {
      run.output += text;
      const bytes = Buffer.from(run.output, "utf8");
      if (bytes.length > maxOutput) {
        let offset = bytes.length - maxOutput;
        while ((bytes[offset] & 0xc0) === 0x80) offset++;
        run.output = bytes.subarray(offset).toString("utf8");
        run.truncated = true;
      }
      const lines = run.output.split("\n");
      if (lines.length > 4000) {
        run.output = lines.slice(-4000).join("\n");
        run.truncated = true;
      }
      this.changed(run);
    };
    const out = new StringDecoder("utf8"),
      err = new StringDecoder("utf8");
    child.stdout?.on("data", (b) => append(out.write(b)));
    child.stderr?.on("data", (b) => append(err.write(b)));
    child.on("error", (e) => {
      run.error = e.message;
      this.finish(run, "error", undefined);
    });
    child.on("close", (code) => {
      append(out.end() + err.end());
      // A stopped run keeps its own label even though the kill closed it.
      this.finish(
        run,
        run.state === "stopped" ? "stopped" : code === 0 ? "passed" : "failed",
        code ?? undefined,
      );
    });
    return { ...run };
  }

  stop(runId: string): TestRun {
    const run = this.runs.get(runId);
    if (!run) throw new Error("Unknown test run");
    const child = this.children.get(runId);
    if (!child || run.state !== "running") return { ...run };
    run.state = "stopped";
    this.changed(run, true);
    killTree(child);
    return { ...run };
  }

  dispose() {
    for (const timer of this.ticks.values()) clearTimeout(timer);
    this.ticks.clear();
    for (const [id, child] of this.children) {
      active.delete(child);
      const run = this.runs.get(id);
      if (run?.state === "running") {
        run.state = "stopped";
        run.finishedAt = new Date().toISOString();
        this.save(run);
      }
      killTree(child);
    }
    this.children.clear();
  }

  private finish(
    run: TestRun,
    state: TestRun["state"],
    code: number | undefined,
  ) {
    if (
      run.state === "passed" ||
      run.state === "failed" ||
      run.state === "error"
    )
      return;
    const child = this.children.get(run.id);
    if (child) active.delete(child);
    this.children.delete(run.id);
    run.state = state;
    run.exitCode = code;
    run.finishedAt = new Date().toISOString();
    if (run.truncated)
      run.output =
        "[earlier output was dropped: keeping the last 300 KB / 4,000 lines]\n" +
        run.output;
    this.prune(run.projectId);
    this.changed(run, true);
  }

  private prune(projectId: string) {
    const runs = [...this.runs.values()]
      .filter((run) => run.projectId === projectId)
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    while (runs.length > maxRuns) {
      const old = runs.shift()!;
      if (old.state === "running") continue;
      this.runs.delete(old.id);
      if (this.root) rmSync(join(this.root, old.id + ".json"), { force: true });
    }
  }
}
