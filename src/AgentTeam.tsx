import { useEffect, useRef, useState } from "react";
import { Copy, RefreshCw } from "lucide-react";
import UtilityDialog from "./UtilityDialog";
import { rpc } from "./api";
type Team = {
  self: {
    name: string;
    agent_id: string;
    project_id: string;
    conversation_id: string | null;
    tools?: { state: string; lastCall?: { name: string; at: string } };
  };
  peers: {
    name: string;
    agent_id: string;
    outgoing_permissions: string[];
    incoming_permissions: string[];
    automatic_delivery: boolean;
    state?: string;
    cli?: { state: string };
    tools?: { state: string; lastCall?: { name: string; at: string } };
  }[];
  instructions: string;
};
export default function AgentTeam({
  id,
  close,
  notify,
}: {
  id: string;
  close: () => void;
  notify: (s: string) => void;
}) {
  const [team, setTeam] = useState<Team | null>(null),
    [error, setError] = useState(""),
    [batch, setBatch] = useState(""),
    [review, setReview] = useState<
      { agentId: string; instructions: string }[] | null
    >(null),
    [busy, setBusy] = useState(false);
  const request = useRef(crypto.randomUUID());
  function load() {
    void rpc<Team>("agent.describe", { id })
      .then(setTeam)
      .catch((e) => setError(e.message));
  }
  useEffect(load, [id]);
  const brief = team
    ? `You are ${team.self.name}. Your stable agent_id is ${team.self.agent_id}; project_id is ${team.self.project_id}.\n${team.instructions}\n\nUse the TermSanity MCP tools if listed. Otherwise your shell can call the scoped bridge:\nPowerShell: & $env:TERMSANITY_NODE $env:TERMSANITY_AGENT_BRIDGE whoami\nBash: "$TERMSANITY_NODE" "$TERMSANITY_AGENT_BRIDGE" whoami\nBridge actions: tasks, messages, assign, batch, send, result. For arguments pass a JSON file, or - to read JSON from stdin. Use the same snake_case fields as MCP.\n\nTeam:\n${JSON.stringify(team.peers, null, 2)}\n\nFor a batch, return a JSON array of {"agent_id":"routing UUID","instructions":"task"}. The person can review and send it using Paste tasks.`
    : "";
  function preview() {
    try {
      const text = batch
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "");
      const value = JSON.parse(text);
      if (!Array.isArray(value) || !value.length || value.length > 50)
        throw Error("Paste between 1 and 50 tasks");
      const items = value.map((item) => {
        const peer = team?.peers.find((p) => p.agent_id === item.agent_id);
        if (!peer?.outgoing_permissions.includes("delegate"))
          throw Error(
            "An assignment has an unknown agent or lacks a Delegate connection",
          );
        if (
          typeof item.instructions !== "string" ||
          !item.instructions.trim() ||
          item.instructions.length > 32000
        )
          throw Error(
            "Each task needs instructions of at most 32,000 characters",
          );
        return { agentId: item.agent_id, instructions: item.instructions };
      });
      setReview(items);
      setError("");
      request.current = crypto.randomUUID();
    } catch (e: any) {
      setError(e.message);
      setReview(null);
    }
  }
  return (
    <UtilityDialog
      title={team ? `${team.self.name} · communication` : "Agent communication"}
      close={close}
    >
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {team && (
        <div className="agent-team-panel">
          <div className="agent-team-actions">
            <button
              onClick={() =>
                void navigator.clipboard
                  .writeText(team.self.agent_id)
                  .then(() => notify("Agent ID copied"))
              }
            >
              <Copy size={13} />
              Agent ID
            </button>
            <button
              onClick={() =>
                void navigator.clipboard
                  .writeText(brief)
                  .then(() => notify("Connection brief copied"))
              }
            >
              <Copy size={13} />
              Copy brief for this agent
            </button>
            <button onClick={load} aria-label="Refresh communication status">
              <RefreshCw size={13} />
            </button>
          </div>
          <p>
            Connections allow tools; an agent chooses whether to use them. Copy
            the brief into its chat to make its identity and team explicit.
          </p>
          <code title="Stable routing address">{team.self.agent_id}</code>
          <p>
            {team.self.tools?.lastCall
              ? `Last successful tool call: ${team.self.tools.lastCall.name} · ${new Date(team.self.tools.lastCall.at).toLocaleTimeString()}`
              : "No successful tool call recorded for this instance yet."}
          </p>
          <div className="agent-team-peers">
            {team.peers.length === 0 ? (
              <p>
                No agent connections yet. Drag between the graph handles to
                grant one.
              </p>
            ) : (
              team.peers.map((peer) => (
                <article key={peer.agent_id}>
                  <strong>{peer.name}</strong>
                  <code>{peer.agent_id}</code>
                  <span>
                    To agent: {peer.outgoing_permissions.join(", ") || "none"} ·
                    From agent: {peer.incoming_permissions.join(", ") || "none"}
                  </span>
                  <span>
                    {peer.automatic_delivery
                      ? "Auto-deliver"
                      : "Manual · prompts held"}{" "}
                    · {peer.cli?.state || peer.state || "unknown"} · Tools:{" "}
                    {peer.tools?.state || "unverified"}
                  </span>
                  {peer.tools?.lastCall && (
                    <small>
                      Last tool used: {peer.tools.lastCall.name} ·{" "}
                      {new Date(peer.tools.lastCall.at).toLocaleTimeString()}
                    </small>
                  )}
                </article>
              ))
            )}
          </div>
          <p>
            Results are saved for the sender to read with{" "}
            <code>list_tasks</code> or <code>list_messages</code>. To send a new
            prompt back, grant Message in the reverse direction.
          </p>
          <details>
            <summary>Paste tasks from the orchestrator</summary>
            <label className="field">
              Assignments
              <textarea
                aria-label="Task assignments"
                rows={5}
                value={batch}
                onChange={(e) => {
                  setBatch(e.target.value);
                  setReview(null);
                }}
                placeholder='[{"agent_id":"…","instructions":"…"}]'
              />
            </label>
            <button disabled={busy} onClick={preview}>
              Review tasks
            </button>
            {review && (
              <>
                <ol>
                  {review.map((item, i) => (
                    <li key={i}>
                      <strong>
                        {
                          team.peers.find((p) => p.agent_id === item.agentId)
                            ?.name
                        }
                      </strong>
                      <p>{item.instructions}</p>
                    </li>
                  ))}
                </ol>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    void rpc("task.batch", {
                      projectId: team.self.project_id,
                      sourceAgentId: id,
                      idempotencyKey: request.current,
                      assignments: review,
                    })
                      .then(() => {
                        notify(`${review.length} tasks queued`);
                        setReview(null);
                        setBatch("");
                        load();
                      })
                      .catch((e) => setError(e.message))
                      .finally(() => setBusy(false));
                  }}
                >
                  Queue {review.length} task{review.length === 1 ? "" : "s"}
                </button>
              </>
            )}
          </details>
        </div>
      )}
    </UtilityDialog>
  );
}
