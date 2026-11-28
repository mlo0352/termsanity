import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { Download, RefreshCw, ExternalLink } from "lucide-react";
import { rpc, openExternal } from "./api";
import { VERSION } from "../service/version";
type Channel = { version: string; configured: boolean; endpoint?: string };
export default function UpdatesSection() {
  const [channel, setChannel] = useState<Channel>({
    version: VERSION,
    configured: false,
  });
  const [state, setState] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [available, setAvailable] = useState<{ version: string; notes?: string }>(),
    [backup, setBackup] = useState("");
  const update = useRef<Update | null>(null);
  useEffect(() => {
    let active = true;
    if (isTauri())
      void invoke<Channel>("update_channel")
        .then((v) => {
          if (active) setChannel(v);
        })
        .catch((e) => {
          if (active) setError(String(e));
        });
    return () => {
      active = false;
      void update.current?.close().catch(() => {});
    };
  }, []);
  async function find() {
    setBusy(true);
    setError("");
    setState("Checking for updates…");
    setAvailable(undefined);
    try {
      await update.current?.close();
      update.current = null;
      const next = await check({ timeout: 15000 });
      update.current = next;
      if (next) {
        setAvailable({ version: next.version, notes: next.body });
        setState("Update available");
      } else setState("You’re up to date.");
    } catch (e) {
      setError("Could not check for updates. " + String(e));
      setState("");
    } finally {
      setBusy(false);
    }
  }
  async function install() {
    const next = update.current;
    if (!next) return;
    setBusy(true);
    setError("");
    setState("Downloading signed update…");
    let received = 0,
      total = 0;
    try {
      await next.download(
        (event) => {
          if (event.event === "Started") total = event.data.contentLength || 0;
          if (event.event === "Progress") {
            received += event.data.chunkLength;
            setState(
              total
                ? `Downloading… ${Math.round((received * 100) / total)}%`
                : `Downloading… ${Math.round(received / 1024)} KB`,
            );
          }
        },
        { timeout: 120000 },
      );
      setState("Signature verified. Backing up workspace…");
      const prepared = await rpc<{ backup: string }>("update.prepare");
      setBackup(prepared.backup);
      setState("Installing update…");
      await next.install({ restartAfterInstall: true });
      await relaunch();
    } catch (e) {
      setError("Update was not installed. " + String(e));
      setState("");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="settings-section updates-section">
      <h3>About & updates</h3>
      <p>TermSanity {channel.version}</p>
      <p className="muted">
        Signed updates from GitHub Releases. Live terminal processes stay
        running.
      </p>
      {!isTauri() ? (
        <p>Update checks are available in the desktop app.</p>
      ) : !channel.configured ? (
        <p>This build has no signed update channel configured.</p>
      ) : null}
      <div className="settings-actions">
        <button
          disabled={busy || !channel.configured}
          onClick={() => void find()}
          aria-label="Check for updates"
        >
          <RefreshCw size={14} />
          Check for updates
        </button>
        <button
          onClick={() =>
            void openExternal("https://github.com/mlo0352/termsanity/releases")
          }
        >
          <ExternalLink size={13} />
          Releases
        </button>
      </div>
      {state && <p role="status">{state}</p>}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {available && (
        <div className="available-update">
          <strong>TermSanity {available.version}</strong>
          {available.notes && <pre>{available.notes}</pre>}
          <p>
            Installing restarts the app. Stop project tests and browser panes
            first; terminal sessions are retained.
          </p>
          <button
            className="primary"
            disabled={busy}
            onClick={() => void install()}
          >
            <Download size={14} />
            Install update
          </button>
        </div>
      )}
      {backup && <p className="data-path">Workspace backup: {backup}</p>}
    </div>
  );
}
