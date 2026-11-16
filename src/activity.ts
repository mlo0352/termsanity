import type { Agent, Snapshot, Session } from "./types";
export function sessionActivity(
  session: Session | undefined,
  agent: Agent | undefined,
  data: Snapshot,
) {
  const queued =
    (data.deliveries || []).filter(
      (d) => d.agentId === agent?.id && d.status === "queued",
    ).length +
    (data.promptBackups || []).filter(
      (b) => b.sessionId === session?.id && b.status === "queued",
    ).length;
  const running = (data.deliveries || []).some(
    (d) =>
      d.agentId === agent?.id && ["sending", "delivered"].includes(d.status),
  );
  const suffix = queued ? ` · ${queued} queued` : "";
  if (agent?.adapter === "app-server") {
    if (data.approvals?.some((a) => a.agentId === agent.id))
      return {
        label: "Needs input" + suffix,
        kind: "attention",
        detail: "A provider approval is waiting",
      };
    if (running)
      return {
        label: "Working" + suffix,
        kind: "working",
        detail: "The provider is processing a turn",
      };
    if (queued)
      return {
        label: "Scheduled",
        kind: "scheduled",
        detail: `${queued} queued${agent.mode !== "orchestrated" ? " · orchestration is paused" : ""}`,
      };
    return agent.mode === "orchestrated"
      ? { label: "Idle", kind: "idle", detail: "Waiting for assigned work" }
      : { label: "Paused", kind: "stopped", detail: "Orchestration is paused" };
  }
  if (session?.state === "error")
    return {
      label: "Error",
      kind: "error",
      detail: session.error || "The process failed to start",
    };
  if (session?.state === "starting")
    return {
      label: "Starting",
      kind: "unknown",
      detail: "The process is starting",
    };
  if (session?.state !== "running")
    return queued
      ? {
          label: "Scheduled",
          kind: "scheduled",
          detail: `${queued} queued; launch the CLI to continue`,
        }
      : {
          label: session?.state === "interrupted" ? "Interrupted" : "Stopped",
          kind: "stopped",
          detail: "The process is not running",
        };
  if (
    session.activity?.state === "attention" ||
    session.cli?.state === "attention"
  )
    return {
      label: "Needs input" + suffix,
      kind: "attention",
      detail: session.activity?.detail || session.cli?.detail || "",
    };
  if (
    running ||
    session.activity?.state === "working" ||
    session.cli?.state === "busy"
  )
    return {
      label: "Working" + suffix,
      kind: "working",
      detail: session.activity?.detail || "The agent is processing a turn",
    };
  if (queued)
    return {
      label: "Scheduled",
      kind: "scheduled",
      detail: `${queued} queued${agent?.mode !== "orchestrated" ? " · automatic delivery is off" : ""}`,
    };
  if (
    session.activity?.state === "idle" ||
    session.cli?.state === "ready" ||
    session.cli?.state === "draft"
  )
    return {
      label: "Idle",
      kind: "idle",
      detail:
        session.activity?.detail || session.cli?.detail || "Waiting for input",
    };
  return {
    label: agent || session.activity?.provider ? "Unknown" : "Open",
    kind: "unknown",
    detail: "Process is alive; working or idle has not been reported",
  };
}
