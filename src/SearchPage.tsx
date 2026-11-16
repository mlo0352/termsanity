import { useEffect, useState } from "react";
import {
  Search,
  Terminal,
  Bot,
  Activity,
  Lock,
  Copy,
  ExternalLink,
  RefreshCw,
  AlertTriangle,
} from "lucide-react";
import { rpc } from "./api";
import type {
  ChatHit,
  ChatSourceInfo,
  Event,
  OutputHit,
  Project,
  Snapshot,
  Session,
} from "./types";

type Mode = "output" | "chats" | "activity";

export default function SearchPage({
  data,
  project,
  notify,
  onOpenSession,
  onSettings,
  refresh,
}: {
  data: Snapshot;
  project: Project;
  notify: (s: string) => void;
  onOpenSession: (s: Session) => void;
  onSettings: () => void;
  refresh: () => Promise<void>;
}) {
  const [mode, setMode] = useState<Mode>("output"),
    [q, setQ] = useState(""),
    [output, setOutput] = useState<{ hits: OutputHit[]; sessions: number } | null>(
      null,
    ),
    [chats, setChats] = useState<{
      hits: ChatHit[];
      scanned: number;
      truncated: boolean;
      locked?: boolean;
    } | null>(null),
    [events, setEvents] = useState<Event[] | null>(null),
    [sources, setSources] = useState<ChatSourceInfo[]>([]),
    [source, setSource] = useState(""),
    [stats, setStats] = useState<any>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");

  useEffect(() => {
    void rpc("chats.sources")
      .then((value) => {
        setSources(value.sources || []);
        setStats(value.stats);
      })
      .catch(() => {});
  }, [data.events[0]?.seq]);

  useEffect(() => {
    if (!q.trim() && mode !== "chats") {
      setOutput(null);
      setEvents(null);
      setChats(null);
      return;
    }
    const timer = setTimeout(() => {
      setBusy(true);
      setError("");
      const run = async () => {
        if (mode === "output")
          setOutput(
            await rpc("search.output", {
              projectId: project.id,
              q: q.trim(),
            }),
          );
        else if (mode === "activity")
          setEvents(
            await rpc<Event[]>("events.search", {
              projectId: project.id,
              q: q.trim() || undefined,
            }),
          );
        else
          setChats(
            await rpc("search.chats", {
              q: q.trim(),
              source: source || undefined,
            }),
          );
      };
      void run()
        .catch((e) => setError(e.message))
        .finally(() => setBusy(false));
    }, 200);
    return () => clearTimeout(timer);
  }, [q, mode, source, project.id]);

  async function reindex() {
    setBusy(true);
    setError("");
    try {
      const result = await rpc<any>("chats.reindex");
      notify(
        `Indexed ${result.documents} new transcript${result.documents === 1 ? "" : "s"} from ${result.files} files`,
      );
      const value = await rpc<any>("chats.sources");
      setSources(value.sources || []);
      setStats(value.stats);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  const locked = data.vault.configured && !data.vault.unlocked;
  const copied = (text: string) =>
    void navigator.clipboard
      .writeText(text)
      .then(() => notify("Copied"))
      .catch((e) => notify(e.message));

  return (
    <div className="search-page">
      <div className="search-header">
        <div className="search-modes" role="tablist">
          {(
            [
              ["output", "Terminal output", Terminal],
              ["chats", "All AI chats", Bot],
              ["activity", "Workspace activity", Activity],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              role="tab"
              aria-selected={mode === id}
              className={mode === id ? "active" : ""}
              onClick={() => setMode(id)}
            >
              <Icon size={13} />
              {label}
            </button>
          ))}
        </div>
        <div className="search-field">
          <Search size={15} />
          <input
            autoFocus
            aria-label="Search history"
            placeholder={
              mode === "output"
                ? "Search every terminal's output…"
                : mode === "chats"
                  ? "Search transcripts from Codex, Claude, Grok, Cursor…"
                  : "Search structured workspace events…"
            }
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {busy && <RefreshCw size={13} className="spin" />}
        </div>
        {mode === "chats" && (
          <div className="search-filters">
            <select
              aria-label="Chat source"
              value={source}
              onChange={(e) => setSource(e.target.value)}
            >
              <option value="">All sources</option>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.documents})
                </option>
              ))}
            </select>
            <button onClick={() => void reindex()} disabled={busy || locked}>
              <RefreshCw size={12} />
              Reindex
            </button>
          </div>
        )}
      </div>
      {mode === "chats" && (
        <div className="source-strip">
          {sources.map((s) => (
            <span key={s.id} className={s.available ? "found" : ""}>
              <span className={"dot " + (s.available ? "green" : "")} />
              {s.name}
              <small>{s.available ? `${s.documents} saved` : "not found"}</small>
            </span>
          ))}
          {!sources.length && <span>Looking for agent transcripts…</span>}
          {stats && (
            <span className="source-stats">
              {stats.events} events · {stats.chats} transcripts ·{" "}
              {stats.chatFiles} files
            </span>
          )}
        </div>
      )}
      {locked && mode === "chats" ? (
        <div className="empty-small">
          <Lock size={22} />
          <strong>History is encrypted</strong>
          <span>
            Unlock the archive with your password to search agent transcripts
            and activity history.
          </span>
          <button className="primary" onClick={onSettings}>
            Unlock history
          </button>
        </div>
      ) : (
        <div className="search-results">
          {error && (
            <div className="form-error">
              <AlertTriangle size={14} />
              {error}
            </div>
          )}
          {mode === "output" &&
            (output?.hits.length ? (
              output.hits.map((hit, i) => {
                const session = data.sessions.find(
                  (s) => s.id === hit.sessionId,
                );
                return (
                  <article className="search-hit" key={hit.sessionId + i}>
                    <header>
                      <Terminal size={12} />
                      <strong>{hit.title}</strong>
                      <span className="hit-source">
                        line {hit.line} · {hit.live ? "live buffer" : "saved output"}
                      </span>
                      <button
                        onClick={() => session && onOpenSession(session)}
                        disabled={!session}
                      >
                        <ExternalLink size={12} />
                        Open
                      </button>
                      <button onClick={() => copied(hit.text)}>
                        <Copy size={12} />
                      </button>
                    </header>
                    <pre>
                      <span className="dim">{hit.before}</span>
                      {"\n"}
                      <mark>{hit.text}</mark>
                      {"\n"}
                      <span className="dim">{hit.after}</span>
                    </pre>
                  </article>
                );
              })
            ) : (
              <div className="empty-small">
                <Terminal size={22} />
                <strong>
                  {q ? "No terminal output matches" : "Search what your shells printed"}
                </strong>
                <span>
                  Searches the bounded replay buffer of every terminal, live and
                  on disk.
                </span>
              </div>
            ))}
          {mode === "chats" &&
            (chats?.hits.length ? (
              chats.hits.map((hit) => (
                <article className="search-hit" key={hit.id}>
                  <header>
                    <Bot size={12} />
                    <strong>{hit.title}</strong>
                    <span className="hit-source">
                      {hit.sourceName} ·{" "}
                      {new Date(hit.at).toLocaleString([], {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </span>
                    <button onClick={() => copied(hit.snippet)}>
                      <Copy size={12} />
                    </button>
                  </header>
                  <pre>{hit.snippet}</pre>
                  <footer title={hit.path}>{hit.path}</footer>
                </article>
              ))
            ) : (
              <div className="empty-small">
                <Bot size={22} />
                <strong>
                  {q ? "No transcript matches" : "Every agent transcript, one search"}
                </strong>
                <span>
                  Reads the folders Codex, Claude, Grok, Gemini, Copilot, Cursor,
                  Windsurf, Continue, Cline, opencode, Aider and Zed write to.
                  Nothing leaves this machine.
                </span>
                {chats?.truncated && (
                  <small>
                    Scanned the most recent {chats.scanned} transcripts. Narrow
                    the search or shorten retention for a deeper scan.
                  </small>
                )}
              </div>
            ))}
          {mode === "activity" &&
            (events?.length ? (
              events.map((e) => (
                <article className="search-hit" key={e.id}>
                  <header>
                    <Activity size={12} />
                    <strong>{e.type}</strong>
                    <span className="hit-source">
                      {new Date(e.at).toLocaleString([], {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}{" "}
                      · {e.actor}
                    </span>
                    <button onClick={() => copied(e.text)}>
                      <Copy size={12} />
                    </button>
                  </header>
                  <pre>{e.text}</pre>
                </article>
              ))
            ) : (
              <div className="empty-small">
                <Activity size={22} />
                <strong>{q ? "No activity matches" : "Search the workspace log"}</strong>
              </div>
            ))}
        </div>
      )}
      <div className="pane-foot">
        <span className="dot green" />
        Local search · nothing is uploaded
        <span className="spacer" />
        {data.settings.retention.days > 0
          ? `Activity kept ${data.settings.retention.days} days`
          : "History kept until you delete it"}
      </div>
    </div>
  );
}
