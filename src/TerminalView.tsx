import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import {
  terminalLinks,
  type TerminalLinkMenu as LinkMenu,
} from "./terminal-links";
import TerminalLinkMenu from "./TerminalLinkMenu";
import { newlineInput } from "./terminal-input";
import { terminalClipboardHandler } from "./terminal-clipboard";
import { terminalSizing } from "./terminal-size";
import { terminalResizePaint } from "./terminal-resize-paint";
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
  AlertTriangle,
  FolderOpen,
  History,
  Minus,
  Plus,
  Minimize2,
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
import ConversationHistory from "./ConversationHistory";
import ConversationTabs from "./ConversationTabs";
import AgentTeam from "./AgentTeam";
import { PROVIDER_LABELS } from "./cli-defaults";
import PromptQueue from "./PromptQueue";
import type { sessionActivity } from "./activity";
import { useNativePathDrop } from "./native-path-drop";
import { quotePath } from "./attachments";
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
  fontSize: workspaceFontSize,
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
  const fontSize = s.terminalFontSize ?? workspaceFontSize;
  const workspaceSize = useRef(workspaceFontSize);
  workspaceSize.current = workspaceFontSize;
  const view = useRef<HTMLDivElement>(null);
  useNativePathDrop(view, (paths) => {
    if (!agent) termRef.current?.paste(paths.map(quotePath).join(" "));
  });
  const container = useRef<HTMLDivElement>(null),
    termRef = useRef<Terminal>(null),
    searchRef = useRef<SearchAddon>(null);
  const sizingRef = useRef<ReturnType<typeof terminalSizing> | null>(null);
  // A zoom the user just made owns the terminal until its setting has
  // round-tripped; a slower refresh must not push an older size back over it.
  const fontPending = useRef<{ size: number; at: number } | null>(null);
  const [search, setSearch] = useState(false),
    [query, setQuery] = useState(""),
    [denied, setDenied] = useState("");
  const [resumeId, setResumeId] = useState("");
  const [confirmNew, setConfirmNew] = useState(false);
  const [launching, setLaunching] = useState(false),
    [launchError, setLaunchError] = useState(""),
    [checkingId, setCheckingId] = useState(false),
    [identityNote, setIdentityNote] = useState("");
  const [linkMenu, setLinkMenu] = useState<LinkMenu | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [teamOpen, setTeamOpen] = useState(false);
  const savedId = agent?.nativeSessionId || s.conversation?.nativeId;
  const previousConversation = !!(
    savedId ||
    s.everLaunched ||
    s.launch ||
    s.state === "interrupted"
  );
  const live = useRef(s);
  live.current = s;
  function resizeText(next: number | null) {
    const size = next ?? workspaceSize.current;
    fontPending.current = { size, at: Date.now() };
    if (termRef.current) termRef.current.options.fontSize = size;
    sizingRef.current?.fitNow();
    void rpc("session.update", { id: s.id, terminalFontSize: next }).catch(
      (e) => notify(e.message),
    );
  }
  const needsId =
    !!agent &&
    previousConversation &&
    (agent.provider !== "generic" || !!s.localProfileId) &&
    !savedId;
  const launchBlocked =
    launching ||
    checkingId ||
    (needsId && !resumeId.trim() && agent?.provider !== "freebuff");
  useEffect(() => {
    setResumeId("");
    setConfirmNew(false);
    setLaunchError("");
    setIdentityNote("");
  }, [s.id]);
  useEffect(() => {
    if (s.state === "running") setLaunchError("");
  }, [s.state]);
  useEffect(() => {
    if (
      !needsId ||
      agent?.provider !== "codex" ||
      ["running", "starting"].includes(s.state)
    ) {
      setCheckingId(false);
      return;
    }
    let disposed = false;
    setCheckingId(true);
    setIdentityNote("");
    void rpc("session.recoverIdentity", { id: s.id })
      .then(async (result) => {
        if (disposed) return;
        if (result.nativeId) await refresh();
        else
          setIdentityNote(
            result.detail ||
              "Paste the exact conversation ID from Codex history.",
          );
      })
      .catch((e) => {
        if (!disposed) setLaunchError(e.message);
      })
      .finally(() => {
        if (!disposed) setCheckingId(false);
      });
    return () => {
      disposed = true;
    };
  }, [s.id, s.state, needsId, agent?.provider]);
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
    term.loadAddon(fit);
    term.loadAddon(finder);
    const disposeLinks = terminalLinks(
      term,
      container.current,
      (uri) => void openExternal(uri).catch((e) => notify(e.message)),
      setLinkMenu,
    );
    term.open(container.current);
    termRef.current = term;
    searchRef.current = finder;
    const paint = terminalResizePaint(term, container.current);
    let seq = -1;
    const sizing = terminalSizing(
      term,
      fit,
      (cols, rows) => send({ type: "resize", id: s.id, cols, rows }),
      () =>
        !!container.current?.clientWidth && !!container.current?.clientHeight,
      () => paint.resize(),
    );
    sizingRef.current = sizing;
    const ro = new ResizeObserver(() => sizing.schedule());
    ro.observe(container.current);
    // Font metrics can settle after the parent has reached its final bounds.
    // The rendered screen changes then; fit that change without waiting for a click.
    const screen = term.element?.querySelector(".xterm-screen");
    if (screen) ro.observe(screen);
    const off = onMessage((m) => {
      if (m.id !== s.id) return;
      if (m.type === "replay") {
        paint.reset();
        term.options.windowsPty = m.windowsPty || {};
        sizing.releaseAnchor();
        term.reset();
        seq = m.seq || 0;
        term.write(m.data || "", () => {
          sizing.fitNow(true);
          if (term.element?.contains(document.activeElement))
            send({ type: "claim", id: s.id });
        });
      }
      if (m.type === "output" && m.seq > seq) {
        paint.output(m.data);
        seq = m.seq;
      }
      if (m.type === "resize.start") paint.resize();
      if (m.type === "input.denied") setDenied(m.message);
      if (m.type === "claimed") {
        setDenied("");
      }
    });
    const unsub = subscribe(s.id);
    const data = term.onData((data) => send({ type: "input", id: s.id, data }));
    const focus = () => {
      send({ type: "claim", id: s.id });
    };
    container.current.addEventListener("focusin", focus);
    container.current.addEventListener("pointerdown", focus);
    const releaseAnchor = () => sizing.releaseAnchor();
    for (const event of ["wheel", "pointerdown", "keydown", "touchstart"])
      container.current.addEventListener(event, releaseAnchor, {
        passive: true,
      });
    const clipboardKey = terminalClipboardHandler(
      () => {
        const selected = term.getSelection();
        if (selected) return selected;
        const dom = window.getSelection();
        return dom &&
          !dom.isCollapsed &&
          container.current?.contains(dom.anchorNode) &&
          container.current?.contains(dom.focusNode)
          ? dom.toString()
          : "";
      },
      (text) => navigator.clipboard.writeText(text),
      notify,
    );
    term.attachCustomKeyEventHandler((e) => {
      if (!clipboardKey(e)) return false;
      if (
        e.key === "Enter" &&
        e.shiftKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        !e.isComposing
      ) {
        if (e.type === "keydown") {
          e.preventDefault();
          term.input(
            newlineInput(
              live.current,
              term.modes.bracketedPasteMode,
              /^Win/i.test(navigator.platform),
            ),
            true,
          );
        }
        return false;
      }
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
          if (live.current.terminalFontSize != null) resizeText(null);
          else onZoom(12.5);
          return false;
        }
        if (step) {
          // The terminal holds the live size, so a fast second press steps from
          // the size on screen instead of from a not-yet-refreshed setting.
          const current = term.options.fontSize ?? fontSize;
          const next = Math.min(22, Math.max(8, current + step));
          if (next !== current) {
            term.options.fontSize = next;
            sizing.fitNow();
            fontPending.current = { size: next, at: Date.now() };
            if (live.current.terminalFontSize != null) resizeText(next);
            else onZoom(next);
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
      sizing.dispose();
      paint.dispose();
      sizingRef.current = null;
      container.current?.removeEventListener("focusin", focus);
      container.current?.removeEventListener("pointerdown", focus);
      for (const event of ["wheel", "pointerdown", "keydown", "touchstart"])
        container.current?.removeEventListener(event, releaseAnchor);
      data.dispose();
      disposeLinks();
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
        sizingRef.current?.fitNow();
      } catch {}
    });
    return () => cancelAnimationFrame(raf);
  }, [fontSize, s.id]);
  useEffect(() => {
    if (!active) setLinkMenu(null);
    if (active) {
      const t = setTimeout(() => {
        // Preserve sidebar toggle focus while still focusing a tab selected
        // from the project/session lists.
        if (document.querySelector('[role="dialog"][aria-modal="true"]'))
          return;
        const focused = document.activeElement;
        if (
          focused instanceof HTMLElement &&
          focused.matches(
            'input,textarea,[aria-controls="project-sidebar"],[contenteditable="true"]',
          ) &&
          !container.current?.contains(focused)
        )
          return;
        termRef.current?.focus();
      }, 80);
      return () => clearTimeout(t);
    }
    send({ type: "release", id: s.id });
  }, [active, s.id]);
  const run = async (intent?: "resume" | "new" | "shell") => {
    if (needsId && agent?.provider === "freebuff" && !intent) {
      setHistoryOpen(true);
      return;
    }
    if (launching) return;
    setLaunching(true);
    setLaunchError("");
    try {
      await rpc(
        agent && intent !== "shell" ? "session.launchAgent" : "session.start",
        {
          id: s.id,
          ...(agent && intent !== "shell"
            ? {
                intent:
                  intent ||
                  (previousConversation && agent.provider !== "generic"
                    ? "resume"
                    : undefined),
                nativeId: resumeId.trim() || undefined,
              }
            : {}),
        },
      );
      setConfirmNew(false);
      await refresh();
    } catch (e: any) {
      setLaunchError(e.message);
      notify(e.message);
    } finally {
      setLaunching(false);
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
    <div
      ref={view}
      className={
        "terminal-view" + (s.compactTerminal ? " compact-terminal" : "")
      }
    >
      {linkMenu && (
        <TerminalLinkMenu
          link={linkMenu}
          close={(focus) => {
            setLinkMenu(null);
            if (focus) termRef.current?.focus();
          }}
          open={() => {
            const uri = linkMenu.uri;
            setLinkMenu(null);
            termRef.current?.focus();
            void openExternal(uri).catch((e) => notify(e.message));
          }}
          copy={() => {
            const uri = linkMenu.uri;
            setLinkMenu(null);
            termRef.current?.focus();
            void navigator.clipboard
              .writeText(uri)
              .then(() => notify("Link address copied"))
              .catch((e) => notify(e.message));
          }}
        />
      )}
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
        {agent && (
          <button
            title="Conversation history — chats opened here and saved provider chats"
            aria-label="Conversation history"
            onClick={() => setHistoryOpen(true)}
          >
            <History size={13} />
            <span>
              Chats{s.conversationCount ? ` ${s.conversationCount}` : ""}
            </span>
          </button>
        )}
        <div
          className="terminal-text-size"
          role="group"
          aria-label="Terminal text size"
        >
          <button
            aria-label="Smaller terminal text"
            title="Smaller text in this terminal"
            onClick={() =>
              resizeText(
                Math.max(
                  8,
                  (termRef.current?.options.fontSize ?? fontSize) - 0.5,
                ),
              )
            }
          >
            <Minus size={12} />
          </button>
          <button
            aria-label="Reset terminal text size"
            title="Use workspace text size"
            onClick={() => resizeText(null)}
          >
            {fontSize}
          </button>
          <button
            aria-label="Larger terminal text"
            title="Larger text in this terminal"
            onClick={() =>
              resizeText(
                Math.min(
                  22,
                  (termRef.current?.options.fontSize ?? fontSize) + 0.5,
                ),
              )
            }
          >
            <Plus size={12} />
          </button>
        </div>
        <button
          aria-label="Compact terminal"
          title="Compact controls in this terminal"
          aria-pressed={!!s.compactTerminal}
          onClick={() =>
            void rpc("session.update", {
              id: s.id,
              compactTerminal: !s.compactTerminal,
            }).catch((e) => notify(e.message))
          }
        >
          <Minimize2 size={13} />
        </button>
        <button
          title="Find in terminal (Ctrl+Shift+F while focused)"
          aria-label="Find in terminal"
          onClick={() => setSearch(!search)}
        >
          <Search size={13} />
        </button>
        <button
          title="Copy selected terminal text (Ctrl+C or Ctrl+Shift+C). Ctrl+C without a selection interrupts."
          aria-label="Copy selected terminal text"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const text = termRef.current?.getSelection();
            if (text)
              void navigator.clipboard
                .writeText(text)
                .catch((e) => notify(e.message));
            else notify("Select terminal text to copy.");
          }}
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
            disabled={launchBlocked}
            onClick={() => void run()}
          >
            <Play size={13} />
          </button>
        )}
      </div>
      {s.identityWarning && (
        <div className="recovery-banner" role="alert">
          <AlertTriangle size={13} />
          <span>{s.identityWarning}</span>
          <button onClick={() => setHistoryOpen(true)}>Chats</button>
        </div>
      )}
      {s.conversationNotice && (
        <div className="move-notice" role="status">
          <History size={12} />
          <span title={s.conversationNotice}>{s.conversationNotice}</span>
          <button onClick={() => setHistoryOpen(true)}>Chats</button>
          <button
            aria-label="Dismiss conversation notice"
            onClick={() =>
              void rpc("session.update", {
                id: s.id,
                conversationNotice: "",
              }).catch((e) => notify(e.message))
            }
          >
            <X size={12} />
          </button>
        </div>
      )}
      {agent && (
        <ConversationTabs
          session={s}
          agent={agent}
          history={() => setHistoryOpen(true)}
          refresh={refresh}
          notify={notify}
        />
      )}
      {s.recoveryNotice && !s.recoveryNotice.acknowledgedAt && (
        <div className="recovery-banner conversation-warning" role="alert">
          <AlertTriangle size={15} />
          <span>
            <strong>Conversation needs review</strong> {s.recoveryNotice.detail}
          </span>
          <button
            onClick={() =>
              void rpc("session.acknowledgeRecovery", {
                id: s.id,
                noticeId: s.recoveryNotice!.id,
              }).catch((e) => notify(e.message))
            }
          >
            I’ve reviewed it
          </button>
        </div>
      )}
      {agent && savedId && (
        <div className="conversation-identity" title={savedId}>
          <span>
            {s.resumeRequest?.state === "mismatch"
              ? "Conversation mismatch"
              : s.resumeRequest?.state === "requested"
                ? "Opening saved conversation"
                : "Conversation"}
          </span>
          <code>{savedId}</code>
          <button
            title="Copy conversation ID"
            onClick={() =>
              void navigator.clipboard
                .writeText(savedId)
                .catch((e) => notify(e.message))
            }
          >
            <Copy size={12} />
          </button>
        </div>
      )}
      {s.moveNotice && (
        <div className="move-notice" role="status">
          <FolderOpen size={12} />
          <span title={s.moveNotice}>{s.moveNotice}</span>
          <button
            aria-label="Dismiss move notice"
            onClick={() =>
              void rpc("session.update", { id: s.id, moveNotice: "" }).catch(
                (e) => notify(e.message),
              )
            }
          >
            <X size={12} />
          </button>
        </div>
      )}
      {s.restarted && !agent && (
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
          {s.tools && (
            <button
              className={"tools-state " + s.tools.state}
              title={s.tools.detail}
              aria-label="Workspace tools details"
              aria-expanded={toolsOpen}
              onClick={() => setToolsOpen(!toolsOpen)}
            >
              {s.tools.state === "connected"
                ? "Tools: connected"
                : s.tools.state === "configured"
                  ? "Tools: waiting for client"
                  : s.tools.state === "unsupported"
                    ? "Tools: unavailable"
                    : "Tools: setup error"}
            </button>
          )}
          <button
            onClick={() => setTeamOpen(true)}
            title="Identity, connections and verified tool use"
          >
            Team
          </button>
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
      {toolsOpen && s.tools && (
        <div className="agent-tools-detail" role="status">
          {s.tools.detail}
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
      <div className="terminal-stage">
        <div className="terminal-surface" ref={container} />
        {s.state !== "running" && (
          <div className="terminal-start">
            <div className="start-card">
              <div className="start-symbol">
                <Play size={20} />
              </div>
              <strong>
                {launching || s.state === "starting"
                  ? "Opening session…"
                  : s.state === "error"
                    ? "Could not start session"
                    : s.state === "interrupted"
                      ? "Session needs recovery"
                      : agent
                        ? `${s.title} is stopped`
                        : "Terminal is stopped"}
              </strong>
              <p>
                {checkingId
                  ? "Checking exit output for the exact conversation ID…"
                  : s.error ||
                    (agent
                      ? previousConversation
                        ? "Resume the saved conversation using this instance’s delivery mode."
                        : "Launch the agent CLI. Sign-in is handled by the provider."
                      : "Start a fresh shell in your saved working folder.")}
              </p>
              {agent &&
                previousConversation &&
                !savedId &&
                agent.provider !== "generic" &&
                agent.provider !== "freebuff" && (
                  <label className="field">
                    Saved conversation ID
                    <input
                      aria-label="Saved conversation ID"
                      value={resumeId}
                      onChange={(e) => {
                        setResumeId(e.target.value);
                        setLaunchError("");
                      }}
                      placeholder="Paste the exact conversation ID"
                    />
                  </label>
                )}
              {needsId && identityNote && (
                <p className="identity-note">{identityNote}</p>
              )}
              {needsId && agent?.provider !== "freebuff" && (
                <button
                  className="browse-conversations"
                  onClick={() => setHistoryOpen(true)}
                >
                  <History size={14} />
                  Browse saved conversations
                </button>
              )}
              {launchError && (
                <div role="alert" className="session-launch-error">
                  {launchError}
                </div>
              )}
              {agent && (
                <button
                  className="primary"
                  disabled={launchBlocked || s.state === "starting"}
                  onClick={() =>
                    needsId && agent.provider === "freebuff"
                      ? setHistoryOpen(true)
                      : void run()
                  }
                >
                  <Play size={13} />
                  {needsId && agent.provider === "freebuff" ? (
                    "Choose a saved Freebuff chat"
                  ) : (
                    <>
                      {launching || s.state === "starting"
                        ? "Opening"
                        : previousConversation && agent.provider !== "generic"
                          ? "Resume"
                          : "Launch"}{" "}
                      {PROVIDER_LABELS[agent.provider] || "agent CLI"}
                      {previousConversation && agent.provider !== "generic"
                        ? " conversation"
                        : ""}
                    </>
                  )}
                </button>
              )}
              {agent &&
                previousConversation &&
                agent.provider !== "generic" && (
                  <button
                    className="quiet"
                    disabled={launching || checkingId || s.state === "starting"}
                    onClick={() => {
                      if (!confirmNew) {
                        setConfirmNew(true);
                        return;
                      }
                      void run("new");
                    }}
                  >
                    {confirmNew
                      ? "Confirm new conversation"
                      : "New conversation"}
                  </button>
                )}
              {agent?.provider !== "generic" && (
                <button
                  className={agent ? "quiet" : "primary"}
                  disabled={launching || s.state === "starting"}
                  onClick={() => void run("shell")}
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
      </div>
      {historyOpen && agent && (
        <ConversationHistory
          session={s}
          provider={agent.provider}
          close={() => setHistoryOpen(false)}
          refresh={refresh}
          notify={notify}
        />
      )}
      {teamOpen && agent && (
        <AgentTeam
          id={agent.id}
          close={() => setTeamOpen(false)}
          notify={notify}
        />
      )}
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
