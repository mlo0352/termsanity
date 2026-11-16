import { useEffect, useState } from "react";
import {
  Copy,
  GitCompare,
  RefreshCw,
  FileText,
  AlertTriangle,
  ArrowLeft,
} from "lucide-react";
import { rpc } from "./api";
import type { ChangeSummary as Summary, SummaryFile } from "./types";

const statusDot: Record<string, string> = {
  modified: "yellow",
  added: "green",
  untracked: "green",
  deleted: "red",
  conflict: "red",
  renamed: "",
};

export default function ChangeSummary({
  projectId,
  agentId,
  title,
  close,
  notify,
}: {
  projectId: string;
  agentId?: string;
  title: string;
  close: () => void;
  notify: (s: string) => void;
}) {
  const [summary, setSummary] = useState<Summary | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [query, setQuery] = useState(""),
    [diff, setDiff] = useState<{ path: string; text: string } | null>(null),
    [diffBusy, setDiffBusy] = useState(false);

  async function load() {
    setBusy(true);
    setError("");
    try {
      setSummary(await rpc<Summary>("summary.get", { projectId, agentId }));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load();
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (diff) setDiff(null);
      else close();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [diff]);

  async function open(file: SummaryFile) {
    setDiffBusy(true);
    try {
      setDiff(await rpc("summary.diff", { projectId, agentId, path: file.path }));
    } catch (e: any) {
      notify(e.message);
    } finally {
      setDiffBusy(false);
    }
  }
  const files =
    summary?.files.filter((f) =>
      f.path.toLowerCase().includes(query.toLowerCase()),
    ) || [];

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        className="dialog wide summary-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Change summary"
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) close();
        }}
      >
        <div className="dialog-header">
          <h2>
            {diff ? (
              <>
                <button
                  className="back"
                  aria-label="Back to file list"
                  onClick={() => setDiff(null)}
                >
                  <ArrowLeft size={14} />
                </button>
                {diff.path}
              </>
            ) : (
              <>
                <GitCompare size={16} />
                What changed · {title}
              </>
            )}
          </h2>
          <button aria-label="Close" onClick={close}>
            ×
          </button>
        </div>
        <div className="dialog-body summary-body">
          {error && (
            <div className="form-error">
              <AlertTriangle size={14} />
              {error}
            </div>
          )}
          {!diff && summary && (
            <>
              <div className="summary-meta">
                {summary.available ? (
                  <>
                    <span>
                      <span className={summary.dirty ? "dot yellow" : "dot green"} />
                      {summary.branch || "detached HEAD"}
                    </span>
                    <span className="ok">
                      +{summary.insertions} / −{summary.deletions}
                    </span>
                    {summary.ahead !== undefined && (
                      <span>
                        {summary.ahead} ahead · {summary.behind} behind
                      </span>
                    )}
                    <span className="summary-head" title={summary.root}>
                      {summary.head}
                    </span>
                  </>
                ) : (
                  <span className="muted">{summary.reason}</span>
                )}
                <span className="spacer" />
                <button onClick={() => void load()} disabled={busy}>
                  <RefreshCw size={12} />
                  Refresh
                </button>
                <button
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(
                        (summary.files || [])
                          .map(
                            (f) =>
                              `${f.status.padEnd(10)} ${f.path}${
                                f.added !== null ? `  +${f.added}/-${f.removed}` : ""
                              }`,
                          )
                          .join("\n"),
                      )
                      .then(() => notify("File list copied"))
                      .catch((e) => notify(e.message))
                  }
                  disabled={!summary.files.length}
                >
                  <Copy size={12} />
                  Copy list
                </button>
              </div>
              {summary.available && summary.files.length > 0 && (
                <input
                  className="summary-filter"
                  placeholder="Filter changed files…"
                  aria-label="Filter changed files"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              )}
              <div className="summary-files">
                {files.map((f) => (
                  <button
                    key={f.path}
                    className="summary-file"
                    onClick={() => void open(f)}
                    disabled={diffBusy}
                  >
                    <span className={"dot " + (statusDot[f.status] || "")} />
                    <FileText size={12} />
                    <span className="path">{f.path}</span>
                    <span className={"change-status " + f.status}>{f.status}</span>
                    <span className="counts">
                      {f.added !== null ? (
                        <>
                          <i className="add">+{f.added}</i>
                          <i className="del">−{f.removed}</i>
                        </>
                      ) : (
                        ""
                      )}
                    </span>
                  </button>
                ))}
                {summary.available && !summary.files.length && (
                  <div className="empty-small">
                    <GitCompare size={22} />
                    <strong>Working tree is clean</strong>
                    <span>Nothing has changed since the last commit.</span>
                  </div>
                )}
              </div>
            </>
          )}
          {diff && (
            <pre className="diff-view">
              {diff.text.split("\n").map((line, i) => (
                <span
                  key={i}
                  className={
                    line.startsWith("+") && !line.startsWith("+++")
                      ? "diff-add"
                      : line.startsWith("-") && !line.startsWith("---")
                        ? "diff-del"
                        : line.startsWith("@@")
                          ? "diff-hunk"
                          : ""
                  }
                >
                  {line || " "}
                </span>
              ))}
            </pre>
          )}
          {!diff && busy && !summary && (
            <div className="empty-small">
              <RefreshCw size={18} className="spin" />
              <span>Reading Git status…</span>
            </div>
          )}
        </div>
        <div className="dialog-footer">
          <span className="layout-footer-hint">
            Read-only. TermSanity never stages, commits or discards changes.
          </span>
          <span className="spacer" />
          <button onClick={close}>Done</button>
        </div>
      </section>
    </div>
  );
}
