import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  watch,
  type FSWatcher,
} from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  detectServers,
  spawnParts,
  type Detected,
  type ServerSpec,
} from "./lsp-servers";
import type {
  Diagnostic,
  DiagnosticFile,
  LspServerInfo,
  LspStatus,
  ProjectDiagnostics,
} from "../src/types";
import { projectFile } from "./project-files";
import type { CodeLocation, CodeSymbol, CodeHover } from "../src/types";

/**
 * A Problems pane is a summary, not an index: opening a whole repository in a
 * language server would cost more than it answers, so the scan stops early and
 * files saved afterwards are added one at a time.
 */
const maxFiles = 120;
const maxFileBytes = 512 * 1024;
const maxDiagnosticsPerFile = 100;
const maxFilesReported = 300;
const skippedDirs = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "target",
  "runtime",
  ".next",
  "out",
  "coverage",
  ".venv",
  "venv",
  "__pycache__",
  ".cache",
  ".turbo",
  ".test-data",
  "vendor",
]);

const languageIds: Record<string, string> = {
  ".ts": "typescript",
  ".tsx": "typescriptreact",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascriptreact",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".rs": "rust",
};

function uriToPath(uri: string) {
  try {
    return fileURLToPath(uri);
  } catch {
    return "";
  }
}

function readText(file: string) {
  try {
    if (statSync(file).size > maxFileBytes) return null;
    const text = readFileSync(file, "utf8");
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}

function severityName(value: number | undefined): Diagnostic["severity"] {
  if (value === 1) return "error";
  if (value === 2) return "warning";
  if (value === 3) return "info";
  return "hint";
}

function killTree(child: ChildProcess) {
  if (!child.pid) return;
  try {
    if (process.platform === "win32")
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    else child.kill("SIGKILL");
  } catch {}
}

/**
 * Two framings, one pipe: LSP sends `Content-Length` headers, tsserver sends
 * newline-delimited JSON. Being tolerant of both means one reader for both
 * kinds of server instead of two clients that drift apart.
 */
class Rpc {
  private seq = 0;
  private buffer = Buffer.alloc(0);
  private pending = new Map<
    number,
    { ok: (value: any) => void; fail: (error: Error) => void; timer: any }
  >();
  private closed = "";

  constructor(
    private child: ChildProcess,
    private protocol: "lsp" | "tsserver",
    private handle: (name: string, payload: any) => void,
  ) {
    child.stdout?.on("data", (chunk: Buffer) => this.read(chunk));
    child.stdin?.on("error", (error) => this.failAll(error.message));
    child.on("exit", (code) =>
      this.failAll(
        `The language server exited${code === undefined ? "" : ` (${code})`}.`,
      ),
    );
    child.on("error", (error) => this.failAll(error.message));
  }

  private read(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (this.buffer.length > 16 * 1024 * 1024) {
      this.failAll("Language server response exceeded 16 MB");
      this.buffer = Buffer.alloc(0);
      return;
    }
    for (;;) {
      const head = this.buffer
        .subarray(0, Math.min(this.buffer.length, 32))
        .toString("latin1");
      if (/^content-length:/i.test(head)) {
        const separator = this.buffer.indexOf("\r\n\r\n");
        if (separator < 0) {
          // Keep partial headers intact, including a CRLF split across reads.
          return;
        }
        const header = this.buffer.subarray(0, separator).toString("latin1");
        const length = Number(/content-length:\s*(\d+)/i.exec(header)?.[1]);
        if (!Number.isFinite(length)) {
          this.buffer = this.buffer.subarray(separator + 4);
          continue;
        }
        if (this.buffer.length < separator + 4 + length) return;
        const body = this.buffer
          .subarray(separator + 4, separator + 4 + length)
          .toString("utf8");
        this.buffer = this.buffer.subarray(separator + 4 + length);
        this.message(body);
        continue;
      }
      const newline = this.buffer.indexOf("\n");
      if (newline < 0) return;
      const line = this.buffer.subarray(0, newline).toString("utf8").trim();
      this.buffer = this.buffer.subarray(newline + 1);
      if (line) this.message(line);
    }
  }

  private message(raw: string) {
    let message: any;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (this.protocol === "tsserver") {
      if (message.type === "response") {
        const pending = this.pending.get(message.request_seq);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pending.delete(message.request_seq);
        if (message.success) pending.ok(message.body);
        else
          pending.fail(
            new Error(
              String(message.message || "The language server refused."),
            ),
          );
        return;
      }
      if (message.type === "event") this.handle(message.event, message.body);
      return;
    }
    if (message.id !== undefined && message.method) {
      // Server-initiated request: answer null rather than leave it hanging.
      this.write({ jsonrpc: "2.0", id: message.id, result: null });
      return;
    }
    if (message.id !== undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.error)
        pending.fail(
          new Error(
            String(message.error.message || "The language server refused."),
          ),
        );
      else pending.ok(message.result);
      return;
    }
    if (typeof message.method === "string")
      this.handle(message.method, message.params);
  }

  private write(value: any) {
    const stdin = this.child.stdin;
    if (!stdin || stdin.destroyed) return;
    if (this.protocol === "lsp") {
      const body = JSON.stringify(value);
      stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    } else stdin.write(JSON.stringify(value) + "\n");
  }

  call(method: string, params: any, timeoutMs = 15000): Promise<any> {
    if (this.closed)
      return Promise.reject(new Error(this.closed || "Not running."));
    const seq = ++this.seq;
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        this.pending.delete(seq);
        fail(
          new Error(`${method} did not answer within ${timeoutMs / 1000}s.`),
        );
      }, timeoutMs);
      (timer as any).unref?.();
      this.pending.set(seq, { ok, fail, timer });
      this.write(
        this.protocol === "tsserver"
          ? { seq, type: "request", command: method, arguments: params }
          : { jsonrpc: "2.0", id: seq, method, params },
      );
    });
  }

  notify(method: string, params: any) {
    if (this.protocol === "tsserver") return;
    this.write({ jsonrpc: "2.0", method, params });
  }

  private failAll(message: string) {
    this.closed = message;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.fail(new Error(message));
    }
    this.pending.clear();
  }

  get dead() {
    return this.closed;
  }
}

