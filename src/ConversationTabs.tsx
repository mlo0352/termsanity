import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { rpc } from "./api";
import type { Agent, Session } from "./types";
import type { ConversationList } from "./conversation-types";
export default function ConversationTabs({
  session,
  agent,
  history,
  refresh,
  notify,
}: {
  session: Session;
  agent: Agent;
  history: () => void;
  refresh: () => Promise<void>;
  notify: (s: string) => void;
}) {
  const [data, setData] = useState<ConversationList | null>(null),
    [busy, setBusy] = useState(false);
  const current = agent.nativeSessionId || session.conversation?.nativeId;
  useEffect(() => {
    let disposed = false;
    void rpc<ConversationList>("session.conversations", { id: session.id })
      .then((v) => {
        if (!disposed) setData(v);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [session.id, session.conversationCount, current]);
  const supported =
    !!session.localProfileId ||
    ["codex", "claude", "free-pi"].includes(agent.provider);
  const chats = [...(data?.recorded || [])].sort(
    (a, b) =>
      a.firstSeenAt.localeCompare(b.firstSeenAt) ||
      a.nativeId.localeCompare(b.nativeId),
  );
  if (!supported && !data?.recorded.length) return null;
  return (
    <div
      className="conversation-tabs"
      role="group"
      aria-label="Agent conversations"
    >
      {chats.map((chat, i) => (
        <button
          className={chat.nativeId === current ? "active" : ""}
          key={chat.nativeId}
          disabled={
            busy ||
            (chat.nativeId !== current &&
              (agent.mode !== "human_takeover" ||
                (session.state === "running" &&
                  session.cli?.state !== "ready")))
          }
          title={
            (chat.title || "Saved chat") +
            " · " +
            chat.nativeId +
            (chat.nativeId !== current ? " · Resume this exact chat here" : "")
          }
          onClick={() => {
            if (chat.nativeId === current) return;
            setBusy(true);
            void rpc("session.switchChat", {
              id: session.id,
              nativeId: chat.nativeId,
            })
              .then(refresh)
              .catch((e) => notify(e.message))
              .finally(() => setBusy(false));
          }}
        >
          <span>{chat.title || `Chat ${i + 1}`}</span>
        </button>
      ))}
      {!current && <span className="current-chat">New chat</span>}
      {supported && (
        <button
          title="Start a new conversation in this agent. Its routing ID stays the same. Switch to Manual CLI first."
          aria-label="New chat in this agent"
          disabled={
            busy ||
            agent.mode !== "human_takeover" ||
            (session.state === "running" && session.cli?.state !== "ready")
          }
          onClick={() => {
            setBusy(true);
            void rpc("session.newChat", { id: session.id })
              .then(refresh)
              .catch((e) => notify(e.message))
              .finally(() => setBusy(false));
          }}
        >
          <Plus size={12} />
          New
        </button>
      )}
    </div>
  );
}
