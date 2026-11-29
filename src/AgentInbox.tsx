import { useRef, useState, useEffect } from "react";
import { Send, X, GitCompare, Inbox, ImagePlus, Paperclip } from "lucide-react";
import { rpc } from "./api";
import type {
  Agent,
  Attachment,
  Delivery,
  Session,
  ComposerDraft,
} from "./types";
import { attachmentForFile, insertText, useFileDrop } from "./attachments";
import ChangeSummary from "./ChangeSummary";
import { useNativePathDrop } from "./native-path-drop";
import { quotePath } from "./attachments";

export function deliveryLabel(d: Delivery) {
  return {
    queued: "Queued",
    sending: "Submitting",
    delivered: "Submitted · awaiting response",
    completed: "Answered",
    failed: "Failed",
    uncertain: "Needs review",
    cancelled: "Cancelled",
  }[d.status];
}

function withFiles(text: string, files: Attachment[]) {
  if (!files.length) return text;
  return (
    text + "\n\nAttached files:\n" + files.map((f) => "- " + f.path).join("\n")
  );
}

export default function AgentInbox({
  agent,
  session,
  deliveries,
  notify,
  draft,
}: {
  agent: Agent;
  session: Session;
  deliveries: Delivery[];
  notify: (message: string) => void;
  draft?: ComposerDraft;
}) {
  const storageKey = "termsanity.draft." + session.id;
  const initial = useRef<ComposerDraft | undefined>(undefined);
  if (!initial.current) {
    try {
      const local = JSON.parse(localStorage.getItem(storageKey) || "null");
      initial.current =
        local && (!draft || local.updatedAt > draft.updatedAt) ? local : draft;
    } catch {
      initial.current = draft;
    }
  }
  const [text, setText] = useState(initial.current?.text || ""),
    [files, setFiles] = useState<Attachment[]>(
      initial.current?.attachments || [],
    ),
    [summary, setSummary] = useState(false),
    [busy, setBusy] = useState(false),
    [uploading, setUploading] = useState(false);
  const key = useRef(initial.current?.requestId || crypto.randomUUID());
  const saving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const area = useRef<HTMLTextAreaElement>(null);
  const dropScope = useRef<HTMLDivElement>(null);
  useNativePathDrop(
    dropScope,
    (paths) => {
      const next = insertText(
        text,
        area.current?.selectionStart ?? text.length,
        area.current?.selectionEnd ?? text.length,
        paths.map(quotePath).join(" "),
      );
      edit(next.text);
      requestAnimationFrame(() => {
        area.current?.focus();
        area.current?.setSelectionRange(next.caret, next.caret);
      });
    },
    true,
  );
  const [saved, setSaved] = useState(!!initial.current?.text);

  function persist(value: string, next: Attachment[]) {
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        id: session.id,
        projectId: agent.projectId,
        text: value,
        attachments: next,
        requestId: key.current,
        updatedAt: new Date().toISOString(),
      }),
    );
    setSaved(false);
    clearTimeout(saving.current);
    saving.current = setTimeout(() => {
      void rpc("draft.save", {
        id: session.id,
        text: value,
        attachments: next,
        requestId: key.current,
        updatedAt: new Date().toISOString(),
      })
        .then(() => setSaved(true))
        .catch(() => {});
    }, 150);
  }

  function edit(value: string, next: Attachment[] = files) {
    setText(value);
    setFiles(next);
    key.current = crypto.randomUUID();
    persist(value, next);
  }

  async function addFiles(list: File[]) {
    if (!list.length) return;
    setUploading(true);
    const added: Attachment[] = [];
    for (const file of list.slice(0, 12)) {
      try {
        added.push(await attachmentForFile(file));
      } catch (e: any) {
        notify(e.message);
      }
    }
    setUploading(false);
    if (!added.length) return;
    const next = [...files, ...added].slice(0, 12);
    const insert = added
      .map((a) => (/\s/.test(a.path) ? `"${a.path}"` : a.path))
      .join("\n");
    const el = area.current;
    const caret = el?.selectionStart ?? text.length;
    const result = insertText(text, caret, el?.selectionEnd ?? caret, insert);
    edit(result.text, next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(result.caret, result.caret);
    });
  }

  async function pasteImage() {
    const { clipboardImage } = await import("./attachments");
    const file = await clipboardImage();
    if (!file) {
      notify("No image on the clipboard. Copy a screenshot first, then Alt+V.");
      return;
    }
    await addFiles([file]);
    notify("Image saved and its path added to the prompt");
  }

  const drop = useFileDrop((list) => void addFiles(list));

  async function submit() {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await rpc("message.send", {
        projectId: agent.projectId,
        to: agent.id,
        text: withFiles(text, files).slice(0, 32000),
        idempotencyKey: key.current,
      });
      key.current = crypto.randomUUID();
      clearTimeout(saving.current);
      localStorage.removeItem(storageKey);
      setSaved(false);
      setText("");
      setFiles([]);
    } catch (e: any) {
      notify(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function hold() {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await rpc("outbox.add", {
        sessionId: session.id,
        text,
        attachments: files,
      });
      clearTimeout(saving.current);
      localStorage.removeItem(storageKey);
      setText("");
      setFiles([]);
      notify("Prompt held in the workspace. It survives a reboot.");
    } catch (e: any) {
      notify(e.message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(
    () => () => {
      clearTimeout(saving.current);
      try {
        const pending = JSON.parse(localStorage.getItem(storageKey) || "null");
        if (pending) void rpc("draft.save", pending).catch(() => {});
      } catch {}
    },
    [storageKey],
  );

  const items = deliveries.filter(
    (d) => d.agentId === agent.id && d.status !== "cancelled",
  );
  const pending = items.filter((d) => d.status === "queued").length;

  return (
    <div
      className={"agent-inbox " + (drop.dragging ? "dragging" : "")}
      ref={dropScope}
      onDragOver={drop.onDragOver}
      onDragLeave={drop.onDragLeave}
      onDrop={drop.onDrop}
    >
      {drop.dragging && (
        <div className="drop-hint">
          <Paperclip size={14} />
          Drop to add the file path to this prompt
        </div>
      )}
      <div className="agent-compose">
        <textarea
          ref={area}
          aria-label="Message to agent"
          placeholder={
            agent.mode === "orchestrated"
              ? "Message this agent… (Alt+V pastes a screenshot)"
              : "Queue a message for this agent… (Alt+V pastes a screenshot)"
          }
          rows={1}
          maxLength={32000}
          value={text}
          onChange={(e) => edit(e.target.value)}
          onPaste={(e) => {
            const file = [...e.clipboardData.files][0];
            if (file) {
              e.preventDefault();
              void addFiles([file]);
            }
          }}
          onKeyDown={(e) => {
            if (e.altKey && e.code === "KeyV") {
              e.preventDefault();
              void pasteImage();
              return;
            }
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            // Shift+Enter stays a newline so multi-line prompts remain easy.
            if (e.shiftKey) return;
            e.preventDefault();
            if (e.ctrlKey) void hold();
            else void submit();
          }}
        />
        <button
          title="Send to the agent (Enter) · Ctrl+Enter holds it in the workspace"
          aria-label="Send message"
          disabled={!text.trim() || busy}
          onClick={() => void submit()}
        >
          <Send size={13} />
          {busy ? "Queuing…" : "Send"}
        </button>
      </div>
      {!!files.length && (
        <div className="attachment-chips">
          {files.map((f) => (
            <span key={f.path} className="attachment-chip" title={f.path}>
              <ImagePlus size={11} />
              {f.name}
              <button
                aria-label={`Remove ${f.name}`}
                onClick={() => {
                  const next = files.filter((x) => x.path !== f.path);
                  edit(text, next);
                }}
              >
                <X size={10} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="compose-tools">
        <button
          className="hold-button"
          title="Hold this prompt in the workspace until you are ready (Ctrl+Enter)"
          disabled={!text.trim() || busy || uploading}
          onClick={() => void hold()}
        >
          <Inbox size={11} />
          Hold
        </button>
        <button
          title="Review the files this agent changed"
          onClick={() => setSummary(true)}
        >
          <GitCompare size={11} />
          Changes
        </button>
        {(text || files.length) && (
          <small className="draft-save-state">
            {uploading
              ? "Saving attachment…"
              : saved
                ? "Draft saved"
                : "Draft kept on this computer"}
          </small>
        )}
      </div>
      {(items.length > 0 || agent.mode === "orchestrated") && (
        <details className="delivery-list">
          <summary>
            {pending > 0 ? `${pending} queued · ` : ""}
            {agent.mode === "orchestrated"
              ? session.cli?.detail || "Waiting for the CLI to start"
              : "Manual CLI · queued prompts are held"}
            {items[0] ? ` · ${deliveryLabel(items[0])}` : ""}
          </summary>
          {items.slice(0, 15).map((d) => (
            <article className={"delivery-item " + d.status} key={d.id}>
              <div>
                <strong>{d.kind === "task" ? "Task" : "Message"}</strong>
                <span>{deliveryLabel(d)}</span>
                <time>
                  {new Date(d.createdAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </time>
              </div>
              <pre>{d.text}</pre>
              {d.error && <p className="delivery-error">{d.error}</p>}
              {d.result && (
                <details>
                  <summary>Agent response</summary>
                  <pre>{d.result}</pre>
                </details>
              )}
              <div className="delivery-actions">
                <button onClick={() => setSummary(true)}>
                  <GitCompare size={12} />
                  Review changes
                </button>
                {d.status === "delivered" && (
                  <button
                    title="Use this when the CLI never reported a response, so the task can be retried"
                    onClick={() =>
                      void rpc("delivery.review", { id: d.id })
                        .then(() =>
                          notify(
                            "Marked for review. Check the terminal, then retry.",
                          ),
                        )
                        .catch((e) => notify(e.message))
                    }
                  >
                    Mark for review
                  </button>
                )}
                {["uncertain", "failed"].includes(d.status) && (
                  <button
                    onClick={() =>
                      void rpc("delivery.retry", { id: d.id }).catch((e) =>
                        notify(e.message),
                      )
                    }
                  >
                    Retry after reviewing terminal
                  </button>
                )}
              </div>
            </article>
          ))}
        </details>
      )}
      {summary && (
        <ChangeSummary
          projectId={agent.projectId}
          agentId={agent.id}
          title={agent.name}
          close={() => setSummary(false)}
          notify={notify}
        />
      )}
    </div>
  );
}