/** One language server for one project, plus whatever it has reported. */
class LanguageServer {
  state: "starting" | "ready" | "error" = "starting";
  detail = "Starting";
  diagnostics = new Map<string, Diagnostic[]>();
  private rpc?: Rpc;
  private child?: ChildProcess;
  private versions = new Map<string, number>();
  private stderr = "";
  private disposed = false;
  private capabilities: any = {};

  constructor(
    readonly spec: ServerSpec,
    private root: string,
    private changed: (file: string) => void,
  ) {}

  async start() {
    const parts = spawnParts(this.spec);
    const child = spawn(parts.file, parts.args, {
      cwd: this.root,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      detached: false,
    });
    this.child = child;
    child.on("error", (error) => {
      this.state = "error";
      this.detail = error.message;
    });
    child.stderr?.on("data", (chunk) => {
      this.stderr = (this.stderr + chunk.toString("utf8")).slice(-2000);
    });
    // tsserver has no handshake, so a dead process would look ready until the
    // first request timed out. `status` is its cheapest real round trip.
    child.on("exit", (code) => {
      if (this.disposed || this.state === "error") return;
      this.state = "error";
      this.detail = (
        this.stderr.trim() ||
        `The language server exited (${code ?? "signal"}).`
      ).slice(0, 400);
    });
    this.rpc = new Rpc(child, this.spec.protocol, (name, payload) =>
      this.receive(name, payload),
    );
    try {
      if (this.spec.protocol === "tsserver")
        await this.rpc.call("status", {}, 20000);
      else {
        const initialized = await this.rpc.call(
          "initialize",
          {
            processId: process.pid,
            clientInfo: { name: "TermSanity", version: "1" },
            rootUri: pathToFileURL(this.root).href,
            rootPath: this.root,
            workspaceFolders: [
              { uri: pathToFileURL(this.root).href, name: "workspace" },
            ],
            capabilities: {
              workspace: { workspaceFolders: true, configuration: false },
              textDocument: {
                synchronization: { dynamicRegistration: false },
                publishDiagnostics: { relatedInformation: false },
                hover: { contentFormat: ["plaintext", "markdown"] },
                definition: { linkSupport: false },
              },
            },
          },
          30000,
        );
        this.capabilities = initialized?.capabilities || {};
        this.rpc.notify("initialized", {});
      }
      this.state = "ready";
      this.detail = `${this.spec.label} language server ready`;
    } catch (error: any) {
      this.state = "error";
      this.detail = (
        this.stderr.trim() ||
        error.message ||
        "Did not start"
      ).slice(0, 400);
    }
  }

