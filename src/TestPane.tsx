import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  FlaskConical,
  Play,
  Search,
  Send,
  Square,
  XCircle,
} from "lucide-react";
import { rpc, onMessage } from "./api";
import type { Project, TestRun, TestScript } from "./types";

/** Runs one of the project's own package.json scripts and tails its output. */
export default function TestPane({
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
  const [scripts, setScripts] = useState<TestScript[]>([]),
    [runs, setRuns] = useState<TestRun[]>([]),
    [script, setScript] = useState(""),
    [run, setRun] = useState<TestRun | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [q, setQ] = useState("");
  const output = useRef<HTMLPreElement>(null);
  const requestedProject = useRef(project.id);
  requestedProject.current = project.id;
  const [runOnOpen, setRunOnOpen] = useState(!!project.testRunOnOpen);
  useEffect(
    () => setRunOnOpen(!!project.testRunOnOpen),
    [project.id, project.testRunOnOpen],
  );

  async function load() {
    const wanted = project.id;
    try {
      const result = await rpc<{ scripts: TestScript[]; runs: TestRun[] }>(
        "test.list",
        { projectId: project.id },
      );
      if (requestedProject.current !== wanted) return;
      setScripts(result.scripts);
      setRuns(result.runs);
      if (!run && result.runs[0]) void open(result.runs[0].id);
      setError("");
      setScript(
        (current) =>
          (result.scripts.some((s) => s.name === current) ? current : "") ||
          result.scripts.find((s) => s.name === "test")?.name ||
          result.scripts[0]?.name ||
          "",
      );
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    setRun(null);
    setRuns([]);
    setScripts([]);
    setScript("");
    setLoading(true);
    void load();
  }, [project.id]);
  useEffect(() => {
    if (active) void load();
  }, [active]);
  useEffect(
    () =>
      onMessage((m) => {
        if (
          m.type === "test.updated" &&
          (m.run?.projectId === project.id || m.projectId === project.id)
        ) {
          void load();
          if (m.run && m.run.id === run?.id) void open(m.run.id);
        }
      }),
    [project.id, run?.id],
  );
  // The service owns the process; the pane just asks what it looks like now.
  useEffect(() => {
    if (run?.state !== "running") return;
    let disposed = false;
    const timer = setInterval(async () => {
      try {
        const next = await rpc<TestRun>("test.get", {
          id: run.id,
          tail: 200000,
        });
        if (disposed) return;
        setRun(next);
        if (next.state !== "running") void load();
      } catch (e: any) {
        if (!disposed) setError(e.message);
      }
    }, 600);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [run?.id, run?.state]);
  useEffect(() => {
    if (run?.state === "running" && !q && output.current)
      output.current.scrollTop = output.current.scrollHeight;
  }, [run?.output, run?.state, q]);

  async function start() {
    if (!script) return;
    try {
      setError("");
      setRun(await rpc<TestRun>("test.run", { projectId: project.id, script }));
    } catch (e: any) {
      setError(e.message);
      notify(e.message);
    }
  }
  async function stop() {
    if (!run) return;
    try {
      await rpc("test.stop", { id: run.id });
    } catch (e: any) {
      setError(e.message);
    }
  }
  async function open(id: string) {
    try {
      setRun(await rpc<TestRun>("test.get", { id, tail: 200000 }));
    } catch (e: any) {
      setError(e.message);
    }
  }

  const running = run?.state === "running";
  const endedAt = run?.finishedAt ? Date.parse(run.finishedAt) : Date.now();
  const seconds = run
    ? Math.max(0, (endedAt - Date.parse(run.startedAt)) / 1000)
    : 0;
  const lines = (run?.output || "").split("\n");
  const shown = q
    ? lines.filter((line) => line.toLowerCase().includes(q.toLowerCase()))
    : lines;
  return (
    <div className="test-pane">
      <div className="filter-bar">
        <FlaskConical size={13} />
        <select
          aria-label="Test script"
          value={script}
          disabled={running || !scripts.length}
          onChange={(e) => setScript(e.target.value)}
        >
          {scripts.length ? (
            scripts.map((s) => (
              <option key={s.name} value={s.name}>
                {s.command}
              </option>
            ))
          ) : (
            <option value="">No scripts</option>
          )}
        </select>
        <button
          title="Run this script"
          aria-label="Run test script"
          disabled={running || !script}
          onClick={() => void start()}
        >
          <Play size={13} />
          Run
        </button>
        {running && (
          <button
            title="Stop this run"
            aria-label="Stop test run"
            onClick={() => void stop()}
          >
            <Square size={12} />
            Stop
          </button>
        )}
      </div>
      <div className="log-tools">
        <label>
          <input
            type="checkbox"
            aria-label="Run smoke script on project open"
            checked={runOnOpen}
            disabled={!script}
            onChange={(e) => {
              const enabled = e.target.checked;
              setRunOnOpen(enabled);
              void rpc("project.update", {
                id: project.id,
                testRunOnOpen: enabled,
                smokeScript: script,
              }).catch((e: any) => {
                setRunOnOpen(!enabled);
                notify(e.message);
              });
            }}
          />
          Run on open
          {project.testRunOnOpen && project.smokeScript
            ? ` · ${project.smokeScript}`
            : ""}
        </label>
        <button
          onClick={() =>
            void rpc("test.clear", { projectId: project.id })
              .then(() => {
                if (run?.state !== "running") setRun(null);
                void load();
              })
              .catch((e: any) => notify(e.message))
          }
        >
          Clear history
        </button>
      </div>
      {(error || run?.error) && (
        <div className="log-tools test-error">
          <AlertCircle size={12} />
          <span>{error || run?.error}</span>
        </div>
      )}
      {!loading && !scripts.length ? (
        <div className="empty-small">
          <FlaskConical size={22} />
          <strong>No scripts to run</strong>
          <span>
            Add a "test" script to this project's package.json. Only scripts the
            project declares can run here.
          </span>
        </div>
      ) : (
        <>
          <div className="log-tools">
            <Search size={12} />
            <input
              aria-label="Filter test output"
              placeholder="Filter output…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            {run && (
              <span className={"test-state " + run.state}>
                {run.state === "passed" && <CheckCircle2 size={11} />}
                {run.state === "failed" && <XCircle size={11} />}
                {run.state === "running" ? "running" : run.state}
                {run.exitCode !== undefined && ` · exit ${run.exitCode}`}
                {` · ${seconds.toFixed(1)}s`}
              </span>
            )}
            {run?.truncated && (
              <span className="test-state" title="Only the tail is kept">
                tail
              </span>
            )}
            {run?.state === "failed" && (
              <button
                title="Hand this failure to an agent"
                onClick={() =>
                  handoff(
                    `Test run failed: ${run.command}\nexit code ${run.exitCode}\n\n${run.output.split("\n").slice(-200).join("\n").slice(-20000)}`,
                    "Test run",
                  )
                }
              >
                <Send size={12} />
                Send failure
              </button>
            )}
          </div>
          {runs.length > 0 && (
            <div className="test-history">
              {runs.slice(0, 8).map((r) => (
                <button
                  key={r.id}
                  className={run?.id === r.id ? "selected" : ""}
                  title={`${r.command} · ${r.state}`}
                  onClick={() => void open(r.id)}
                >
                  <span
                    className={"dot " + (r.state === "passed" ? "green" : "")}
                  />
                  {r.script}
                </button>
              ))}
            </div>
          )}
          <pre className="test-output" ref={output} aria-label="Test output">
            {shown.join("\n") ||
              "No output yet. Run a script to see its output."}
          </pre>
        </>
      )}
    </div>
  );
}
