import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  ListChecks,
  RefreshCw,
  Search,
  Send,
} from "lucide-react";
import { rpc } from "./api";
import type { Diagnostic, Project, ProjectDiagnostics } from "./types";
import SymbolsPane from "./SymbolsPane";

/**
 * What the project's language servers report. The service owns the servers and
 * watches the files; this pane only asks what the problems are right now.
 */
export default function DiagnosticsPane({
  project,
  active,
  notify,
  handoff,
}: {
  project: Project;
  active: boolean;
  notify: (text: string) => void;
  handoff: (text: string, source: string) => void;
}) {
  const [data, setData] = useState<ProjectDiagnostics | null>(null),
    [error, setError] = useState(""),
    [q, setQ] = useState(""),
    [selected, setSelected] = useState(""),
    [busy, setBusy] = useState(true);
  const [mode, setMode] = useState<"problems" | "symbols">("problems");

  async function load() {
    try {
      const next = await rpc<ProjectDiagnostics>("lsp.diagnostics", {
        projectId: project.id,
      });
      setData(next);
      setError("");
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    setData(null);
    setSelected("");
    setBusy(true);
    void load();
  }, [project.id]);
  // Diagnostics arrive from the server on their own schedule, so the pane is a
  // poll, like the test pane, rather than a stream that can fall behind.
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    const timer = setInterval(() => {
      if (!disposed) void load();
    }, 1200);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [active, project.id]);
  useEffect(() => {
    if (active) void load();
  }, [active]);

  async function restart() {
    setBusy(true);
    try {
      await rpc("lsp.restart", { projectId: project.id });
      setSelected("");
      await load();
      notify("Restarted this project's language servers");
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function copy(row: Diagnostic) {
    setSelected(key(row));
    try {
      await navigator.clipboard.writeText(
        `${row.path}:${row.line}:${row.column}`,
      );
      notify(`${row.line}:${row.column} copied`);
    } catch {
      notify(`${row.path}:${row.line}:${row.column}`);
    }
  }

  const query = q.trim().toLowerCase();
  const files = useMemo(
    () =>
      (data?.files || [])
        .map((file) => ({
          ...file,
          diagnostics: query
            ? file.diagnostics.filter(
                (row) =>
                  row.message.toLowerCase().includes(query) ||
                  file.relative.toLowerCase().includes(query) ||
                  (row.code || "").toLowerCase().includes(query),
              )
            : file.diagnostics,
        }))
        .filter((file) => file.diagnostics.length),
    [data, query],
  );
  const status = data?.status;
  const chosen = files
    .flatMap((file) => file.diagnostics)
    .find((row) => key(row) === selected);
  const totals = data?.totals;
  return (
    <div className="diagnostics-pane">
      <div className="diag-tabs" role="tablist" aria-label="Code tools">
        {(["problems", "symbols"] as const).map((m) => (
          <button
            key={m}
            role="tab"
            aria-selected={mode === m}
            onClick={() => setMode(m)}
          >
            {m === "problems" ? "Problems" : "Symbols"}
          </button>
        ))}
      </div>
      {mode === "symbols" ? (
        <SymbolsPane project={project} notify={notify} handoff={handoff} />
      ) : (
        <>
          <div className="filter-bar">
            <ListChecks size={13} />
            <span className="diag-totals">
              {totals ? (
                <>
                  {totals.error > 0 && (
                    <span className="diag-count error">
                      {totals.error} error{totals.error === 1 ? "" : "s"}
                    </span>
                  )}
                  {totals.warning > 0 && (
                    <span className="diag-count warning">
                      {totals.warning} warning{totals.warning === 1 ? "" : "s"}
                    </span>
                  )}
                  {!totals.error && !totals.warning && (
                    <span className="diag-count clean">
                      <CheckCircle2 size={11} />{" "}
                      {status?.state === "ready"
                        ? "no problems"
                        : status?.state === "scanning"
                          ? "reading project"
                          : "checking language servers"}
                    </span>
                  )}
                </>
              ) : (
                <span>{busy ? "Reading…" : "No language server"}</span>
              )}
            </span>
            <button
              title="Restart this project's language servers"
              aria-label="Restart language servers"
              onClick={() => void restart()}
            >
              <RefreshCw size={12} />
              Restart
            </button>
          </div>
          {error && (
            <div className="log-tools test-error">
              <AlertCircle size={12} />
              <span>{error}</span>
            </div>
          )}
          {status && (
            <details className="diag-servers">
              <summary>How language tools work</summary>
              <p>
                Language servers read saved source files and report code
                problems, symbols, types and references. TermSanity shows their
                results here and exposes them to connected agents through
                project-scoped tools.
              </p>
              <p>
                TypeScript and JavaScript use the project's TypeScript server or
                the included copy. Python needs pyright-langserver; Rust needs a
                working rust-analyzer and toolchain. Expand server status below
                to see what actually started.
              </p>
              <p>
                This is a bounded summary of saved files, not a full IDE or
                proof that the whole project builds. Unsaved editor buffers,
                tests, lint tools and unsupported languages are outside this
                view.
              </p>
            </details>
          )}
          {status && (
            <details className="diag-servers">
              <summary>
                {status.servers.filter((s) => s.state === "ready").length}{" "}
                language server
                {status.servers.filter((s) => s.state === "ready").length === 1
                  ? ""
                  : "s"}{" "}
                ready ·{" "}
                {status.missing.length +
                  status.servers.filter((s) => s.state === "error").length}{" "}
                unavailable
              </summary>
              {status.servers.map((s) => (
                <div key={s.language}>
                  <strong>
                    {s.label}: {s.state}
                  </strong>{" "}
                  · {s.origin}
                  {s.state === "error" && <p>{s.detail}</p>}
                </div>
              ))}
              {status.missing.map((s) => (
                <div key={s.language}>
                  <strong>{s.label}: missing</strong>
                  <p>{s.reason}</p>
                </div>
              ))}
              <p>{status.detail}</p>
              <small>
                Summary of up to 120 files · 512 KB per file · saves refresh the
                watch set
              </small>
            </details>
          )}
          {status?.scanning && (
            <div className="diag-progress">
              Reading project… {status.scanning.done}/{status.scanning.total}
            </div>
          )}
          {status && status.state === "missing" ? (
            <div className="empty-small">
              <ListChecks size={22} />
              <strong>No language server</strong>
              <span>{status.detail}</span>
              {status.missing.map((item) => (
                <span key={item.language}>{item.reason}</span>
              ))}
            </div>
          ) : status?.state === "error" ? (
            <div className="empty-small">
              <AlertCircle size={22} />
              <strong>A language server did not start</strong>
              {status.servers.map((server) => (
                <span key={server.language}>
                  {server.label} — {server.detail}
                </span>
              ))}
              {status.missing.map((item) => (
                <span key={item.language}>{item.reason}</span>
              ))}
            </div>
          ) : (
            <>
              <div className="log-tools">
                <Search size={12} />
                <input
                  aria-label="Filter problems"
                  placeholder="Filter problems…"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                />
                {chosen && (
                  <>
                    <button
                      title="Copy this location"
                      onClick={() => void copy(chosen)}
                    >
                      <Copy size={11} />
                      {chosen.line}:{chosen.column}
                    </button>
                    <button
                      title="Hand this problem to an agent"
                      onClick={() =>
                        handoff(
                          `${chosen.path}:${chosen.line}:${chosen.column} ${chosen.severity}: ${chosen.message}${
                            chosen.code ? ` [${chosen.code}]` : ""
                          }`,
                          "Diagnostics",
                        )
                      }
                    >
                      <Send size={11} />
                      Send
                    </button>
                  </>
                )}
                {!chosen && (totals?.error || 0) > 0 && (
                  <button
                    title="Hand the errors to an agent"
                    onClick={() =>
                      handoff(
                        "Type errors in " +
                          project.name +
                          ":\n" +
                          files
                            .flatMap((file) => file.diagnostics)
                            .filter((row) => row.severity === "error")
                            .slice(0, 20)
                            .map(
                              (row) =>
                                `${row.path}:${row.line}:${row.column} ${row.message}`,
                            )
                            .join("\n"),
                        "Diagnostics",
                      )
                    }
                  >
                    <Send size={11} />
                    Send errors
                  </button>
                )}
              </div>
              <div className="diag-list">
                {files.map((file) => (
                  <div key={file.path}>
                    <div className="diag-file">
                      <span>{file.relative}</span>
                      <span>
                        {file.diagnostics.filter((r) => r.severity === "error")
                          .length > 0 &&
                          `${file.diagnostics.filter((r) => r.severity === "error").length} error(s)`}
                      </span>
                    </div>
                    {file.diagnostics.map((row) => (
                      <button
                        key={key(row)}
                        className={
                          "diag-row " +
                          row.severity +
                          (selected === key(row) ? " selected" : "")
                        }
                        title={`${row.path}:${row.line}:${row.column} — ${row.message}`}
                        onClick={() => void copy(row)}
                      >
                        <span className="sev" />
                        <span className="where">
                          {row.line}:{row.column}
                        </span>
                        <span className="msg">{row.message}</span>
                        {row.code && <span className="code">{row.code}</span>}
                      </button>
                    ))}
                  </div>
                ))}
                {!files.length && (
                  <div className="empty-small">
                    <CheckCircle2 size={22} />
                    <strong>
                      {query
                        ? "No matching problems"
                        : status?.state === "ready"
                          ? "No problems reported"
                          : status?.state === "scanning"
                            ? "Reading project"
                            : "Waiting for a language server"}
                    </strong>
                    <span>
                      {status?.detail ||
                        "Open this pane again once the project has a language server."}
                    </span>
                  </div>
                )}
              </div>
              {data?.truncated && (
                <div className="diag-progress">
                  Only the first {files.length} files are listed. Narrow the
                  filter.
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

function key(row: Diagnostic) {
  return `${row.path}:${row.line}:${row.column}:${row.message}`;
}