  private receive(name: string, payload: any) {
    if (name === "textDocument/publishDiagnostics") {
      const file = uriToPath(String(payload?.uri || ""));
      if (!file) return;
      const rows: Diagnostic[] = (payload.diagnostics || []).map(
        (row: any) => ({
          path: file,
          line: Number(row.range?.start?.line ?? 0) + 1,
          column: Number(row.range?.start?.character ?? 0) + 1,
          severity: severityName(row.severity),
          message: String(row.message || "").slice(0, 1000),
          source: row.source
            ? String(row.source).slice(0, 40)
            : this.spec.label,
          code:
            row.code === undefined || row.code === null
              ? undefined
              : String(row.code).slice(0, 40),
        }),
      );
      this.remember(file, rows);
    }
  }

  private remember(file: string, rows: Diagnostic[]) {
    const unique = rows.filter(
      (row, index) =>
        rows.findIndex(
          (other) =>
            other.line === row.line &&
            other.column === row.column &&
            other.message === row.message,
        ) === index,
    );
    this.diagnostics.set(file, unique.slice(0, maxDiagnosticsPerFile));
    this.changed(file);
  }

  async openFile(file: string, text: string) {
    if (this.spec.protocol === "tsserver") {
      await this.rpc!.call(
        "open",
        { file, fileContent: text, projectRootPath: this.root },
        30000,
      );
      this.versions.set(file, 1);
      await this.diagnose(file);
      return;
    }
    const version = (this.versions.get(file) || 0) + 1;
    this.versions.set(file, version);
    this.rpc!.notify("textDocument/didOpen", {
      textDocument: {
        uri: pathToFileURL(file).href,
        languageId: languageIds[extname(file).toLowerCase()] || "plaintext",
        version,
        text,
      },
    });
  }

  async changeFile(file: string, text: string) {
    if (this.spec.protocol === "tsserver") {
      // tsserver edits documents line by line; a save is one whole-file change,
      // and re-opening is the only edit it always accepts.
      await this.rpc!.call("close", { file }, 15000).catch(() => undefined);
      await this.rpc!.call(
        "open",
        { file, fileContent: text, projectRootPath: this.root },
        30000,
      );
      this.versions.set(file, (this.versions.get(file) || 0) + 1);
      await this.diagnose(file);
      return;
    }
    const version = (this.versions.get(file) || 0) + 1;
    this.versions.set(file, version);
    this.rpc!.notify("textDocument/didChange", {
      textDocument: { uri: pathToFileURL(file).href, version },
      contentChanges: [{ text }],
    });
  }

  async closeFile(file: string) {
    this.versions.delete(file);
    this.diagnostics.delete(file);
    this.changed(file);
    try {
      if (this.spec.protocol === "tsserver")
        await this.rpc!.call("close", { file }, 10000);
      else
        this.rpc!.notify("textDocument/didClose", {
          textDocument: { uri: pathToFileURL(file).href },
        });
    } catch {}
  }

