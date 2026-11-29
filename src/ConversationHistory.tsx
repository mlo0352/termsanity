import { useEffect, useState } from "react";
import { Copy, FolderOpen, History, RefreshCw, Search } from "lucide-react";
import UtilityDialog from "./UtilityDialog";
import { rpc } from "./api";
import type { Session } from "./types";
import type {
  ConversationList,
  NativeConversation,
} from "./conversation-types";

export default function ConversationHistory({
  session,
  provider,
  close,
  refresh,
  notify,
}: {
  session: Session;
  provider: string;
  close: () => void;
  refresh: () => Promise<void>;
  notify: (text: string) => void;
}) {
  const [scope, setScope] = useState<"recorded" | "folder" | "machine">(
    session.conversation?.nativeId
      ? "recorded"
      : provider === "codex" || provider === "freebuff"
        ? "folder"
        : "recorded",
  );
  const [query, setQuery] = useState(""),
    [offset, setOffset] = useState(0),
    [tick, setTick] = useState(0);
  const [data, setData] = useState<ConversationList | null>(null),
    [selected, setSelected] = useState("");
  const [preview, setPreview] = useState<{
    conversation: NativeConversation;
    messages: { role: string; text: string }[];
  } | null>(null);
  const [loading, setLoading] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [previewError, setPreviewError] = useState("");
  const [originalFolder, setOriginalFolder] = useState(false);
  const running = ["running", "starting"].includes(session.state);
  useEffect(() => {
    let disposed = false;
    const timer = setTimeout(() => {
      setLoading(true);
      setError("");
      void rpc<ConversationList>("session.conversations", {
        id: session.id,
        scope,
        query,
        offset,
      })
        .then((d) => {
          if (!disposed) setData(d);
        })
        .catch((e) => {
          if (!disposed) setError(e.message);
        })
        .finally(() => {
          if (!disposed) setLoading(false);
        });
    }, 120);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [session.id, scope, query, offset, tick, session.conversation?.nativeId]);
  useEffect(() => {
    if (!running && !preview?.conversation.active) return;
    const timer = setInterval(() => setTick((t) => t + 1), 2500);
    return () => clearInterval(timer);
  }, [running, preview?.conversation.active]);
  useEffect(() => {
    setPreview(null);
    setPreviewError("");
    setOriginalFolder(false);
    if (!selected || !["codex", "freebuff"].includes(provider)) return;
    let disposed = false;
    void rpc<any>("session.conversationPreview", {
      id: session.id,
      nativeId: selected,
    })
      .then((value) => {
        if (!disposed) setPreview(value);
      })
      .catch((e) => {
        if (!disposed) setPreviewError(e.message);
      });
    return () => {
      disposed = true;
    };
  }, [selected, session.id, provider, tick, session.state]);
  const items =
    scope === "recorded"
      ? data?.recorded.map((r) => ({
          nativeId: r.nativeId,
          title: r.title || r.nativeId,
          preview: r.preview || "",
          cwd: r.cwd || session.cwd,
          updatedAt: r.lastSeenAt,
          recorded: true,
        })) || []
      : data?.found.map((r) => ({
          ...r,
          recorded: !!data.recorded.find((c) => c.nativeId === r.nativeId),
        })) || [];
  async function useConversation(resume: boolean) {
    setBusy(true);
    setError("");
    try {
      await rpc("session.selectConversation", {
        id: session.id,
        nativeId: selected,
        useOriginalFolder: originalFolder,
      });
      if (resume)
        await rpc("session.launchAgent", {
          id: session.id,
          nativeId: selected,
          intent: "resume",
        });
      await refresh();
      close();
      notify(
        resume
          ? "Resuming the selected conversation"
          : "Conversation saved to this tab",
      );
    } catch (e: any) {
      setError(e.message);
      await refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <UtilityDialog
      title="Conversation history"
      close={() => {
        if (!busy) close();
      }}
    >
      <div className="conversation-history-tools">
        <select
          aria-label="Conversation source"
          value={scope}
          onChange={(e) => {
            setScope(e.target.value as typeof scope);
            setOffset(0);
          }}
        >
          <option value="recorded">Recorded in this terminal</option>
          {["codex", "freebuff"].includes(provider) && (
            <>
              <option value="folder">
                {provider === "freebuff" ? "Freebuff" : "Codex"} chats in this
                folder
              </option>
              {provider === "codex" && (
                <option value="machine">All Codex chats on this machine</option>
              )}
            </>
          )}
        </select>
        <div>
          <Search size={13} />
          <input
            aria-label="Search conversations"
            placeholder="Search title, message or ID"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setOffset(0);
            }}
          />
        </div>
        <button
          aria-label="Refresh conversations"
          disabled={loading}
          onClick={() => setTick((t) => t + 1)}
        >
          <RefreshCw size={14} />
        </button>
      </div>
      {scope !== "recorded" && (
        <p className="setup-privacy">
          Choose the chat to recover. A matching folder does not automatically
          link a conversation to this terminal.
        </p>
      )}
      <div className="conversation-browser">
        <div
          className="conversation-results"
          role="listbox"
          aria-label="Saved conversations"
        >
          {items.map((item) => (
            <button
              key={item.nativeId}
              role="option"
              aria-selected={selected === item.nativeId}
              onClick={() => setSelected(item.nativeId)}
            >
              <strong>{item.title}</strong>
              <small>
                {item.nativeId === data?.current
                  ? running
                    ? "Current conversation"
                    : "Selected for this tab"
                  : item.recorded
                    ? "Recorded here"
                    : "Found on this machine"}
                {item.updatedAt
                  ? " · " + new Date(item.updatedAt).toLocaleString()
                  : ""}
              </small>
              <span>{item.preview}</span>
              <code>{item.nativeId}</code>
            </button>
          ))}
          {!items.length && (
            <p className="setup-privacy">
              {loading
                ? "Loading conversations…"
                : scope === "recorded"
                  ? "No conversations have been recorded for this terminal yet."
                  : data?.available === false
                    ? "Local chat history could not be read."
                    : "No matching conversations."}
            </p>
          )}
        </div>
        <div className="conversation-preview">
          {selected ? (
            <>
              <div className="conversation-preview-id">
                <code>{selected}</code>
                <button
                  aria-label="Copy selected conversation ID"
                  title="Copy conversation ID"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(selected)
                      .then(() => notify("Conversation ID copied"))
                      .catch((e) => setError(e.message))
                  }
                >
                  <Copy size={13} />
                </button>
              </div>
              {preview?.conversation && (
                <>
                  <strong>{preview.conversation.title}</strong>
                  <p className="conversation-folder">
                    <FolderOpen size={12} />
                    <span>
                      {preview.conversation.cwd.replace(/^\\\\\?\\/, "")}
                    </span>
                  </p>
                </>
              )}
              {previewError && <p className="setup-privacy">{previewError}</p>}
              {preview?.conversation.active && (
                <p className="setup-privacy">
                  This chat is open in another process. That terminal keeps
                  running.
                </p>
              )}
              {preview?.conversation.resumeDetail && (
                <p className="form-error">
                  {preview.conversation.resumeDetail}
                </p>
              )}
              {preview?.messages.length ? (
                preview.messages.map((m, i) => (
                  <article key={i}>
                    <small>{m.role}</small>
                    <pre>{m.text}</pre>
                  </article>
                ))
              ) : preview?.conversation.preview ? (
                <article>
                  <small>First message</small>
                  <pre>{preview.conversation.preview}</pre>
                </article>
              ) : (
                <p className="setup-privacy">
                  {preview
                    ? "No message preview is available for this conversation yet."
                    : ["codex", "freebuff"].includes(provider) && !previewError
                      ? "Loading preview…"
                      : "Copy this ID or select it to resume the saved chat."}
                </p>
              )}
            </>
          ) : (
            <div className="conversation-pick-empty">
              <History size={24} />
              <p>Select a conversation to preview it.</p>
            </div>
          )}
        </div>
      </div>
      {scope !== "recorded" && (
        <div className="conversation-pages">
          <button
            disabled={!offset || loading}
            onClick={() => setOffset(Math.max(0, offset - 60))}
          >
            Previous
          </button>
          <span>
            {offset + 1}–{offset + items.length}
          </span>
          <button
            disabled={!data?.more || loading}
            onClick={() => setOffset(offset + 60)}
          >
            Next
          </button>
        </div>
      )}
      {selected && provider === "codex" && preview?.conversation.cwd && (
        <label className="checkbox-field">
          <input
            type="checkbox"
            checked={originalFolder}
            disabled={running || busy}
            onChange={(e) => setOriginalFolder(e.target.checked)}
          />
          Use the conversation's original working folder
        </label>
      )}
      <p className="setup-privacy">
        {running
          ? "This agent keeps running while you browse. Stop it before selecting another conversation here."
          : originalFolder
            ? "The selected chat will resume in its original folder."
            : `Resume folder: ${session.lastCwd || session.cwd}`}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="project-dialog-actions">
        <button disabled={busy} onClick={close}>
          Close
        </button>
        <button
          disabled={
            !selected ||
            running ||
            busy ||
            !!preview?.conversation.active ||
            preview?.conversation.resumable === false ||
            !!previewError
          }
          onClick={() => void useConversation(false)}
        >
          Use this conversation
        </button>
        <button
          className="primary"
          disabled={
            !selected ||
            running ||
            busy ||
            !!preview?.conversation.active ||
            preview?.conversation.resumable === false ||
            !!previewError
          }
          onClick={() => void useConversation(true)}
        >
          {busy ? "Opening…" : "Resume here"}
        </button>
      </div>
    </UtilityDialog>
  );
}
