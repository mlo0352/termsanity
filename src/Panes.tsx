import { useEffect, useRef, useState } from "react";
import { useNativePathDrop } from "./native-path-drop";
import { quotePath } from "./attachments";
import {
  ArrowUpRight,
  Send,
  Copy,
  MessageSquare,
  Search,
  Check,
  Circle,
  Clock,
  ExternalLink,
  Plus,
  Filter,
  FileText,
  Download,
  AlertCircle,
  GitCompare,
} from "lucide-react";
import {
  Background,
  Controls,
  ReactFlow,
  MarkerType,
  type Connection,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { rpc, openExternal } from "./api";
import { deliveryLabel } from "./AgentInbox";
import { sessionActivity } from "./activity";
import { isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { Snapshot, Project, Event, ChatNote } from "./types";
import ChangeSummary from "./ChangeSummary";
import AgentTeam from "./AgentTeam";
import { relatedProjects } from "./project-tree";
import { registerPendingEdit } from "./pending-edits";
type Common = {
  data: Snapshot;
  project: Project;
  notify: (s: string) => void;
  handoff: (text: string, source: string) => void;
};
const connectionPermissions = [
  {
    id: "observe",
    label: "Observe",
    help: "Read recorded activity and tasks.",
  },
  {
    id: "message",
    label: "Message",
    help: "Send a prompt and receive its reply. Queued while the recipient is in Manual CLI mode.",
  },
  {
    id: "delegate",
    label: "Delegate",
    help: "Assign tracked work with instructions, status, and a result. Auto-deliver submits it to the receiving CLI.",
  },
];
export function LogsPane({
  id,
  active,
  data,
  project,
  notify,
}: { id: string; active: boolean } & Common) {
  const saved = data.logs?.find((l) => l.id === id);
  const [path, setPath] = useState(saved?.path || ""),
    [text, setText] = useState(""),
    [size, setSize] = useState(0),
    [error, setError] = useState(""),
    [follow, setFollow] = useState(true),
    [q, setQ] = useState("");
  useEffect(() => {
    setPath(saved?.path || "");
  }, [saved?.path]);
  useEffect(() => {
    if (!active || !saved?.path) return;
    let disposed = false;
    let loading = false;
    async function read() {
      if (loading) return;
      loading = true;
      try {
        const result = await rpc("log.read", { id });
        if (!disposed) {
          setText(result.text);
          setSize(result.size);
          setError("");
        }
      } catch (e: any) {
        if (!disposed) setError(e.message);
      } finally {
        loading = false;
      }
    }
    void read();
    const timer = follow ? setInterval(() => void read(), 1200) : undefined;
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [id, active, saved?.path, follow]);
  async function save(value = path) {
    try {
      await rpc("log.configure", { id, projectId: project.id, path: value });
      setError("");
    } catch (e: any) {
      setError(e.message);
    }
  }
  async function browse() {
    if (isTauri()) {
      const value = await open({
        multiple: false,
        directory: false,
        title: "Choose a log file",
      });
      if (value) {
        setPath(value as string);
        await save(value as string);
      }
    } else notify("Enter the full path of a UTF-8 text file.");
  }
  const lines = text
    .split("\n")
    .filter((line) => !q || line.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="logs-pane">
      <div className="filter-bar">
        <FileText size={13} />
        <input
          aria-label="Log file path"
          placeholder="C:\path\to\app.log"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void save();
          }}
        />
        <button title="Open log path" onClick={() => void save()}>
          Open
        </button>
        <button
          title="Choose log file"
          aria-label="Choose log file"
          onClick={() => void browse()}
        >
          <ExternalLink size={13} />
        </button>
      </div>
      {saved?.path ? (
        <>
          <div className="log-tools">
            <Search size={12} />
            <input
              aria-label="Filter log lines"
              placeholder="Filter lines…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <button
              className={follow ? "selected" : ""}
              onClick={() => setFollow(!follow)}
            >
              <span className={"dot " + (follow ? "green" : "")} />
              {follow ? "Following" : "Paused"}
            </button>
          </div>
          {error ? (
            <div className="empty-small">
              <AlertCircle size={22} />
              <strong>Could not read this log</strong>
              <span>{error}</span>
            </div>
          ) : (
            <div
              className="log-output"
              ref={(el) => {
                if (el && follow && !q) el.scrollTop = el.scrollHeight;
              }}
            >
              {lines.map((line, i) => (
                <div key={i}>
                  <span>{i + 1}</span>
                  <code>{line || " "}</code>
                </div>
              ))}
            </div>
          )}
          <div className="pane-foot">
            {(size / 1024).toFixed(1)} KiB · last 128 KiB · UTF-8
            <span className="spacer" />
            Raw file output · not structured messages
          </div>
        </>
      ) : (
        <div className="empty-small log-empty">
          <div className="planning-glyph">
            <FileText size={23} />
          </div>
          <strong>Keep an eye on the output.</strong>
          <span>
            Open a log file to follow it live, with line filtering.
            <br />
            The Activity tab keeps structured workspace events.
          </span>
          <button className="primary" onClick={() => void browse()}>
            <Plus size={13} />
            Choose a log file
          </button>
        </div>
      )}
    </div>
  );
}
export function ChatPane({ data, project, notify, handoff }: Common) {
  const dropScope = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(""),
    [source, setSource] = useState("User-authored note"),
    [url, setUrl] = useState(""),
    [refs, setRefs] = useState(false);
  useNativePathDrop(dropScope, (paths) =>
    setText(
      (current) =>
        current +
        (current && !/\s$/.test(current) ? " " : "") +
        paths.map(quotePath).join(" "),
    ),
  );
  const notes = data.chats.filter((n) => n.projectId === project.id);
  async function add() {
    if (!text.trim()) return;
    try {
      await rpc("chat.add", {
        projectId: project.id,
        text,
        source,
        url: url || undefined,
      });
      setText("");
      setUrl("");
    } catch (e: any) {
      notify(e.message);
    }
  }
  return (
    <div className="chat-pane" ref={dropScope}>
      <div className="subtle-bar">
        <span>
          <span className="dot green" /> Local planning space
        </span>
        <button
          className={refs ? "selected" : ""}
          onClick={() => setRefs(!refs)}
        >
          <ExternalLink size={12} /> Conversation link
        </button>
      </div>
      <div className="chat-scroll">
        {!notes.length ? (
          <div className="empty-planning">
            <div className="planning-glyph">
              <MessageSquare size={24} />
            </div>
            <h2>Think here. Build over there.</h2>
            <p>
              Keep a plan, bring in a conversation, and hand a precise
              instruction to an agent.
            </p>
            <div className="planning-cards">
              <button
                onClick={() => {
                  setText("Goal\n\nContext\n\nAcceptance criteria\n");
                  setSource("User-authored note");
                }}
              >
                <FileText size={16} />
                <span>
                  Start a plan<small>A little context goes a long way</small>
                </span>
                <ArrowUpRight size={14} />
              </button>
              <button
                onClick={() => {
                  setRefs(true);
                  setSource("Manually copied ChatGPT excerpt");
                }}
              >
                <ExternalLink size={16} />
                <span>
                  Bring a conversation
                  <small>Save a link and paste an excerpt</small>
                </span>
                <ArrowUpRight size={14} />
              </button>
            </div>
            <p className="fine-print">
              Local notes and explicit handoffs. ChatGPT opens in your browser.
            </p>
          </div>
        ) : (
          notes.map((n) => (
            <article className="chat-note" key={n.id}>
              <div className="note-meta">
                <span className="avatar">I</span>
                <strong>
                  {n.source === "User-authored note"
                    ? "You"
                    : "Conversation excerpt"}
                </strong>
                <time>
                  {new Date(n.at).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </time>
              </div>
              <div className="note-body">{n.text}</div>
              {n.url && (
                <button
                  className="text-link"
                  onClick={() =>
                    void openExternal(n.url!).catch((e) => notify(e.message))
                  }
                >
                  <ExternalLink size={12} />
                  Open original conversation
                </button>
              )}
              <div className="note-actions">
                <span>{n.source}</span>
                <button
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(n.text)
                      .then(() => notify("Copied note"))
                      .catch((e) => notify(e.message))
                  }
                >
                  <Copy size={12} />
                  Copy
                </button>
                <button
                  onClick={() => {
                    const selection = window.getSelection()?.toString();
                    handoff(
                      selection && n.text.includes(selection)
                        ? selection
                        : n.text,
                      `${n.source} · note ${n.id}`,
                    );
                  }}
                >
                  <ArrowUpRight size={12} />
                  Send as task
                </button>
              </div>
            </article>
          ))
        )}
      </div>
      <div className="chat-compose">
        {refs && (
          <input
            className="reference-input"
            aria-label="Conversation URL"
            placeholder="https://chatgpt.com/c/…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        )}
        <textarea
          aria-label="Planning note"
          placeholder="Write a plan, paste context, or capture a decision…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.ctrlKey && e.key === "Enter") void add();
          }}
        />
        <div className="compose-actions">
          <select
            aria-label="Note provenance"
            value={source}
            onChange={(e) => setSource(e.target.value)}
          >
            <option>User-authored note</option>
            <option>Manually copied ChatGPT excerpt</option>
            <option>External conversation reference</option>
          </select>
          <span>Ctrl ↵</span>
          <button
            className="primary small"
            disabled={!text.trim()}
            onClick={add}
          >
            <Plus size={13} />
            Save note
          </button>
          <button
            title="Review and send as task"
            aria-label="Send note as task"
            disabled={!text.trim()}
            onClick={() => handoff(text, source)}
          >
            <ArrowUpRight size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}
export function EventsPane({ data, project, notify }: Common) {
  const [q, setQ] = useState(""),
    [type, setType] = useState(""),
    [results, setResults] = useState<Event[] | null>(null),
    [selected, setSelected] = useState<Event | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!q && !type) {
      setResults(null);
      return;
    }
    const timer = setTimeout(() => {
      void rpc<Event[]>("events.search", {
        projectId: project.id,
        q: q || undefined,
        type: type || undefined,
      })
        .then((r) => {
          if (!cancelled) setResults(r);
        })
        .catch((e) => notify(e.message));
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [q, type, project.id, data.events[0]?.seq]);
  const events =
    results || data.events.filter((e) => e.projectId === project.id);
  const types = [
    ...new Set(
      data.events.filter((e) => e.projectId === project.id).map((e) => e.type),
    ),
  ];
  function exportLog() {
    const blob = new Blob([events.map((e) => JSON.stringify(e)).join("\n")], {
      type: "application/x-ndjson",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = project.name + "-events.jsonl";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <div className="events-pane">
      <div className="filter-bar">
        <Search size={13} />
        <input
          aria-label="Search activity"
          placeholder="Search structured events…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select
          aria-label="Event type"
          value={type}
          onChange={(e) => setType(e.target.value)}
        >
          <option value="">All events</option>
          {types.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        <button
          aria-label="Export filtered events"
          title="Export filtered events as JSONL"
          onClick={exportLog}
        >
          <Download size={13} />
        </button>
      </div>
      <div className="event-legend">
        <span>PROJECT EVENT STREAM</span>
        <span>{events.length} events · newest first</span>
      </div>
      <div className="event-scroll">
        {events.length ? (
          events.map((e) => (
            <button
              key={e.id}
              className={
                "event-row " + (selected?.id === e.id ? "selected" : "")
              }
              onClick={() => setSelected(selected?.id === e.id ? null : e)}
            >
              <time>
                {new Date(e.at).toLocaleTimeString([], { hour12: false })}
              </time>
              <span
                className={
                  "event-dot " +
                  (e.type.includes("failed") || e.type.includes("interrupted")
                    ? "warn"
                    : "")
                }
              />
              <div>
                <span className="event-type">{e.type}</span>
                <p>{e.text}</p>
                {selected?.id === e.id && (
                  <pre className="event-detail">
                    {JSON.stringify(e, null, 2)}
                  </pre>
                )}
              </div>
              <span className="event-actor">
                {e.actor === "human"
                  ? "you"
                  : e.actor.startsWith("agent:")
                    ? data.agents.find((a) => a.id === e.actor.slice(6))
                        ?.name || "agent"
                    : e.actor}
              </span>
            </button>
          ))
        ) : (
          <div className="empty-small">
            <Search size={22} />
            <strong>No matching events</strong>
            <span>Try another search or event type.</span>
          </div>
        )}
      </div>
      <div className="pane-foot">
        <span className="dot green" />
        SQLite WAL · searchable, structured events
        <span className="spacer" />
        Terminal output is separate
      </div>
    </div>
  );
}
export function ApprovalCards({
  data,
  project,
  notify,
}: Pick<Common, "data" | "project" | "notify">) {
  return (
    <>
      {data.approvals
        ?.filter((a) => a.projectId === project.id)
        .map((a) => (
          <div className="approval-card" key={a.id}>
            <strong>
              <AlertCircle size={14} />{" "}
              {data.agents.find((agent) => agent.id === a.agentId)?.name} needs
              your approval
            </strong>
            <pre>{a.text}</pre>
            <div>
              <button
                className="primary"
                onClick={() =>
                  void rpc("approval.respond", {
                    id: a.id,
                    decision: "accept",
                  }).catch((e) => notify(e.message))
                }
              >
                Approve this request
              </button>
              <button
                onClick={() =>
                  void rpc("approval.respond", {
                    id: a.id,
                    decision: "decline",
                  }).catch((e) => notify(e.message))
                }
              >
                Decline
              </button>
            </div>
          </div>
        ))}
    </>
  );
}
export function TasksPane({ data, project, notify, handoff }: Common) {
  const tasks = data.tasks.filter((t) => t.projectId === project.id);
  const [summary, setSummary] = useState<string | null>(null);
  return (
    <div className="tasks-pane">
      <div className="subtle-bar">
        <span>{tasks.length} tasks · explicit, durable handoffs</span>
        <button onClick={() => handoff("", "User-authored instruction")}>
          <Plus size={13} />
          New task
        </button>
      </div>
      <ApprovalCards data={data} project={project} notify={notify} />
      <div className="task-board">
        {[
          ["queued", "Queued"],
          ["running", "In progress"],
          ["waiting", "Needs attention"],
          ["completed", "Completed"],
        ].map(([status, title]) => (
          <section className="task-column" key={status}>
            <h3>
              <span
                className={
                  "dot " +
                  (status === "completed"
                    ? "green"
                    : status === "waiting"
                      ? "yellow"
                      : "")
                }
              />
              {title}
              <span>
                {
                  tasks.filter((t) =>
                    status === "waiting"
                      ? ["waiting", "interrupted", "failed"].includes(t.status)
                      : t.status === status,
                  ).length
                }
              </span>
            </h3>
            {tasks
              .filter((t) =>
                status === "waiting"
                  ? ["waiting", "interrupted", "failed"].includes(t.status)
                  : t.status === status,
              )
              .map((t) => (
                <article className="task-card" key={t.id}>
                  <div className="task-tag">
                    {data.agents.find((a) => a.id === t.assigneeId)?.name ||
                      "Agent"}
                    <span>{t.status}</span>
                  </div>
                  <p>{t.instructions}</p>
                  <small>{t.source}</small>
                  {t.deliveryId &&
                    (() => {
                      const d = data.deliveries?.find(
                        (d) => d.id === t.deliveryId,
                      );
                      return d ? (
                        <small className="task-delivery" title={d.error}>
                          {deliveryLabel(d)}
                          {d.error ? " · " + d.error : ""}
                        </small>
                      ) : null;
                    })()}
                  {t.result && (
                    <details>
                      <summary>Result</summary>
                      <pre>{t.result}</pre>
                    </details>
                  )}
                  <div className="task-actions">
                    <button
                      title="Copy instruction"
                      onClick={() =>
                        void navigator.clipboard
                          .writeText(t.instructions)
                          .then(() =>
                            notify(
                              "Instruction copied. Paste it into the agent when ready.",
                            ),
                          )
                      }
                    >
                      <Copy size={12} />
                    </button>
                    <button
                      title="Review the files this agent changed"
                      aria-label="Review changes"
                      onClick={() => setSummary(t.assigneeId)}
                    >
                      <GitCompare size={12} />
                    </button>
                    <select
                      aria-label="Task status"
                      value={t.status}
                      onChange={(e) =>
                        void rpc("task.update", {
                          id: t.id,
                          status: e.target.value,
                        }).catch((e) => notify(e.message))
                      }
                    >
                      {[
                        "queued",
                        "running",
                        "waiting",
                        "completed",
                        "failed",
                        "interrupted",
                        "cancelled",
                      ].map((s) => (
                        <option key={s}>{s}</option>
                      ))}
                    </select>
                  </div>
                </article>
              ))}
            {!tasks.some((t) => t.status === status) && (
              <div className="column-empty">Nothing here yet</div>
            )}
          </section>
        ))}
      </div>
      <div className="pane-foot">
        CLI tasks submit when Auto-deliver is on. Manual mode holds the queue
        and keeps the process running.
      </div>
      {summary && (
        <ChangeSummary
          projectId={project.id}
          agentId={summary}
          title={
            data.agents.find((a) => a.id === summary)?.name || project.name
          }
          close={() => setSummary(null)}
          notify={notify}
        />
      )}
    </div>
  );
}
export function NotesPane({
  id,
  data,
  project,
  notify,
}: Common & { id?: string }) {
  const initial = id
    ? data.notes?.find((n) => n.id === id)?.text || ""
    : project.notes;
  const [text, setText] = useState(initial),
    [saved, setSaved] = useState(true);
  const latest = useRef(text),
    lastSaved = useRef(initial);
  latest.current = text;
  useEffect(() => {
    lastSaved.current = initial;
    const save = async () => {
      const value = latest.current;
      if (value === lastSaved.current) return;
      await (id
        ? rpc("note.save", { id, projectId: project.id, text: value })
        : rpc("project.update", { id: project.id, notes: value }));
      lastSaved.current = value;
    };
    const unregister = registerPendingEdit(save);
    return () => {
      unregister();
      void save().catch((e) => notify(e.message));
    };
  }, [project.id, id]);
  useEffect(() => {
    setText(initial);
  }, [project.id, id]);
  useEffect(() => {
    if (text === initial) return;
    setSaved(false);
    const t = setTimeout(
      () =>
        void (
          id
            ? rpc("note.save", { id, projectId: project.id, text })
            : rpc("project.update", { id: project.id, notes: text })
        )
          .then(() => setSaved(true))
          .catch((e) => notify(e.message)),
      500,
    );
    return () => clearTimeout(t);
  }, [text, project.id, id]);
  return (
    <div className="notes-pane">
      <div className="subtle-bar">
        <span>Notes</span>
        <span>{saved ? "Saved locally" : "Saving…"}</span>
      </div>
      <textarea
        aria-label="Project notes"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Instructions, decisions, commands worth keeping…"
      />
    </div>
  );
}
export function GraphPane({ data, project, notify }: Common) {
  const [inspected, setInspected] = useState("");
  const endpoints = [
    ...data.agents
      .filter((a) => relatedProjects(data.projects, project.id, a.projectId))
      .map((a) => ({
        id: a.id,
        name:
          a.name +
          (a.projectId === project.id
            ? ""
            : " · " + data.projects.find((p) => p.id === a.projectId)?.name),
        type:
          a.provider +
          " · " +
          sessionActivity(
            data.sessions.find((s) => s.id === a.terminalId),
            a,
            data,
          ).label,
        state: sessionActivity(
          data.sessions.find((s) => s.id === a.terminalId),
          a,
          data,
        ).kind,
      })),
    ...data.sessions
      .filter(
        (s) =>
          relatedProjects(data.projects, project.id, s.projectId) && !s.agentId,
      )
      .map((s) => ({
        id: s.id,
        name:
          s.title +
          (s.projectId === project.id
            ? ""
            : " · " + data.projects.find((p) => p.id === s.projectId)?.name),
        type:
          (s.activity?.provider || "terminal") +
          " · " +
          sessionActivity(s, undefined, data).label,
        state: sessionActivity(s, undefined, data).kind,
      })),
  ];
  const edges = data.edges.filter(
    (e) =>
      endpoints.some((n) => n.id === e.source) &&
      endpoints.some((n) => n.id === e.target),
  );
  const [positions, setPositions] = useState<
    Record<string, { x: number; y: number }>
  >(project.graphPositions || {});
  const [pending, setPending] = useState<Connection | null>(null),
    [caps, setCaps] = useState(["observe", "message"]),
    [selected, setSelected] = useState("");
  const nodes = endpoints.map((e, i) => ({
    id: e.id,
    position: positions[e.id] || {
      x: (i % 3) * 245,
      y: Math.floor(i / 3) * 130,
    },
    data: {
      label: (
        <div className="graph-node">
          <span className={"tab-activity " + e.state} />
          <strong>{e.name}</strong>
          <small>{e.type.replaceAll("_", " ")}</small>
        </div>
      ),
    },
    style: {
      background: "#1b2026",
      color: "#dce4ed",
      border: "1px solid #3c454e",
      borderRadius: 7,
      width: 205,
    },
  }));
  return (
    <div className="graph-pane">
      <div className="subtle-bar">
        <span>
          Drag between handles to connect · Click an agent to inspect its tools
          and routing ID
        </span>
        <span>{edges.length} links</span>
      </div>
      <div className="graph-canvas">
        <ReactFlow
          colorMode="dark"
          nodes={nodes}
          edges={edges.map((e) => ({
            id: e.id,
            source: e.source,
            target: e.target,
            label: e.capabilities.join(" · "),
            markerEnd: { type: MarkerType.ArrowClosed },
            style: { stroke: e.id === selected ? "#b6e4a4" : "#737e8e" },
            labelStyle: { fill: "#b4bfcb", fontSize: 10 },
          }))}
          onNodesChange={(changes) => {
            for (const c of changes)
              if (c.type === "position" && c.position)
                setPositions((p) => ({ ...p, [c.id]: c.position! }));
          }}
          onNodeDragStop={(_, n) => {
            const next = { ...positions, [n.id]: n.position };
            setPositions(next);
            void rpc("project.update", {
              id: project.id,
              graphPositions: next,
            }).catch((e) => notify(e.message));
          }}
          onConnect={(c) => {
            setPending(c);
            setCaps(["observe", "message"]);
          }}
          onEdgeClick={(_, e) => setSelected(e.id)}
          onNodeClick={(event, n) => {
            if (
              event.target instanceof Element &&
              event.target.closest(".react-flow__handle")
            )
              return;
            if (data.agents.some((a) => a.id === n.id)) setInspected(n.id);
          }}
          fitView
          minZoom={0.2}
        >
          <Background color="#363d46" gap={20} />
          <Controls />
        </ReactFlow>
      </div>
      {pending && (
        <div
          className="graph-permissions permission-editor"
          role="region"
          aria-label="Connection permissions"
        >
          <strong>
            {endpoints.find((e) => e.id === pending.source)?.name} →{" "}
            {endpoints.find((e) => e.id === pending.target)?.name}
          </strong>
          <div>
            {connectionPermissions.map(({ id: cap, label, help }) => (
              <label key={cap} title={help}>
                <input
                  type="checkbox"
                  aria-label={label}
                  disabled={
                    cap === "delegate" &&
                    !data.agents.some((a) => a.id === pending.target)
                  }
                  checked={caps.includes(cap)}
                  onChange={(e) =>
                    setCaps(
                      e.target.checked
                        ? [...caps, cap]
                        : caps.filter((c) => c !== cap),
                    )
                  }
                />
                <span>
                  <strong>{label}</strong>
                  <small>{help}</small>
                </span>
              </label>
            ))}
          </div>
          <button
            className="primary"
            disabled={!caps.length}
            onClick={() =>
              void rpc("edge.save", {
                projectId: project.id,
                source: pending.source,
                target: pending.target,
                capabilities: caps,
              })
                .then(() => setPending(null))
                .catch((e) => notify(e.message))
            }
          >
            Grant connection
          </button>
          <button onClick={() => setPending(null)}>Cancel</button>
        </div>
      )}
      {selected && !pending && (
        <div className="graph-permissions">
          <span>
            {edges.find((e) => e.id === selected)?.capabilities.join(" · ")}
          </span>
          <button
            className="danger"
            onClick={() =>
              void rpc("edge.delete", { id: selected })
                .then(() => setSelected(""))
                .catch((e) => notify(e.message))
            }
          >
            Remove connection
          </button>
          <button onClick={() => setSelected("")}>Dismiss</button>
          {(() => {
            const link = edges.find((e) => e.id === selected);
            if (
              !link ||
              !data.agents.some((a) => a.id === link.source) ||
              !data.agents.some((a) => a.id === link.target)
            )
              return null;
            const reverse = edges.find(
              (e) => e.source === link.target && e.target === link.source,
            );
            return (
              <button
                disabled={reverse?.capabilities.includes("message")}
                title="Grant Message in the reverse direction so the recipient can send a new prompt back"
                onClick={() =>
                  void rpc("edge.save", {
                    projectId: project.id,
                    source: link.target,
                    target: link.source,
                    capabilities: [
                      ...new Set([...(reverse?.capabilities || []), "message"]),
                    ],
                  })
                    .then(() =>
                      notify("Reply prompts allowed in the reverse direction"),
                    )
                    .catch((e) => notify(e.message))
                }
              >
                {reverse?.capabilities.includes("message")
                  ? "Reply prompts allowed"
                  : "Allow reply prompts"}
              </button>
            );
          })()}
        </div>
      )}
      <div className="pane-foot">
        Connections grant one-way permissions. Replies do not grant access in
        reverse.
      </div>
      {inspected && (
        <AgentTeam
          id={inspected}
          close={() => setInspected("")}
          notify={notify}
        />
      )}
    </div>
  );
}