  private async diagnose(file: string) {
    let syntax: any;
    let semantic: any;
    try {
      [syntax, semantic] = await Promise.all([
        this.rpc!.call("syntacticDiagnosticsSync", { file }, 30000),
        this.rpc!.call("semanticDiagnosticsSync", { file }, 60000),
      ]);
    } catch (error: any) {
      this.detail = String(error.message || error).slice(0, 400);
      if (this.rpc!.dead) this.state = "error";
      throw error;
    }
    const rows: Diagnostic[] = [];
    for (const item of [
      ...(Array.isArray(syntax) ? syntax : []),
      ...(Array.isArray(semantic) ? semantic : []),
    ]) {
      const line = Number(item?.start?.line || 0);
      const column = Number(item?.start?.offset || 0);
      if (!line) continue;
      rows.push({
        path: file,
        line,
        column,
        severity:
          item.category === "error"
            ? "error"
            : item.category === "warning"
              ? "warning"
              : item.category === "suggestion"
                ? "hint"
                : "info",
        message: String(item.text || "").slice(0, 1000),
        source: "TypeScript",
        code: item.code ? `ts(${item.code})` : undefined,
      });
    }
    this.remember(file, rows);
  }
  async navigate(
    method: "definition" | "references" | "hover" | "symbols",
    file: string,
    line = 1,
    column = 1,
  ): Promise<any> {
    if (this.state !== "ready") throw new Error(this.detail);
    const location = (path: string, start: any, end: any): CodeLocation => ({
      path: resolve(path),
      line: Math.max(1, Number(start?.line) || 1),
      column: Math.max(1, Number(start?.offset) || 1),
      endLine: Math.max(1, Number(end?.line) || 1),
      endColumn: Math.max(1, Number(end?.offset) || 1),
    });
    if (this.spec.protocol === "tsserver") {
      const value = await this.rpc!.call(
        {
          definition: "definition",
          references: "references",
          hover: "quickinfo",
          symbols: "navtree",
        }[method],
        { file, line, offset: column },
      );
      if (method === "hover")
        return value
          ? {
              ...location(file, value.start, value.end),
              text: [value.displayString, value.documentation]
                .filter(Boolean)
                .join("\n\n"),
            }
          : null;
      if (method === "symbols") {
        const visit = (item: any): CodeSymbol => ({
          ...location(
            file,
            (item.nameSpan || item.spans?.[0])?.start,
            (item.nameSpan || item.spans?.[0])?.end,
          ),
          name: String(item.text || ""),
          kind: String(item.kind || ""),
          children: (item.childItems || []).map(visit),
        });
        return (value?.childItems || []).map(visit);
      }
      return (
        method === "references"
          ? value?.refs || []
          : Array.isArray(value)
            ? value
            : value
              ? [value]
              : []
      )
        .slice(0, 500)
        .map((v: any) => location(v.file, v.start, v.end));
    }
    const capability = {
      definition: "definitionProvider",
      references: "referencesProvider",
      hover: "hoverProvider",
      symbols: "documentSymbolProvider",
    }[method];
    if (!this.capabilities[capability])
      throw new Error(
        `${this.spec.label} does not advertise ${method} support`,
      );
    const value = await this.rpc!.call(
      {
        definition: "textDocument/definition",
        references: "textDocument/references",
        hover: "textDocument/hover",
        symbols: "textDocument/documentSymbol",
      }[method],
      {
        textDocument: { uri: pathToFileURL(file).href },
        ...(method === "symbols"
          ? {}
          : { position: { line: line - 1, character: column - 1 } }),
        ...(method === "references"
          ? { context: { includeDeclaration: true } }
          : {}),
      },
    );
    const loc = (uri: string, range: any): CodeLocation => ({
      path: uriToPath(uri),
      line: (range?.start?.line || 0) + 1,
      column: (range?.start?.character || 0) + 1,
      endLine: (range?.end?.line || 0) + 1,
      endColumn: (range?.end?.character || 0) + 1,
    });
    if (method === "hover") {
      const content = (x: any): string =>
        Array.isArray(x)
          ? x.map(content).join("\n\n")
          : typeof x === "string"
            ? x
            : String(x?.value || "");
      return value
        ? {
            ...loc(pathToFileURL(file).href, value.range),
            text: content(value.contents).slice(0, 20000),
          }
        : null;
    }
    if (method === "symbols") {
      const visit = (v: any): CodeSymbol => ({
        ...loc(
          v.location?.uri || pathToFileURL(file).href,
          v.selectionRange || v.location?.range || v.range,
        ),
        name: String(v.name || ""),
        kind: String(v.kind || ""),
        children: (v.children || []).map(visit),
      });
      return (value || []).slice(0, 500).map(visit);
    }
    return (Array.isArray(value) ? value : value ? [value] : [])
      .slice(0, 500)
      .map((v: any) =>
        loc(
          v.targetUri || v.uri,
          v.targetSelectionRange || v.targetRange || v.range,
        ),
      )
      .filter((v: CodeLocation) => v.path);
  }

