import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Circle,
  AlertTriangle,
  RefreshCw,
  Download,
  Copy,
  ExternalLink,
  Bot,
} from "lucide-react";
import UtilityDialog from "./UtilityDialog";
import { rpc, openExternal } from "./api";
import type { SetupReport, InstallJob } from "./support-types";

export default function SetupCenter({
  projectId,
  close,
  notify,
  onAgent,
}: {
  projectId?: string;
  close: () => void;
  notify: (text: string) => void;
  onAgent: (provider: string) => void;
}) {
  const [report, setReport] = useState<SetupReport | null>(null),
    [job, setJob] = useState<InstallJob | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function refresh() {
    setBusy(true);
    setError("");
    try {
      const [r, j] = await Promise.all([
        rpc<SetupReport>("setup.inspect", { projectId }),
        rpc<InstallJob | null>("setup.installStatus"),
      ]);
      setReport(r);
      setJob(j);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, [projectId]);
  useEffect(() => {
    if (job?.state !== "installing") return;
    let disposed = false;
    const timer = setInterval(() => {
      void rpc<InstallJob>("setup.installStatus")
        .then((next) => {
          if (disposed) return;
          setJob(next);
          if (next?.state !== "installing") void refresh();
        })
        .catch((e) => {
          if (!disposed) setError(e.message);
        });
    }, 1000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [job?.id, job?.state]);
  async function install() {
    setError("");
    try {
      setJob(await rpc("setup.install", { tool: "codex" }));
    } catch (e: any) {
      setError(e.message);
    }
  }
  async function copy() {
    try {
      const result = await rpc("support.report");
      await navigator.clipboard.writeText(JSON.stringify(result, null, 2));
      notify("Support summary copied. Logs, prompts and paths are excluded.");
    } catch (e: any) {
      setError(e.message);
    }
  }
  const codex = report?.checks.find((c) => c.id === "codex");
  return (
    <UtilityDialog title="Setup & checks" close={close}>
      <div className="utility-actions">
        <span className={"setup-summary " + (report?.ready ? "ready" : "")}>
          {report
            ? report.ready
              ? "Ready for terminals"
              : "Some checks need attention"
            : "Checking this computer…"}
        </span>
        <span className="spacer" />
        <button disabled={busy} onClick={() => void refresh()}>
          <RefreshCw size={14} className={busy ? "spin" : ""} />
          Recheck
        </button>
        <button onClick={() => void copy()}>
          <Copy size={14} />
          Copy support summary
        </button>
      </div>
      <p className="dialog-intro">
        TermSanity includes its terminal engine, Node runtime and TypeScript
        tools. Agent CLIs are optional and use your own accounts.
      </p>
      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
      {report &&
        (["core", "shell", "agent", "project"] as const).map((group) => (
          <section className="setup-section" key={group}>
            <h3>
              {
                {
                  core: "Included in the app",
                  shell: "Shells",
                  agent: "Agent CLIs",
                  project: "Project tools",
                }[group]
              }
            </h3>
            <div className="setup-checks">
              {report.checks
                .filter((c) => c.group === group)
                .map((check) => (
                  <div className="setup-check" key={check.id}>
                    {check.status === "ready" ? (
                      <CheckCircle2 size={17} className="check-ready" />
                    ) : check.required ? (
                      <AlertTriangle size={17} className="check-error" />
                    ) : (
                      <Circle size={16} className="muted" />
                    )}
                    <div>
                      <strong>{check.name}</strong>
                      {check.version && (
                        <small className="setup-version">{check.version}</small>
                      )}
                      <p>{check.detail}</p>
                      {check.path && (
                        <code title={check.path}>{check.path}</code>
                      )}
                    </div>
                    <span className="spacer" />
                    <span className={"setup-state " + check.status}>
                      {check.status === "ready"
                        ? check.managed
                          ? "App-managed"
                          : "Available"
                        : check.required
                          ? "Needs attention"
                          : "Optional"}
                    </span>
                    {check.url && (
                      <button
                        title={"Installation guide for " + check.name}
                        aria-label={"Installation guide for " + check.name}
                        onClick={() =>
                          void openExternal(check.url!).catch((e) =>
                            setError(e.message),
                          )
                        }
                      >
                        <ExternalLink size={14} />
                      </button>
                    )}
                    {check.group === "agent" &&
                      check.status === "ready" &&
                      projectId && (
                        <button onClick={() => onAgent(check.id)}>
                          <Bot size={13} />
                          Add tab
                        </button>
                      )}
                  </div>
                ))}
            </div>
          </section>
        ))}
      <section className="settings-section managed-install">
        <h3>Codex for this app</h3>
        <p>
          Install a private copy without a separate Node or npm setup. Downloads
          are verified before activation. Existing installations and running
          agents keep their current versions.
        </p>
        <div className="settings-actions">
          <button
            className="primary"
            disabled={busy || !report || job?.state === "installing"}
            onClick={() => void install()}
          >
            <Download size={14} />
            {codex?.managed
              ? "Check Codex updates"
              : "Install Codex for TermSanity"}
          </button>
          {job?.state === "installing" && (
            <button
              onClick={() =>
                void rpc("setup.cancelInstall")
                  .then(setJob)
                  .catch((e) => setError(e.message))
              }
            >
              Cancel installation
            </button>
          )}
        </div>
        {job && (
          <div
            className={"install-job " + job.state}
            role="status"
            aria-label="Codex installation"
          >
            <strong>
              {job.phase}
              {job.version ? " · " + job.version : ""}
            </strong>
            <p>{job.detail}</p>
            {job.output && (
              <details>
                <summary>Installation details</summary>
                <pre>{job.output}</pre>
              </details>
            )}
          </div>
        )}
      </section>
      <p className="setup-privacy">
        The support summary contains versions, check results and resource
        counts. It excludes logs, command arguments, prompts, paths, project
        names and credentials.
      </p>
    </UtilityDialog>
  );
}
