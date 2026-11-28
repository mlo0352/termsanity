import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Bot,
  Check,
  Clock,
  ExternalLink,
  GitCompare,
  ListTodo,
  Mail,
  MessageSquare,
  ShieldCheck,
  X,
} from "lucide-react";
import { rpc } from "./api";
import type { Project, Session, Snapshot } from "./types";
import ChangeSummary from "./ChangeSummary";

type Need = {
  key: string;
  kind: "approval" | "delivery" | "task" | "session" | "prompt" | "outbox";
  title: string;
  detail: string;
  at: string;
  agentId?: string;
  taskId?: string;
  sessionId?: string;
  approvalId?: string;
  deliveryId?: string;
  outboxId?: string;
};

export function needsFor(data: Snapshot, project: Project): Need[] {
  const needs: Need[] = [];
  const agents = data.agents.filter((a) => a.projectId === project.id);
  const name = (id?: string) =>
    agents.find((a) => a.id === id)?.name || "Agent";
  for (const a of data.approvals.filter((x) => x.projectId === project.id))
    needs.push({
      key: "approval:" + a.id,
      kind: "approval",
      title: `${name(a.agentId)} needs approval`,
      detail: a.text.slice(0, 400),
      at: a.at,
      agentId: a.agentId,
      approvalId: a.id,
    });
  for (const d of data.deliveries.filter(
    (x) =>
      x.projectId === project.id && ["uncertain", "failed"].includes(x.status),
  ))
    needs.push({
      key: "delivery:" + d.id,
      kind: "delivery",
      title: "Delivery needs review",
      detail: (d.error || d.text).slice(0, 400),
      at: d.createdAt,
      agentId: d.agentId,
      deliveryId: d.id,
      taskId: d.taskId,
    });
  for (const t of data.tasks.filter(
    (x) =>
      x.projectId === project.id &&
      ["waiting", "interrupted", "failed"].includes(x.status),
  ))
    needs.push({
      key: "task:" + t.id,
      kind: "task",
      title: `${name(t.assigneeId)} · task ${t.status}`,
      detail: t.instructions.slice(0, 400),
      at: t.createdAt,
      agentId: t.assigneeId,
      taskId: t.id,
    });
  for (const s of data.sessions.filter(
    (x) =>
      x.projectId === project.id &&
      (x.state === "interrupted" ||
        (x.recoveryNotice && !x.recoveryNotice.acknowledgedAt)),
  ))
    needs.push({
      key: "session:" + s.id,
      kind: "session",
      title: `${s.title} needs recovery`,
      detail:
        s.recoveryNotice?.detail ||
        s.error ||
        "The terminal host stopped. Recorded output is intact.",
      at: s.recoveryNotice?.at || new Date().toISOString(),
      sessionId: s.id,
    });
  for (const b of (data.promptBackups || []).filter(
    (x) => x.projectId === project.id && x.status === "needs-review",
  ))
    needs.push({
      key: "prompt:" + b.id,
      kind: "prompt",
      title: "Saved prompt needs review",
      detail: b.text.slice(0, 400),
      at: b.createdAt,
      sessionId: b.sessionId,
    });
  for (const o of (data.outbox || []).filter(
    (x) => x.projectId === project.id && x.status === "interrupted",
  ))
    needs.push({
      key: "outbox:" + o.id,
      kind: "outbox",
      title: "Held prompt was interrupted",
      detail: (o.error || "") + "\n" + o.text.slice(0, 360),
      at: o.updatedAt,
      sessionId: o.sessionId,
      outboxId: o.id,
    });
  return needs.sort((a, b) => b.at.localeCompare(a.at));
}