  dispose() {
    this.disposed = true;
    if (this.child) killTree(this.child);
    this.child = undefined;
  }
}

type ProjectState = {
  ready?: Promise<void>;
  watchError?: string;
  fileErrors: Map<string, string>;
  work: Map<string, Promise<void>>;
  root: string;
  servers: Map<string, LanguageServer>;
  missing: LspStatus["missing"];
  tracked: Set<string>;
  timers: Map<string, any>;
  watcher?: FSWatcher;
  state: LspStatus["state"];
  detail: string;
  scannedAt?: string;
  scanning?: { done: number; total: number };
  disposed: boolean;
};

/**
 * Diagnostics per project. Servers start the first time a project asks for
 * them, so opening the workspace never spawns one it will not use.
 */
export class LspService {
  private projects = new Map<string, ProjectState>();

  constructor(
    private options: {
      appRoots?: () => string[];
      detect?: (root: string) => Detected;
      report?: (projectId: string, type: string, text: string) => void;
    } = {},
  ) {}

  status(projectId: string, root: string): LspStatus {
    const state = this.ensure(projectId, root);
    return this.describe(state);
  }

  diagnostics(
    projectId: string,
    root: string,
    path?: string,
  ): ProjectDiagnostics {
    const state = this.ensure(projectId, root);
    const wanted = path ? projectFile(state.root, path) : "";
    const files: DiagnosticFile[] = [];
    const totals = { error: 0, warning: 0, info: 0, hint: 0 };
    let truncated = false;
    for (const server of state.servers.values())
      for (const [file, rows] of server.diagnostics) {
        if (!rows.length) continue;
        if (wanted && resolve(file) !== wanted) continue;
        for (const row of rows) totals[row.severity]++;
        if (files.length >= maxFilesReported) {
          truncated = true;
          continue;
        }
        files.push({
          path: file,
          relative: relative(state.root, file).split(sep).join("/"),
          diagnostics: rows,
        });
      }
    const weight = (file: DiagnosticFile) =>
      (file.diagnostics.filter((row) => row.severity === "error").length
        ? 10000
        : 0) + file.diagnostics.length;
    files.sort(
      (a, b) => weight(b) - weight(a) || a.relative.localeCompare(b.relative),
    );
    return { status: this.describe(state), files, totals, truncated };
  }
  async navigation(
    projectId: string,
    root: string,
    method: "definition" | "references" | "hover" | "symbols",
    path: string,
    line = 1,
    column = 1,
  ) {
    const file = projectFile(root, path),
      state = this.ensure(projectId, root);
    await state.ready;
    if (state.disposed)
      throw new Error("The language server was restarted; retry this request");
    const server = this.serverFor(state, file);
    if (!server)
      throw new Error(
        `No ready language server supports this file. ${this.describe(state).detail}`,
      );
    await this.reconcile(state, file);
    if (!state.tracked.has(file))
      throw new Error("This file could not be read (limit 512 KB)");
    const result = await server.navigate(method, file, line, column);
    return {
      status: this.describe(state),
      ...(method === "symbols"
        ? { symbols: result }
        : method === "hover"
          ? { hover: result }
          : { locations: result }),
    };
  }

  restart(projectId: string, root: string): LspStatus {
    this.drop(projectId);
    return this.status(projectId, root);
  }

  dispose() {
    for (const projectId of [...this.projects.keys()]) this.drop(projectId);
  }

