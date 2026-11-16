import { useState } from "react";
import { Copy, Pencil, Play, RotateCcw, Trash2, Inbox, Image } from "lucide-react";
import { rpc } from "./api";
import type { OutboxItem, Session } from "./types";

/**
 * Held prompts survive restarts and crashes. They are visible, editable and
 * explicitly re-queued — never silently replayed into a CLI.
 */
export default function PromptQueue({
  session,
  outbox,
  notify,
  refresh,
}: {
  session: Session;
  outbox: OutboxItem[];
  notify: (s: string) => void;
  refresh: () => Promise<void>;
}) {
  const items = outbox
    .filter((o) => o.sessionId === session.id && o.status !== "dismissed")
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const [editing, setEditing] = useState(""),
    [text, setText] = useState("");
  if (!items.length) return null;
  const pending = items.filter((o) => o.status !== "sent").length;

  async function save(id: string) {
    try {
      await rpc("outbox.update", { id, text });
      setEditing("");
      await refresh();
      notify("Held prompt updated");
    } catch (e: any) {
      notify(e.message);
    }
  }
  return (
    <details className="prompt-queue" open={pending > 0}>
      <summary>
        <Inbox size={12} />
        Prompt queue
        <span>
          {pending} held · {items.filter((o) => o.status === "sent").length} sent
        </span>
      </summary>
      <p>
        These prompts live in the workspace database, not just in the terminal.
        After a crash or reboot they are still here to edit, copy or send.
      </p>
      {items.slice(0, 40).map((o) => (
        <article key={o.id} className={"outbox-item " + o.status}>
          <div className="outbox-meta">
            <strong>
              {o.status === "sent"
                ? "Sent"
                : o.status === "interrupted"
                  ? "Interrupted — needs you"
                  : o.status === "sending"
                    ? "Submitting"
                    : "Held"}
            </strong>
            <time>
              {new Date(o.updatedAt).toLocaleString([], {
                dateStyle: "short",
                timeStyle: "short",
              })}
            </time>
          </div>
          {editing === o.id ? (
            <>
              <textarea
                value={text}
                aria-label="Edit held prompt"
                onChange={(e) => setText(e.target.value)}
                rows={4}
              />
              <div className="outbox-actions">
                <button className="primary small" onClick={() => void save(o.id)}>
                  Save
                </button>
                <button onClick={() => setEditing("")}>Cancel</button>
              </div>
            </>
          ) : (
            <pre>{o.text}</pre>
          )}
          {!!o.attachments?.length && (
            <div className="outbox-attachments">
              {o.attachments.map((a) => (
                <span key={a.path} title={a.path}>
                  <Image size={11} />
                  {a.name}
                </span>
              ))}
            </div>
          )}
          {o.error && <p className="delivery-error">{o.error}</p>}
          <div className="outbox-actions">
            {session.agentId && o.status !== "sent" && (
              <button
                className="primary small"
                onClick={() =>
                  void rpc("outbox.send", { id: o.id })
                    .then(() => refresh())
                    .then(() => notify("Prompt queued for the agent"))
                    .catch((e) => notify(e.message))
                }
              >
                <Play size={11} />
                Send to agent
              </button>
            )}
            {o.status === "interrupted" && (
              <button
                onClick={() =>
                  void rpc("outbox.requeue", { id: o.id })
                    .then(() => refresh())
                    .then(() => notify("Held prompt re-queued"))
                    .catch((e) => notify(e.message))
                }
              >
                <RotateCcw size={11} />
                Re-queue
              </button>
            )}
            <button
              onClick={() => {
                setEditing(o.id);
                setText(o.text);
              }}
            >
              <Pencil size={11} />
              Edit
            </button>
            <button
              onClick={() =>
                void navigator.clipboard
                  .writeText(o.text)
                  .then(() => notify("Prompt copied"))
                  .catch((e) => notify(e.message))
              }
            >
              <Copy size={11} />
              Copy
            </button>
            <button
              className="danger"
              aria-label="Delete held prompt"
              onClick={() =>
                void rpc("outbox.remove", { id: o.id })
                  .then(() => refresh())
                  .catch((e) => notify(e.message))
              }
            >
              <Trash2 size={11} />
            </button>
          </div>
        </article>
      ))}
    </details>
  );
}