export default function NeedsYou({
  data,
  project,
  close,
  notify,
  showSession,
  refresh,
}: {
  data: Snapshot;
  project: Project;
  close: () => void;
  notify: (s: string) => void;
  showSession: (s: Session) => void;
  refresh: () => Promise<void>;
}) {
  const needs = useMemo(() => needsFor(data, project), [data, project]);
  const [summary, setSummary] = useState<{
    projectId: string;
    agentId?: string;
    title: string;
  } | null>(null);
  const [busy, setBusy] = useState("");
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !summary) close();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [close, summary]);

  async function act(key: string, fn: () => Promise<unknown>, done: string) {
    setBusy(key);
    try {
      await fn();
      notify(done);
      await refresh();
    } catch (e: any) {
      notify(e.message);
    } finally {
      setBusy("");
    }
  }
  const session = (id?: string) => data.sessions.find((s) => s.id === id);

  return (
    <div className="modal-backdrop needs-backdrop" role="presentation">
      <section
        className="needs-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="needs-title"
      >
        <header>
          <span className="planning-glyph small">
            <Mail size={19} />
          </span>
          <div>
            <h2 id="needs-title">
              {needs.length
                ? `${needs.length} thing${needs.length === 1 ? "" : "s"} need you`
                : "Nothing needs you"}
            </h2>
            <p>
              {needs.length
                ? "Answer in place. Nothing here blocks your terminals."
                : "Every agent is running or idle. This is what a clear desk looks like."}
            </p>
          </div>
          <button className="needs-close" aria-label="Close" onClick={close}>
            <X size={16} />
          </button>
        </header>
        <div className="needs-list">
          {needs.map((n) => (
            <article className={"need need-" + n.kind} key={n.key}>
              <div className="need-icon">
                {n.kind === "approval" ? (
                  <ShieldCheck size={16} />
                ) : n.kind === "delivery" ? (
                  <AlertTriangle size={16} />
                ) : n.kind === "task" ? (
                  <ListTodo size={16} />
                ) : n.kind === "session" ? (
                  <Clock size={16} />
                ) : (
                  <MessageSquare size={16} />
                )}
              </div>
              <div className="need-body">
                <strong>{n.title}</strong>
                <pre>{n.detail}</pre>
                <div className="need-actions">
                  {n.approvalId && (
                    <>
                      <button
                        className="primary small"
                        disabled={busy === n.key}
                        onClick={() =>
                          void act(
                            n.key,
                            () =>
                              rpc("approval.respond", {
                                id: n.approvalId,
                                decision: "accept",
                              }),
                            "Approved",
                          )
                        }
                      >
                        <Check size={12} /> Approve
                      </button>
                      <button
                        disabled={busy === n.key}
                        onClick={() =>
                          void act(
                            n.key,
                            () =>
                              rpc("approval.respond", {
                                id: n.approvalId,
                                decision: "decline",
                              }),
                            "Declined",
                          )
                        }
                      >
                        Decline
                      </button>
                    </>
                  )}
                  {n.deliveryId && (
                    <button
                      className="primary small"
                      disabled={busy === n.key}
                      onClick={() =>
                        void act(
                          n.key,
                          () => rpc("delivery.retry", { id: n.deliveryId }),
                          "Queued another attempt",
                        )
                      }
                    >
                      Retry after review
                    </button>
                  )}
                  {n.taskId && (
                    <button
                      className="primary small"
                      disabled={busy === n.key}
                      onClick={() =>
                        void act(
                          n.key,
                          () =>
                            rpc("task.update", {
                              id: n.taskId,
                              status: "queued",
                            }),
                          "Task queued again",
                        )
                      }
                    >
                      Requeue task
                    </button>
                  )}
                  {n.outboxId && (
                    <button
                      className="primary small"
                      disabled={busy === n.key}
                      onClick={() =>
                        void act(
                          n.key,
                          () => rpc("outbox.requeue", { id: n.outboxId }),
                          "Prompt held in the outbox",
                        )
                      }
                    >
                      Re-queue prompt
                    </button>
                  )}
                  {(n.agentId || n.kind === "task") && (
                    <button
                      onClick={() =>
                        setSummary({
                          projectId: project.id,
                          agentId: n.agentId,
                          title: n.agentId ? n.title : project.name,
                        })
                      }
                    >
                      <GitCompare size={12} />
                      Changes
                    </button>
                  )}
                  {n.sessionId && session(n.sessionId) && (
                    <button
                      onClick={() => {
                        showSession(session(n.sessionId)!);
                        close();
                      }}
                    >
                      <ExternalLink size={12} />
                      Open terminal
                    </button>
                  )}
                  {n.agentId && (
                    <button
                      onClick={() => {
                        const s = data.sessions.find(
                          (x) => x.agentId === n.agentId,
                        );
                        if (s) {
                          showSession(s);
                          close();
                        }
                      }}
                    >
                      <Bot size={12} />
                      Open agent
                    </button>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
        <footer>
          <span>
            Tip: open this any time from Tools, or let it open itself when an
            agent needs an answer.
          </span>
          <button onClick={close}>Back to work</button>
        </footer>
      </section>
      {summary && (
        <ChangeSummary
          projectId={summary.projectId}
          agentId={summary.agentId}
          title={summary.title}
          close={() => setSummary(null)}
          notify={notify}
        />
      )}
    </div>
  );
}