  private describe(state: ProjectState): LspStatus {
    const servers: LspServerInfo[] = [...state.servers.values()].map(
      (server) => ({
        language: server.spec.language,
        label: server.spec.label,
        origin: server.spec.origin,
        state: server.state,
        detail: server.detail,
        diagnostics: [...server.diagnostics.values()].reduce(
          (total, rows) => total + rows.length,
          0,
        ),
      }),
    );
    return {
      state:
        state.state === "ready" && servers.every((s) => s.state === "error")
          ? "error"
          : state.state,
      detail: [
        state.detail,
        state.watchError,
        ...[...state.fileErrors]
          .slice(0, 3)
          .map(([f, e]) => `${relative(state.root, f)}: ${e}`),
      ]
        .filter(Boolean)
        .join(" · "),
      servers,
      missing: state.missing,
      files: state.tracked.size,
      diagnostics: servers.reduce((total, s) => total + s.diagnostics, 0),
      scannedAt: state.scannedAt,
      scanning: state.scanning,
    };
  }

  private ensure(projectId: string, root: string): ProjectState {
    const existing = this.projects.get(projectId);
    if (existing && existing.root === root) return existing;
    if (existing) this.drop(projectId);
    const state: ProjectState = {
      root,
      servers: new Map(),
      missing: [],
      tracked: new Set(),
      timers: new Map(),
      state: "starting",
      detail: "Looking for a language server",
      disposed: false,
      fileErrors: new Map(),
      work: new Map(),
    };
    this.projects.set(projectId, state);
    state.ready = this.bootstrap(projectId, state).catch((e: any) => {
      state.state = "error";
      state.detail = e.message;
      this.options.report?.(projectId, "lsp.error", e.message);
    });
    return state;
  }

  private async bootstrap(projectId: string, state: ProjectState) {
    const detected = this.options.detect
      ? this.options.detect(state.root)
      : detectServers(state.root, this.options.appRoots?.() || []);
    state.missing = detected.missing;
    if (!detected.servers.length) {
      state.state = "missing";
      state.detail = "No language server is available for this project.";
      return;
    }
    this.watch(state);
    for (const spec of detected.servers) {
      if (state.disposed) return;
      const server = new LanguageServer(spec, state.root, () => undefined);
      state.servers.set(spec.language, server);
      await server.start();
      if (server.state === "error")
        this.options.report?.(
          projectId,
          "lsp.error",
          `${spec.label} language server could not start: ${server.detail}`,
        );
    }
    if (state.disposed) return;
    const ready = [...state.servers.values()].filter(
      (server) => server.state === "ready",
    );
    if (!ready.length) {
      state.state = "error";
      state.detail = "No language server started.";
      return;
    }
    state.state = "scanning";
    state.detail = "Reading the project";
    await this.scan(state);
    if (state.disposed) return;
    state.state = "ready";
    state.detail = `Watching ${state.tracked.size} file${state.tracked.size === 1 ? "" : "s"}`;
    const total = [...state.servers.values()].reduce(
      (count, server) =>
        count +
        [...server.diagnostics.values()].reduce(
          (n, rows) => n + rows.length,
          0,
        ),
      0,
    );
    this.options.report?.(
      projectId,
      "lsp.ready",
      `${ready.map((server) => server.spec.label).join(", ")} ready · ${state.tracked.size} files · ${total} problems`,
    );
  }

  private watch(state: ProjectState) {
    try {
      const watcher = watch(
        state.root,
        { recursive: true, persistent: false },
        (_event, name) => {
          if (!name) return;
          const file = resolve(state.root, String(name));
          if (
            relative(state.root, file)
              .split(/[\\/]/)
              .some((part) => skippedDirs.has(part))
          )
            return;
          const timer = state.timers.get(file);
          if (timer) clearTimeout(timer);
          const next = setTimeout(() => {
            state.timers.delete(file);
            void this.reconcile(state, file);
          }, 250);
          (next as any).unref?.();
          state.timers.set(file, next);
        },
      );
      watcher.on("error", (e) => {
        state.watchError = "File watching stopped: " + e.message;
      });
      state.watcher = watcher;
    } catch (error: any) {
      state.watchError = "This project could not be watched: " + error.message;
    }
  }

