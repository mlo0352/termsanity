import { useState } from "react";
import { Copy, Inbox, Pencil, RotateCcw, ShieldCheck } from "lucide-react";
import { rpc } from "./api";
import type { PromptBackup, Session } from "./types";
export default function InputRecovery({
  session,
  backups,
  draft,
  notify,
}: {
  session: Session;
  backups: PromptBackup[];
  draft?: { text: string; updatedAt: string };
  notify: (s: string) => void;
}) {
  const [editing, setEditing] = useState(""),
    [text, setText] = useState("");
  const items = backups.filter(
    (b) => b.sessionId === session.id && b.status !== "dismissed",
  );
  const pending = items.filter(
    (b) =>
      b.kind !== "submitted" && ["queued", "needs-review"].includes(b.status),
  );
  const history = items.filter((b) => !pending.includes(b));
  if (!draft?.text && !items.length) return null;
  async function run(fn: () => Promise<unknown>, done: string) {
    try {
      await fn();
      notify(done);
    } catch (e: any) {
      notify(e.message);
    }
  }
  const renderItems = (rows: PromptBackup[], sent = false) =>
    rows.slice(0, 30).map((b) => (
      <article key={b.id}>
        <div>
          <strong>
            {sent
              ? "Sent prompt"
              : b.kind === "queued"
                ? "Tab-queued prompt"
                : b.kind === "draft"
                  ? "Unsent draft"
                  : "Submitted prompt"}
          </strong>
          <span>
            {sent
              ? b.status === "completed"
                ? "Turn finished"
                : "Sent to CLI"
              : b.status === "needs-review"
                ? "Needs review"
                : b.status === "queued"
                  ? "Queued in CLI"
                  : "Sent to CLI"}
          </span>
        </div>
        {!sent && editing === b.id ? (
          <>
            <textarea
              aria-label="Edit saved prompt"
              value={text}
              rows={4}
              onChange={(e) => setText(e.target.value)}
            />
            <div>
              <button
                className="primary small"
                onClick={() =>
                  void run(async () => {
                    await rpc("prompt.update", { id: b.id, text });
                    setEditing("");
                  }, "Saved prompt updated")
                }
              >
                Save edit
              </button>
              <button onClick={() => setEditing("")}>Cancel</button>
            </div>
          </>
        ) : (
          <pre>{b.text}</pre>
        )}
        <small>{b.detail}</small>
        <div>
          <button
            onClick={() =>
              void navigator.clipboard
                .writeText(b.text)
                .catch((e) => notify(e.message))
            }
          >
            <Copy size={12} />
            Copy
          </button>
          {!sent && (
            <>
              <button
                onClick={() => {
                  setEditing(b.id);
                  setText(b.text);
                }}
              >
                <Pencil size={12} />
                Edit
              </button>
              <button
                title="Move this copy into the workspace prompt queue"
                onClick={() =>
                  void run(
                    () =>
                      rpc("outbox.add", {
                        sessionId: session.id,
                        text: b.text,
                      }),
                    "Held in the prompt queue. It survives restarts.",
                  )
                }
              >
                <Inbox size={12} />
                Hold in queue
              </button>
              {b.status === "needs-review" && (
                <button
                  title="Queue this copy again after review"
                  onClick={() =>
                    void run(async () => {
                      await rpc("outbox.add", {
                        sessionId: session.id,
                        text: b.text,
                      });
                      await rpc("prompt.dismiss", { id: b.id });
                    }, "Re-queued in the prompt queue")
                  }
                >
                  <RotateCcw size={12} />
                  Re-queue
                </button>
              )}
              <button
                onClick={() =>
                  void rpc("prompt.restore", { id: b.id })
                    .then(() =>
                      notify(
                        "Text restored into the CLI draft. Press Enter or Tab when ready.",
                      ),
                    )
                    .catch((e) => notify(e.message))
                }
              >
                Restore draft
              </button>
              <button
                title="Hide this backup. This does not cancel anything already queued or sent inside the CLI."
                onClick={() =>
                  void rpc("prompt.dismiss", { id: b.id }).catch((e) =>
                    notify(e.message),
                  )
                }
              >
                Dismiss saved copy
              </button>
            </>
          )}
        </div>
      </article>
    ));
  return (
    <details className="input-recovery">
      <summary title="Recover unsent drafts and Tab-queued prompts. Sent messages are kept separately in history and do not need dismissal.">
        <ShieldCheck size={12} />
        {pending.some((b) => b.status === "needs-review")
          ? "Unsent input needs review"
          : pending.length || draft?.text
            ? "Saved input"
            : "Input history"}
        <span>
          {draft?.text ? "CLI draft saved · " : ""}
          {pending.filter((b) => b.status === "queued").length} queued ·{" "}
          {history.length} sent
        </span>
      </summary>
      {draft?.text && (
        <article>
          <strong>Current CLI draft · saved</strong>
          <pre>{draft.text}</pre>
        </article>
      )}
      {renderItems(pending)}
      {history.length > 0 && (
        <details className="sent-input-history">
          <summary>Sent history · {history.length}</summary>
          {renderItems(history, true)}
        </details>
      )}
    </details>
  );
}
