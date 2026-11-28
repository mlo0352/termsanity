import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Camera,
  ClipboardPaste,
  FolderOpen,
  Images,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { rpc, onMessage } from "./api";
import type { BrowserAssets, BrowserShot } from "./types";
export default function BrowserFiles({
  id,
  active,
  notify,
  handoff,
}: {
  id: string;
  active: boolean;
  notify: (s: string) => void;
  handoff?: (text: string, source: string) => void;
}) {
  const [assets, setAssets] = useState<BrowserAssets>({
      shots: [],
      downloads: [],
    }),
    [shown, setShown] = useState(false),
    [preview, setPreview] = useState<{ dataUrl: string; path: string }>(),
    [thumbs, setThumbs] = useState<Record<string, string>>({}),
    [busy, setBusy] = useState(false);
  const seen = useRef(new Set<string>());
  const load = async () => {
    try {
      setAssets(await rpc("browser.assets", { id }));
    } catch {}
  };
  useEffect(() => {
    if (!active) return;
    void load();
    return onMessage((m) => {
      if (m.type === "browser.artifacts" && m.id === id) void load();
    });
  }, [id, active]);
  useEffect(() => {
    const chooser = assets.chooser;
    if (!chooser || seen.current.has(chooser.token) || !active) return;
    seen.current.add(chooser.token);
    if (!isTauri()) {
      notify("File selection is available in the desktop app.");
      return;
    }
    void (async () => {
      try {
        const picked = await open({
          multiple: chooser.multiple,
          directory: false,
        });
        await rpc("browser.upload", {
          id,
          token: chooser.token,
          paths: Array.isArray(picked) ? picked : picked ? [picked] : [],
        });
        await load();
      } catch (e: any) {
        notify(e.message || String(e));
      }
    })();
  }, [assets.chooser?.token, active, id]);
  useEffect(() => {
    if (!shown) return;
    let disposed = false;
    for (const s of assets.shots.slice(-12))
      if (!thumbs[s.id])
        void rpc("browser.shot.read", { id, shotId: s.id })
          .then((r) => {
            if (!disposed) setThumbs((t) => ({ ...t, [s.id]: r.dataUrl }));
          })
          .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [shown, assets.shots.length, id]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPreview(undefined);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  async function capture() {
    setBusy(true);
    try {
      await rpc("browser.tool", { browserId: id, action: "screenshot" });
      setShown(true);
      await load();
    } catch (e: any) {
      notify(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function show(s: BrowserShot) {
    try {
      setPreview(await rpc("browser.shot.read", { id, shotId: s.id }));
    } catch (e: any) {
      notify(e.message);
    }
  }
  const reveal = async (path: string) => {
    try {
      if (isTauri()) await invoke("reveal_path", { path });
      else await navigator.clipboard.writeText(path);
    } catch (e: any) {
      notify(String(e.message || e));
    }
  };
  return (
    <>
      <div className="browser-files-bar">
        <button
          aria-label="Capture browser screenshot"
          disabled={busy || !active}
          onClick={() => void capture()}
        >
          <Camera size={13} />
          Capture
        </button>
        <button
          aria-label="Browser screenshots and downloads"
          aria-expanded={shown}
          onClick={() => setShown(!shown)}
        >
          <Images size={13} />
          {assets.shots.length} shots · {assets.downloads.length} downloads
        </button>
        <button
          aria-label="Paste into browser"
          onClick={() =>
            void navigator.clipboard
              .readText()
              .then((text) => rpc("browser.paste", { id, text }))
              .catch((e: any) => notify(e.message || String(e)))
          }
        >
          <ClipboardPaste size={13} />
          Paste
        </button>
      </div>
      {shown && (
        <div className="browser-files">
          <div className="browser-shots">
            {assets.shots.slice(-12).map((s) => (
              <article key={s.id}>
                <button
                  title="Open screenshot"
                  aria-label="Open screenshot"
                  onClick={() => void show(s)}
                >
                  {thumbs[s.id] ? (
                    <img
                      src={thumbs[s.id]}
                      alt={"Screenshot " + new Date(s.at).toLocaleTimeString()}
                    />
                  ) : (
                    <Camera size={20} />
                  )}
                </button>
                <div>
                  <button
                    title="Copy screenshot path"
                    onClick={() =>
                      void navigator.clipboard
                        .writeText(s.path)
                        .then(() => notify("Screenshot path copied"))
                    }
                  >
                    Copy path
                  </button>
                  <button
                    title="Send screenshot path to agent"
                    onClick={() =>
                      handoff?.(
                        `Screenshot: ${s.path}\nPage: ${s.url}`,
                        "Browser screenshot",
                      )
                    }
                  >
                    <Send size={12} />
                  </button>
                  <button
                    title="Delete screenshot"
                    onClick={() =>
                      void rpc("browser.shot.delete", { id, shotId: s.id })
                        .then(load)
                        .catch((e: any) => notify(e.message))
                    }
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </article>
            ))}
          </div>
          {assets.downloads.map((d) => (
            <div className="browser-download" key={d.id}>
              <span>{d.name}</span>
              <small>
                {d.state === "inProgress"
                  ? `${Math.round(d.receivedBytes / 1024)} KB downloading`
                  : d.state}
              </small>
              {d.state === "completed" && (
                <>
                  <button
                    title="Reveal download"
                    onClick={() => void reveal(d.path)}
                  >
                    <FolderOpen size={12} />
                  </button>
                  <button
                    title="Send download to agent"
                    onClick={() =>
                      handoff?.(
                        `Downloaded ${d.name}: ${d.path}`,
                        "Browser download",
                      )
                    }
                  >
                    <Send size={12} />
                  </button>
                </>
              )}
            </div>
          ))}
          {!assets.shots.length && !assets.downloads.length && (
            <p>No screenshots or downloads yet.</p>
          )}
        </div>
      )}
      {preview && (
        <div
          className="modal-backdrop browser-image-modal"
          onClick={() => setPreview(undefined)}
        >
          <section
            role="dialog"
            aria-label="Browser screenshot"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="close"
              title="Close screenshot"
              onClick={() => setPreview(undefined)}
            >
              <X />
            </button>
            <img src={preview.dataUrl} alt="Browser screenshot preview" />
            <code>{preview.path}</code>
          </section>
        </div>
      )}
    </>
  );
}