  private serverFor(
    state: ProjectState,
    file: string,
  ): LanguageServer | undefined {
    const extension = extname(file).toLowerCase();
    for (const server of state.servers.values())
      if (
        server.state === "ready" &&
        server.spec.extensions.includes(extension) &&
        !file.endsWith(".d.ts") &&
        !file.endsWith(".min.js")
      )
        return server;
    return undefined;
  }

  private reconcile(state: ProjectState, file: string): Promise<void> {
    const task = (state.work.get(file) || Promise.resolve()).then(() =>
      this.reconcileFile(state, file),
    );
    state.work.set(file, task);
    return task.finally(() => {
      if (state.work.get(file) === task) state.work.delete(file);
    });
  }
  private async reconcileFile(state: ProjectState, file: string) {
    if (state.disposed) return;
    const parts = relative(state.root, file).split(/[\\/]/);
    if (parts.some((part) => skippedDirs.has(part))) return;
    const server = this.serverFor(state, file);
    try {
      if (!existsSync(file)) {
        for (const candidate of state.servers.values())
          if (candidate.diagnostics.has(file)) await candidate.closeFile(file);
        state.tracked.delete(file);
        state.fileErrors.delete(file);
        return;
      }
      if (!server) return;
      projectFile(state.root, file);
      if (!state.tracked.has(file)) {
        if (state.tracked.size >= maxFiles) {
          const victim =
            [...state.tracked].find(
              (f) =>
                ![...state.servers.values()].some(
                  (s) => s.diagnostics.get(f)?.length,
                ),
            ) || [...state.tracked][0];
          for (const s of state.servers.values())
            if (s.diagnostics.has(victim)) await s.closeFile(victim);
          state.tracked.delete(victim);
        }
        const text = readText(file);
        if (text === null) return;
        state.tracked.add(file);
        await server.openFile(file, text);
        state.fileErrors.delete(file);
        return;
      }
      const text = readText(file);
      if (text === null) {
        await server.closeFile(file);
        state.tracked.delete(file);
        return;
      }
      await server.changeFile(file, text);
      state.fileErrors.delete(file);
    } catch (e: any) {
      state.fileErrors.set(file, String(e.message || e));
    }
  }

  private collect(state: ProjectState): string[] {
    const files: string[] = [];
    const queue = [state.root];
    while (queue.length && files.length < maxFiles) {
      const dir = queue.shift()!;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (files.length >= maxFiles) break;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!skippedDirs.has(entry.name) && !entry.name.startsWith("."))
            queue.push(path);
          continue;
        }
        if (!entry.isFile()) continue;
        if (this.serverFor(state, path)) files.push(path);
      }
    }
    return files.filter((file) => !!this.serverFor(state, file));
  }

  private async scan(state: ProjectState) {
    const files = this.collect(state);
    state.scanning = { done: 0, total: files.length };
    const queue = [...files];
    const workers = Math.min(4, queue.length);
    await Promise.all(
      Array.from({ length: workers }, async () => {
        for (;;) {
          const file = queue.shift();
          if (!file || state.disposed) return;
          const server = this.serverFor(state, file);
          const text = server ? readText(file) : "";
          if (!server || text === null) {
            state.scanning!.done++;
            continue;
          }
          try {
            state.tracked.add(file);
            await server.openFile(file, text);
          } catch (e: any) {
            state.fileErrors.set(file, String(e.message || e));
          }
          state.scanning!.done++;
        }
      }),
    );
    if (state.disposed) return;
    state.scanning = undefined;
    state.scannedAt = new Date().toISOString();
  }

  closeProject(projectId: string) { this.drop(projectId); }
  private drop(projectId: string) {
    const state = this.projects.get(projectId);
    if (!state) return;
    state.disposed = true;
    this.projects.delete(projectId);
    state.watcher?.close();
    for (const timer of state.timers.values()) clearTimeout(timer);
    state.timers.clear();
    for (const server of state.servers.values()) server.dispose();
    state.servers.clear();
  }
}
