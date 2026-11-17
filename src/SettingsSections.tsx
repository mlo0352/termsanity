import { useEffect, useState } from "react";
import {
  Bell,
  Volume2,
  Lock,
  Unlock,
  RefreshCw,
  Moon,
  Sun,
  Monitor,
  Scissors,
  Mail,
  MessageSquare,
  Smartphone,
  Database,
  Bot,
} from "lucide-react";
import { rpc } from "./api";
import type { Snapshot } from "./types";

type Base = {
  data: Snapshot;
  notify: (s: string) => void;
  refresh: () => Promise<void>;
};

function useUpdate({ notify, refresh }: Pick<Base, "notify" | "refresh">) {
  const [busy, setBusy] = useState(false);
  async function update(patch: any, done?: string) {
    setBusy(true);
    try {
      await rpc("settings.update", patch);
      await refresh();
      if (done) notify(done);
    } catch (e: any) {
      notify(e.message);
    } finally {
      setBusy(false);
    }
  }
  return { busy, update };
}

export function AppearanceSection({ data, notify, refresh }: Base) {
  const { busy, update } = useUpdate({ notify, refresh });
  const theme = data.settings.theme;
  const [size, setSize] = useState(
    String(data.settings.terminal.fontSize),
  );
  useEffect(
    () => setSize(String(data.settings.terminal.fontSize)),
    [data.settings.terminal.fontSize],
  );
  function commit() {
    const next = Math.min(22, Math.max(8, Number(size) || 12.5));
    setSize(String(next));
    if (next !== data.settings.terminal.fontSize)
      void update({ terminal: { fontSize: next } });
  }
  return (
    <div className="settings-section">
      <h3>Appearance</h3>
      <div className="theme-picker" role="radiogroup" aria-label="Theme">
        {(
          [
            ["dark", "Dark", Moon],
            ["light", "Light", Sun],
            ["system", "Match Windows", Monitor],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            role="radio"
            aria-checked={theme === id}
            className={theme === id ? "active" : ""}
            disabled={busy}
            onClick={() => void update({ theme: id }, `Theme: ${label}`)}
          >
            <Icon size={15} />
            {label}
          </button>
        ))}
      </div>
      <div className="form-row">
        <label className="field">
          Terminal font size
          <input
            type="number"
            min={8}
            max={22}
            step={0.5}
            value={size}
            disabled={busy}
            onChange={(e) => setSize(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
            }}
          />
          <small>
            Ctrl + and Ctrl − zoom while a terminal is focused; Ctrl 0 returns
            to the default.
          </small>
        </label>
      </div>
      <p>
        Light mode changes the whole shell, including dialogs, the search pages
        and the terminal palette. Agent CLIs keep their own colors.
      </p>
    </div>
  );
}

export function NotificationsSection({ data, notify, refresh }: Base) {
  const { busy, update } = useUpdate({ notify, refresh });
  const n = data.settings.notifications;
  const toggle = (
    key: "enabled" | "toast" | "sound" | "autoOpenNeedsYou",
    label: string,
    help: string,
  ) => (
    <label className="toggle-field">
      <input
        type="checkbox"
        checked={n[key]}
        disabled={busy}
        onChange={(e) =>
          void update(
            { notifications: { [key]: e.target.checked } },
            `${label} ${e.target.checked ? "on" : "off"}`,
          )
        }
      />
      <span>
        {label}
        <small>{help}</small>
      </span>
    </label>
  );
  return (
    <div className="settings-section">
      <h3>
        <Bell size={13} /> Notifications
      </h3>
      {toggle(
        "enabled",
        "Notify me about agents",
        "Master switch. Off means silence from every channel.",
      )}
      <div className={n.enabled ? "" : "settings-disabled"}>
        {toggle(
          "toast",
          "Windows popup when an agent finishes",
          "A real Windows toast for completed work, approvals and review items.",
        )}
        {toggle(
          "sound",
          "Play a sound",
          "Runs alongside the CLI's own bell. Works while the window is minimized.",
        )}
        <div className="sound-row">
          <label className="field">
            Sound file
            <div className="path-field">
              <input
                value={n.soundPath}
                placeholder="Default chime (drag a .wav or .mp3 here)"
                aria-label="Notification sound file"
                onChange={(e) =>
                  void update({ notifications: { soundPath: e.target.value } })
                }
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const file = e.dataTransfer.files[0];
                  const path = (file as any)?.path as string | undefined;
                  if (path)
                    void update({ notifications: { soundPath: path } }, "Sound set");
                  else notify("Drop the sound file while running the desktop app.");
                }}
              />
              <button
                disabled={busy}
                onClick={() => void rpc("notify.test", { sound: true })}
                title="Preview popup and sound"
              >
                <Volume2 size={14} />
                Test
              </button>
            </div>
            <small>
              Leave blank for the built-in chime. Any .wav or .mp3 path works.
            </small>
          </label>
        </div>
        {toggle(
          "autoOpenNeedsYou",
          "Pop the Needs-you panel over everything",
          "Opens when a new approval, finished task or held prompt appears.",
        )}
      </div>
      <div className="channels">
        <div className="menu-label">AWAY FROM THIS COMPUTER · COMING SOON</div>
        {(
          [
            ["push", "Push to phone", Smartphone],
            ["email", "Email", Mail],
            ["sms", "Text message", MessageSquare],
          ] as const
        ).map(([key, label, Icon]) => (
          <label key={key} className="channel">
            <input
              type="checkbox"
              checked={n.channels[key]}
              disabled
              aria-label={label}
            />
            <Icon size={14} />
            <span>{label}</span>
            <small>Not built yet</small>
          </label>
        ))}
        <p>
          These switches are placeholders for the delivery you will configure
          later. Nothing is sent off this machine today.
        </p>
      </div>
    </div>
  );
}

