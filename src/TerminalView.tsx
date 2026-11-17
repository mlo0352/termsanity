import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import {
  Play,
  Search,
  X,
  ArrowDown,
  ArrowUp,
  Copy,
  Square,
  Hand,
  RotateCcw,
} from "lucide-react";
import "@xterm/xterm/css/xterm.css";
import { onMessage, openExternal, rpc, send, subscribe } from "./api";
import type {
  Agent,
  Session,
  Delivery,
  PromptBackup,
  ComposerDraft,
  OutboxItem,
} from "./types";
import AgentInbox from "./AgentInbox";
import InputRecovery from "./InputRecovery";
import { PROVIDER_LABELS } from "./cli-defaults";
import PromptQueue from "./PromptQueue";
import type { sessionActivity } from "./activity";
/** Light mode needs its own palette; the dark defaults are unreadable on white. */
const PALETTES = {
  dark: {
    background: "#121519",
    foreground: "#cdd5df",
    cursor: "#b6e4a4",
    selectionBackground: "#3d5248",
    black: "#1c2026",
    red: "#f48b91",
    green: "#b6e4a4",
    yellow: "#e8c784",
    blue: "#8ab4ef",
    magenta: "#c6a0e8",
    cyan: "#80c9ce",
    white: "#d8dee9",
    brightBlack: "#647080",
  },
  light: {
    background: "#fbfcfd",
    foreground: "#242b34",
    cursor: "#2f6f4f",
    cursorAccent: "#fbfcfd",
    selectionBackground: "#cfe3d8",
    black: "#242b34",
    red: "#b3341f",
    green: "#2f7d43",
    yellow: "#806410",
    blue: "#2a5fa8",
    magenta: "#7b4b9d",
    cyan: "#1c6c72",
    white: "#5b6472",
    brightBlack: "#6b7684",
  },
} as const;
export default function TerminalView({
  session: s,
  agent,
  deliveries,
  backups,
  draft,
  nativeDraft,
  outbox,
  fontSize,
  shellTheme,
  onZoom,
  refresh,
  status,
  active,
  notify,
}: {
  session: Session;
  fontSize: number;
  shellTheme: "dark" | "light";
  onZoom: (fontSize: number) => void;
  agent?: Agent;
  deliveries: Delivery[];
  backups: PromptBackup[];
  draft?: ComposerDraft;
  nativeDraft?: { text: string; updatedAt: string };
  outbox: OutboxItem[];
  refresh: () => Promise<void>;
  status: ReturnType<typeof sessionActivity>;
  active: boolean;
  notify: (s: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null),
    termRef = useRef<Terminal>(null),
    fitRef = useRef<FitAddon>(null),
    searchRef = useRef<SearchAddon>(null);
  // A zoom the user just made owns the terminal until its setting has
  // round-tripped; a slower refresh must not push an older size back over it.
  const fontPending = useRef<{ size: number; at: number } | null>(null);
  const [search, setSearch] = useState(false),
    [query, setQuery] = useState(""),
    [denied, setDenied] = useState("");
  const live = useRef(s);
  live.current = s;
  useEffect(() => {
    if (!container.current) return;
    const term = new Terminal({
      fontFamily: "Cascadia Code, Cascadia Mono, Consolas, monospace",
      fontSize,
      lineHeight: 1.18,
      cursorBlink: true,
      scrollback: 6000,
      allowProposedApi: false,
      theme: PALETTES[shellTheme],
    });
    const fit = new FitAddon(),
      finder = new SearchAddon();
    fitRef.current = fit;
    term.loadAddon(fit);
    term.loadAddon(finder);
    term.loadAddon(
      new WebLinksAddon(
        (_, uri) => void openExternal(uri).catch((e) => notify(e.message)),
      ),
    );
    term.open(container.current);
    termRef.current = term;
    searchRef.current = finder;
    let seq = -1;
    let raf = 0;
    const resize = () => {
      try {
        fit.fit();
        send({ type: "resize", id: s.id, cols: term.cols, rows: term.rows });
      } catch {}
    };
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(resize);
    });
    ro.observe(container.current);
    const off = onMessage((m) => {
      if (m.id !== s.id) return;
      if (m.type === "replay") {
        term.reset();
        term.write(m.data || "");
        seq = m.seq || 0;
        resize();
        if (term.element?.contains(document.activeElement))
          send({ type: "claim", id: s.id });
      }
      if (m.type === "output" && m.seq > seq) {
        term.write(m.data);
        seq = m.seq;
      }
      if (m.type === "input.denied") setDenied(m.message);
      if (m.type === "claimed") {
        setDenied("");
        resize();
      }
    });
    const unsub = subscribe(s.id);
    const data = term.onData((data) => send({ type: "input", id: s.id, data }));
    const focus = () => {
      send({ type: "claim", id: s.id });
      resize();
    };
    container.current.addEventListener("focusin", focus);
    container.current.addEventListener("pointerdown", focus);
    term.attachCustomKeyEventHandler((e) => {
      if (
        e.type === "keydown" &&
        e.ctrlKey &&
        e.shiftKey &&
        e.code === "KeyF"
      ) {
        setSearch(true);
        return false;
      }
      if (
        e.type === "keydown" &&
        e.ctrlKey &&
        e.shiftKey &&
        e.code === "KeyC"
      ) {
        void navigator.clipboard
          .writeText(term.getSelection())
          .catch((e) => notify(e.message));
        return false;
      }
      if (
        e.type === "keydown" &&
        e.ctrlKey &&
        e.shiftKey &&
        e.code === "KeyV"
      ) {
        void navigator.clipboard
          .readText()
          .then((t) => term.paste(t))
          .catch((e) => notify(e.message));
        return false;
      }
      if (e.type === "keydown" && e.ctrlKey && !e.altKey) {
        const step =
          e.code === "Equal" || e.code === "NumpadAdd"
            ? 0.5
            : e.code === "Minus" || e.code === "NumpadSubtract"
              ? -0.5
              : 0;
        if (e.code === "Digit0" || e.code === "Numpad0") {
          fontPending.current = { size: 12.5, at: Date.now() };
          onZoom(12.5);
          return false;
        }
        if (step) {
          // The terminal holds the live size, so a fast second press steps from
          // the size on screen instead of from a not-yet-refreshed setting.
          const current = term.options.fontSize ?? fontSize;
          const next = Math.min(22, Math.max(8, current + step));
          if (next !== current) {
            term.options.fontSize = next;
            fitRef.current?.fit();
            send({
              type: "resize",
              id: s.id,
              cols: term.cols,
              rows: term.rows,
            });
            fontPending.current = { size: next, at: Date.now() };
            onZoom(next);
          }
          return false;
        }
      }
      return true;
    });
    return () => {
      off();
      unsub();
      ro.disconnect();
      cancelAnimationFrame(raf);
      data.dispose();
      fitRef.current = null;
      term.dispose();
    };
  }, [s.id]);
  // Size and palette changes reach a terminal that is already open; the effect
  // above only builds the xterm instance once per session.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.theme = PALETTES[shellTheme];
  }, [shellTheme, s.id]);
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const pending = fontPending.current;
    if (pending && pending.size !== fontSize) {
      // Wait for this zoom to be stored, but never wait forever if it failed.
      if (Date.now() - pending.at < 4000) return;
      fontPending.current = null;
    } else if (pending) fontPending.current = null;
    if (term.options.fontSize === fontSize) return;
    term.options.fontSize = fontSize;
    const raf = requestAnimationFrame(() => {
      try {
        fitRef.current?.fit();
      } catch {}
      send({ type: "resize", id: s.id, cols: term.cols, rows: term.rows });
    });
    return () => cancelAnimationFrame(raf);
  }, [fontSize, s.id]);
  useEffect(() => {
    if (active) {
      const t = setTimeout(() => {
        // A delayed tab focus must never steal text meant for a dialog or composer.
        if (document.querySelector('[role="dialog"][aria-modal="true"]'))
          return;
        const focused = document.activeElement;
        if (
          focused instanceof HTMLElement &&
          focused.matches('input,textarea,[contenteditable="true"]') &&
          !container.current?.contains(focused)
        )
          return;
        termRef.current?.focus();
      }, 80);
      return () => clearTimeout(t);
    }
    send({ type: "release", id: s.id });
  }, [active, s.id]);
  const run = async () => {
    try {
      await rpc(agent ? "session.launchAgent" : "session.start", { id: s.id });
    } catch (e: any) {
      notify(e.message);
    }
  };
  async function setAutomatic(enabled: boolean) {
    try {
      await rpc("agent.mode", {
        id: agent!.id,
        mode: enabled ? "orchestrated" : "human_takeover",
      });
      setDenied("");
    } catch (e: any) {
      notify(e.message);
    }
  }
  return (
    <div className="terminal-view">
      <div className="terminal-toolbar">
        <span
          className={
            "dot " +
            (status.kind === "working"
              ? "green"
              : status.kind === "attention"
                ? "yellow"
                : s.state === "error"
                  ? "red"
                  : "")
          }
        />
        <span title={status.detail}>{status.label}</span>
        <span className="terminal-cwd" title={s.lastCwd || s.cwd}>
          {s.lastCwd || s.cwd}
          {!s.lastCwd ? " · initial folder" : ""}
        </span>
        <button
          title="Find in terminal (Ctrl+Shift+F while focused)"
          aria-label="Find in terminal"
          onClick={() => setSearch(!search)}
        >
          <Search size={13} />
        </button>
        <button
          title="Copy selected terminal text"
          aria-label="Copy selected terminal text"
          onClick={() =>
            void navigator.clipboard
              .writeText(termRef.current?.getSelection() || "")
              .catch((e) => notify(e.message))
          }
        >
          <Copy size={13} />
        </button>
        {s.state === "running" ? (
          <button
            title="Stop process"
            aria-label="Stop process"
            onClick={() =>
              void rpc("session.stop", { id: s.id }).catch((e) =>
                notify(e.message),
              )
            }
          >
            <Square size={12} />
          </button>
        ) : (
          <button
            title="Start session"
            aria-label="Start session"
            onClick={run}
          >
            <Play size={13} />
          </button>
        )}
      </div>
      {s.restarted && (
        <div className="recovery-banner">
          <RotateCcw size={13} />
          <span>
            Restarted shell. Previous command execution was not resumed.
          </span>
          <button
            title="Dismiss restarted notice"
            aria-label="Dismiss restarted notice"
            onClick={() =>
              void rpc("session.update", { id: s.id, restarted: false })
            }
          >
            <X size={12} />
          </button>
        </div>
      )}
      {agent && (
        <div className="agent-ownership">
          <span>
            {agent.provider} ·{" "}
            {agent.mode === "orchestrated"
              ? "Automatic delivery"
              : "Manual CLI"}
          </span>
          <span className="cli-state" title={s.cli?.detail}>
            {s.cli?.state === "attention"
              ? "Needs input"
              : s.cli?.state === "draft"
                ? "Draft in terminal"
                : s.cli?.state === "busy"
                  ? "Working"
                  : s.cli?.state === "ready"
                    ? "Idle"
                    : ""}
          </span>
          <button
            role="switch"
            aria-label="Automatic CLI delivery"
            aria-checked={agent.mode === "orchestrated"}
            className={
              "cli-toggle " + (agent.mode === "orchestrated" ? "enabled" : "")
            }
            title="Send queued prompts automatically. Switching off keeps the current turn running."
            onClick={() => void setAutomatic(agent.mode !== "orchestrated")}
          >
            <span className="switch-track" />
            Auto-deliver
          </button>
          {agent.mode === "orchestrated" && s.cli?.state === "attention" && (
            <button
              onClick={() =>
                void setAutomatic(false).then(() => termRef.current?.focus())
              }
            >
              Take input
            </button>
          )}
        </div>
      )}
      {search && (
        <div className="terminal-find">
          <Search size={13} />
          <input
            autoFocus
            placeholder="Find in terminal output…"
            aria-label="Terminal search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              searchRef.current?.findNext(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") searchRef.current?.findNext(query);
              if (e.key === "Escape") setSearch(false);
            }}
          />
          <button
            aria-label="Previous match"
            onClick={() => searchRef.current?.findPrevious(query)}
          >
            <ArrowUp size={14} />
          </button>
          <button
            aria-label="Next match"
            onClick={() => searchRef.current?.findNext(query)}
          >
            <ArrowDown size={14} />
          </button>
          <button
            aria-label="Close terminal search"
            onClick={() => setSearch(false)}
          >
            <X size={14} />
          </button>
        </div>
      )}
      <div className="terminal-surface" ref={container} />
      <PromptQueue
        session={s}
        outbox={outbox}
        notify={notify}
        refresh={refresh}
      />
      <InputRecovery
        session={s}
        backups={backups}
        draft={nativeDraft}
        notify={notify}
      />
      {agent && (
        <AgentInbox
          agent={agent}
          session={s}
          deliveries={deliveries}
          notify={notify}
          draft={draft}
        />
      )}
      {s.state !== "running" && s.state !== "starting" && (
        <div className="terminal-start">
          <div className="start-card">
            <div className="start-symbol">
              <Play size={20} />
            </div>
            <strong>
              {s.state === "error"
                ? "Could not start session"
                : s.state === "interrupted"
                  ? "Session needs recovery"
                  : agent
                    ? `${s.title} is ready`
                    : "Terminal is stopped"}
            </strong>
            <p>
              {s.error ||
                (agent
                  ? "Launch your signed-in agent CLI. Auto-deliver submits queued tasks and messages when the prompt is ready."
                  : "Start a fresh shell in your saved working folder.")}
            </p>
            {agent && (
              <button
                className="primary"
                onClick={() =>
                  void rpc("session.launchAgent", { id: s.id }).catch((e) =>
                    notify(e.message),
                  )
                }
              >
                <Play size={13} />
                Launch{" "}
                {PROVIDER_LABELS[agent.provider] || "agent CLI"}
              </button>
            )}
            {agent?.provider !== "generic" && (
              <button
                className={agent ? "quiet" : "primary"}
                onClick={
                  agent
                    ? () =>
                        void rpc("session.start", { id: s.id }).catch((e) =>
                          notify(e.message),
                        )
                    : run
                }
              >
                <Play size={13} />{" "}
                {s.state === "interrupted"
                  ? "Restart shell"
                  : agent
                    ? "Open a shell"
                    : "Start terminal"}
              </button>
            )}
          </div>
        </div>
      )}
      {denied && (
        <div className="input-notice">
          <Hand size={13} />
          {denied}
          <button
            onClick={() =>
              void (async () => {
                if (agent && agent.mode !== "human_takeover")
                  await rpc("agent.mode", {
                    id: agent.id,
                    mode: "human_takeover",
                  });
                send({ type: "claim", id: s.id, force: true });
                termRef.current?.focus();
              })().catch((e) => notify(e.message))
            }
          >
            Take input here
          </button>
          <button
            aria-label="Dismiss input notice"
            onClick={() => setDenied("")}
          >
            <X size={12} />
          </button>
        </div>
      )}
    </div>
  );
}