export function RetentionSection({ data, notify, refresh }: Base) {
  const { busy, update } = useUpdate({ notify, refresh });
  const r = data.settings.retention;
  const [stats, setStats] = useState<any>(null);
  async function loadStats() {
    try {
      const value = await rpc("chats.sources");
      setStats({ ...value.stats, sources: value.sources?.length });
    } catch (e: any) {
      notify(e.message);
    }
  }
  return (
    <div className="settings-section">
      <h3>
        <Scissors size={13} /> Retention
      </h3>
      <p>
        History is small and cheap to keep. The real cost of a long archive is
        search latency, which is why the limit is your call.
      </p>
      <div className="form-row">
        <label className="field">
          Activity and terminal output
          <select
            value={r.days}
            disabled={busy}
            onChange={(e) =>
              void update(
                { retention: { days: Number(e.target.value) } },
                "Retention updated",
              )
            }
          >
            {[0, 7, 30, 90, 365, 3650].map((d) => (
              <option key={d} value={d}>
                {d === 0 ? "Keep everything" : `${d} days`}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Agent chat transcripts
          <select
            value={r.chatDays}
            disabled={busy}
            onChange={(e) =>
              void update(
                { retention: { chatDays: Number(e.target.value) } },
                "Transcript retention updated",
              )
            }
          >
            {[0, 30, 90, 365, 3650].map((d) => (
              <option key={d} value={d}>
                {d === 0 ? "Keep everything" : `${d} days`}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="settings-actions">
        <button onClick={() => void loadStats()}>
          <Database size={14} />
          Measure archive
        </button>
        <button
          onClick={() =>
            void rpc("retention.apply")
              .then((r: any) =>
                notify(
                  `Removed ${r.deletedEvents} events, ${r.deletedChats} transcripts, ${r.deletedOutputs} saved outputs`,
                ),
              )
              .catch((e) => notify(e.message))
          }
        >
          <Scissors size={14} />
          Prune now
        </button>
      </div>
      {stats && (
        <div className="archive-stats">
          <span>{stats.events} events</span>
          <span>{stats.chats} transcripts</span>
          <span>{stats.chatFiles} files</span>
          <span>{stats.outbox} held prompts</span>
          {stats.oldestEvent && (
            <span>oldest {new Date(stats.oldestEvent).toLocaleDateString()}</span>
          )}
        </div>
      )}
    </div>
  );
}

export function PrivacySection({ data, notify, refresh }: Base) {
  const [password, setPassword] = useState(""),
    [confirm, setConfirm] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const vault = data.vault;
  async function run(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError("");
    try {
      await fn();
      setPassword("");
      setConfirm("");
      await refresh();
      notify(done);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="settings-section">
      <h3>
        {vault.configured ? <Lock size={13} /> : <Unlock size={13} />} History
        password
      </h3>
      <p>
        Encrypts the archive — activity history, planning notes and indexed
        agent transcripts — with a key derived from your password. Terminal
        replay and recovery data stay readable so a reboot never loses a shell.
      </p>
      {!vault.configured ? (
        <>
          <div className="form-row">
            <label className="field">
              New password
              <input
                type="password"
                value={password}
                autoComplete="new-password"
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <label className="field">
              Confirm
              <input
                type="password"
                value={confirm}
                autoComplete="new-password"
                onChange={(e) => setConfirm(e.target.value)}
              />
            </label>
          </div>
          <div className="info-box">
            <Lock size={15} />
            <span>
              There is no recovery key. If you forget this password the archived
              history stays encrypted and unreadable. Terminals, tasks and
              queued prompts keep working.
            </span>
          </div>
          <div className="settings-actions">
            <button
              className="primary"
              disabled={busy || password.length < 8 || password !== confirm}
              onClick={() =>
                void run(
                  () => rpc("vault.setup", { password }),
                  "History encrypted. Keep this password somewhere safe.",
                )
              }
            >
              <Lock size={14} />
              Encrypt history
            </button>
          </div>
        </>
      ) : vault.unlocked ? (
        <>
          <div className="settings-actions">
            <button disabled={busy} onClick={() => void run(() => rpc("vault.lock"), "History locked")}>
              <Lock size={14} />
              Lock now
            </button>
            <button
              disabled={busy || !password}
              onClick={() =>
                void run(
                  () => rpc("vault.remove", { password }),
                  "Password removed. History is stored in the clear.",
                )
              }
            >
              <Unlock size={14} />
              Remove password
            </button>
          </div>
          <label className="field">
            Confirm password to remove
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        </>
      ) : (
        <>
          <div className="settings-actions">
            <input
              type="password"
              aria-label="History password"
              placeholder="History password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter")
                  void run(() => rpc("vault.unlock", { password }), "History unlocked");
              }}
            />
            <button
              className="primary"
              disabled={busy || !password}
              onClick={() =>
                void run(() => rpc("vault.unlock", { password }), "History unlocked")
              }
            >
              <Unlock size={14} />
              Unlock
            </button>
          </div>
        </>
      )}
      {error && <div className="form-error">{error}</div>}
    </div>
  );
}

export function ChatSourcesSection({ data, notify, refresh }: Base) {
  const { busy, update } = useUpdate({ notify, refresh });
  const [sources, setSources] = useState<
    { id: string; name: string; available: boolean; documents: number }[]
  >([]);
  const [indexing, setIndexing] = useState(false);
  async function load() {
    try {
      const value = await rpc("chats.sources");
      setSources(value.sources || []);
      setIndexing(!!value.indexing);
    } catch (e: any) {
      notify(e.message);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  return (
    <div className="settings-section">
      <h3>
        <Bot size={13} /> Agent transcript index
      </h3>
      <label className="toggle-field">
        <input
          type="checkbox"
          checked={data.settings.chatIndex.enabled}
          disabled={busy}
          onChange={(e) =>
            void update(
              { chatIndex: { enabled: e.target.checked } },
              e.target.checked ? "Transcript indexing on" : "Transcript indexing off",
            )
          }
        />
        <span>
          Index chat transcripts already on this computer
          <small>
            Read-only. Files are never modified, and nothing is uploaded.
          </small>
        </span>
      </label>
      <div className="source-list">
        {sources.map((s) => (
          <label key={s.id} className="source-row">
            <input
              type="checkbox"
              checked={data.settings.chatIndex.sources[s.id] !== false}
              disabled={busy || !data.settings.chatIndex.enabled}
              onChange={(e) =>
                void update({
                  chatIndex: {
                    sources: { ...data.settings.chatIndex.sources, [s.id]: e.target.checked },
                  },
                })
              }
            />
            <span className={"dot " + (s.available ? "green" : "")} />
            <span>{s.name}</span>
            <small>
              {s.available
                ? `${s.documents} transcript${s.documents === 1 ? "" : "s"} indexed`
                : "folder not found"}
            </small>
          </label>
        ))}
      </div>
      <div className="settings-actions">
        <button
          disabled={busy || indexing}
          onClick={() =>
            void rpc("chats.reindex")
              .then((r: any) => {
                notify(
                  `Indexed ${r.documents} new transcript${r.documents === 1 ? "" : "s"} from ${r.files} files`,
                );
                void load();
              })
              .catch((e) => notify(e.message))
          }
        >
          <RefreshCw size={14} />
          {indexing ? "Indexing…" : "Reindex now"}
        </button>
      </div>
    </div>
  );
}
