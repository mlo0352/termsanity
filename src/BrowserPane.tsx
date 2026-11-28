import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  RotateCw,
  Globe,
  Play,
  Square,
  Bot,
  ShieldCheck,
  ExternalLink,
} from "lucide-react";
import { onMessage, rpc, send } from "./api";
import type { Agent, Browser, Session } from "./types";
import BrowserFiles from "./BrowserFiles";

/**
 * A browser pane draws the headless Chromium screencast and sends input back.
 * Nothing opens on the desktop, so the whole session stays inside TermSanity.
 */
export default function BrowserPane({
  browser,
  agents,
  sessions = [],
  active,
  notify,
  refresh,
  handoff,
}: {
  browser: Browser;
  agents: Agent[];
  sessions?: Session[];
  active: boolean;
  notify: (text: string) => void;
  refresh: () => Promise<void>;
  handoff?: (text: string, source: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const lastFrame = useRef<HTMLImageElement | null>(null);
  const frameSequence = useRef(0);
  const [url, setUrl] = useState(browser.url || "");
  const [address, setAddress] = useState(browser.url || "");
  const [zoom, setZoom] = useState(1);
  const [painted, setPainted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hosts, setHosts] = useState((browser.hosts || []).join(", "));
  const [showHosts, setShowHosts] = useState(false);
  const running = browser.state === "running";
  const tools = sessions.find(
    (s) => s.id === agents.find((a) => a.id === browser.agentId)?.terminalId,
  )?.tools;

  useEffect(() => {
    lastFrame.current = null;
    frameSequence.current++;
    setPainted(false);
  }, [browser.id, running]);

  useEffect(() => {
    setHosts((browser.hosts || []).join(", "));
  }, [browser.id]);

  useEffect(() => {
    setUrl(browser.url || "");
    setAddress(browser.url || "");
  }, [browser.url]);

  useEffect(() => {
    if (!active) return;
    send({ type: "browser.subscribe", id: browser.id });
    const off = onMessage((m) => {
      if (m.id !== browser.id) return;
      if (m.type === "browser.frame" && canvas.current) {
        const sequence = ++frameSequence.current;
        const image = new Image();
        image.onload = () => {
          if (sequence !== frameSequence.current) return;
          const element = canvas.current;
          if (!element) return;
          const context = element.getContext("2d");
          if (!context) return;
          lastFrame.current = image;
          context.drawImage(image, 0, 0, element.width, element.height);
          setPainted(true);
        };
        image.src = "data:image/jpeg;base64," + m.data;
      } else if (m.type === "browser.state") {
        if (m.url) {
          setUrl(m.url);
          setAddress(m.url);
        }
      }
    });
    return () => {
      frameSequence.current++;
      off();
      send({ type: "browser.unsubscribe", id: browser.id });
    };
  }, [active, browser.id]);

  // The viewport follows the pane, so the agent and the human see one layout.
  useEffect(() => {
    if (!active) return;
    const element = shell.current;
    if (!element) return;
    const apply = () => {
      const width = Math.max(240, Math.round(element.clientWidth));
      const height = Math.max(200, Math.round(element.clientHeight));
      // Paint at device resolution so a scaled display is not blurry.
      const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      const surface = canvas.current;
      if (surface) {
        const nextWidth = Math.round(width * dpr);
        const nextHeight = Math.round(height * dpr);
        // Assigning even the same canvas dimensions clears its pixels. Keep the
        // last decoded frame visible while Chromium renders the resized page.
        if (surface.width !== nextWidth || surface.height !== nextHeight) {
          surface.width = nextWidth;
          surface.height = nextHeight;
          if (lastFrame.current)
            surface
              .getContext("2d")
              ?.drawImage(lastFrame.current, 0, 0, nextWidth, nextHeight);
        }
      }
      send({
        type: "browser.viewport",
        id: browser.id,
        width,
        height,
        zoom,
        dpr,
      });
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(element);
    return () => observer.disconnect();
  }, [active, browser.id, zoom, running]);

  function coords(event: { clientX: number; clientY: number }) {
    const rect = canvas.current?.getBoundingClientRect();
    return {
      x: event.clientX - (rect?.left || 0),
      y: event.clientY - (rect?.top || 0),
      width: rect?.width || 1,
      height: rect?.height || 1,
    };
  }
  function pointer(e: React.PointerEvent, type: "down" | "up" | "move") {
    if (!running) return;
    const { x, y, width, height } = coords(e);
    send({
      type: "browser.input",
      id: browser.id,
      event: { kind: "mouse", type, x, y, width, height, button: e.button },
    });
    if (type === "down") canvas.current?.focus();
  }
  function key(e: React.KeyboardEvent, type: "down" | "up") {
    if (!running) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") {
      e.stopPropagation();
      return;
    }
    // Leave the app's own shortcuts to the app when they carry a modifier.
    if (type === "down" && (e.ctrlKey || e.metaKey) && e.key === "b") return;
    e.preventDefault();
    e.stopPropagation();
    send({
      type: "browser.input",
      id: browser.id,
      event: {
        kind: "key",
        type,
        key: e.key,
        code: e.code,
        ctrl: e.ctrlKey,
        shift: e.shiftKey,
        alt: e.altKey,
        meta: e.metaKey,
      },
    });
  }
  async function go(target = address) {
    if (!target.trim()) return;
    try {
      const next = await rpc<string>("browser.navigate", {
        id: browser.id,
        url: target,
      });
      setUrl(next);
      setAddress(next);
    } catch (e: any) {
      notify(e.message);
    }
  }
  async function act(action: string) {
    try {
      await rpc("browser.action", { id: browser.id, action });
    } catch (e: any) {
      notify(e.message);
    }
  }
  async function power() {
    setBusy(true);
    try {
      await rpc(running ? "browser.stop" : "browser.start", {
        id: browser.id,
      });
      await refresh();
    } catch (e: any) {
      notify(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function saveHosts() {
    const list = hosts
      .split(",")
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean);
    try {
      await rpc("browser.update", { id: browser.id, hosts: list });
      setHosts(list.join(", "));
      notify(
        list.length
          ? `Agents may open ${list.join(", ")}`
          : "No host restriction: an agent may open any site",
      );
      await refresh();
    } catch (e: any) {
      notify(e.message);
    }
  }
  async function link(patch: { agentic?: boolean; agentId?: string }) {
    try {
      await rpc("browser.update", { id: browser.id, ...patch });
      await refresh();
    } catch (e: any) {
      notify(e.message);
    }
  }

  return (
    <div className="browser-pane" data-testid="browser-pane">
      <div className="browser-bar">
        <button
          aria-label="Back"
          title="Back"
          disabled={!running}
          onClick={() => void act("back")}
        >
          <ArrowLeft size={13} />
        </button>
        <button
          aria-label="Forward"
          title="Forward"
          disabled={!running}
          onClick={() => void act("forward")}
        >
          <ArrowRight size={13} />
        </button>
        <button
          aria-label="Reload"
          title="Reload"
          disabled={!running}
          onClick={() => void act("reload")}
        >
          <RotateCw size={13} />
        </button>
        <form
          className="browser-address"
          onSubmit={(e) => {
            e.preventDefault();
            void go();
          }}
        >
          <Globe size={13} />
          <input
            aria-label="Address"
            value={address}
            placeholder={
              running ? "Enter an address" : "Start this browser to browse"
            }
            onChange={(e) => setAddress(e.target.value)}
            onFocus={(e) => e.target.select()}
          />
        </form>
        <select
          aria-label="Browser zoom"
          title="Zoom out to see more of the page at once"
          value={String(zoom)}
          onChange={(e) => setZoom(Number(e.target.value))}
        >
          <option value="1">100%</option>
          <option value="1.5">67%</option>
          <option value="2">50%</option>
          <option value="3">33%</option>
        </select>
        <button
          aria-label="Agent hosts"
          title="Sites an agent may open. Leave empty to allow any."
          className={showHosts ? "selected" : ""}
          onClick={() => setShowHosts(!showHosts)}
        >
          <ShieldCheck size={12} />
        </button>
        <select
          aria-label="Linked agent"
          title="An agent you link here drives this same page"
          value={browser.agentic ? browser.agentId || "" : ""}
          onChange={(e) =>
            void link(
              e.target.value
                ? { agentic: true, agentId: e.target.value }
                : { agentic: false, agentId: "" },
            )
          }
        >
          <option value="">Not agentic</option>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <button
          aria-label={running ? "Stop browser" : "Start browser"}
          title={running ? "Stop browser" : "Start browser"}
          disabled={busy}
          onClick={() => void power()}
        >
          {running ? <Square size={12} /> : <Play size={13} />}
        </button>
      </div>
      {showHosts && (
        <div className="browser-hosts">
          <ShieldCheck size={12} />
          <input
            aria-label="Hosts an agent may open"
            placeholder="example.com, docs.example.com — empty allows any site"
            value={hosts}
            onChange={(e) => setHosts(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void saveHosts();
            }}
          />
          <button onClick={() => void saveHosts()}>Save</button>
        </div>
      )}
      <div className="browser-viewport" ref={shell}>
        <canvas
          ref={canvas}
          tabIndex={0}
          aria-label={`Browser view for ${browser.name}`}
          onPointerDown={(e) => pointer(e, "down")}
          onPointerUp={(e) => pointer(e, "up")}
          onPointerMove={(e) => pointer(e, "move")}
          onContextMenu={(e) => e.preventDefault()}
          onWheel={(e) => {
            if (!running) return;
            const { x, y, width, height } = coords(e);
            send({
              type: "browser.input",
              id: browser.id,
              event: {
                kind: "mouse",
                type: "wheel",
                x,
                y,
                width,
                height,
                deltaX: e.deltaX,
                deltaY: e.deltaY,
              },
            });
          }}
          onKeyDown={(e) => key(e, "down")}
          onKeyUp={(e) => key(e, "up")}
          onPaste={(e) => {
            const text = e.clipboardData.getData("text");
            if (!text || !running) return;
            e.preventDefault();
            send({
              type: "browser.input",
              id: browser.id,
              event: { kind: "text", text },
            });
          }}
        />
        {!painted && (
          <div className="browser-placeholder">
            {running ? (
              <>
                <Globe size={18} />
                <span>Waiting for the first frame…</span>
              </>
            ) : (
              <>
                <Globe size={18} />
                <strong>{browser.name}</strong>
                <span>
                  {browser.state === "error"
                    ? browser.error
                    : `${browser.browser === "edge" ? "Microsoft Edge" : "Google Chrome"} · ${
                        browser.userDataDir || browser.profileDir
                      }`}
                </span>
                <button className="primary" onClick={() => void power()}>
                  <Play size={13} />
                  Start browser
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {running && (
        <BrowserFiles
          id={browser.id}
          active={active}
          notify={notify}
          handoff={handoff}
        />
      )}
      <div className="browser-status">
        {browser.agentic ? (
          <>
            <Bot size={12} />
            <span>
              {agents.find((a) => a.id === browser.agentId)?.name ||
                "No agent chosen"}
              {tools?.state === "connected"
                ? " · tools connected"
                : tools?.state === "unsupported" || tools?.state === "error"
                  ? " · " + tools.detail
                  : " · waiting for the MCP client; use the agent header to check setup"}
            </span>
          </>
        ) : (
          <>
            <ShieldCheck size={12} />
            <span>No agent linked · clicks and typing are yours alone</span>
          </>
        )}
        <span className="spacer" />
        {url && <span className="browser-url">{url}</span>}
        <button
          className="ghost"
          aria-label="Copy address"
          title="Copy address"
          onClick={() =>
            void navigator.clipboard
              .writeText(url)
              .then(() => notify("Address copied"))
              .catch((e) => notify(e.message))
          }
        >
          <ExternalLink size={12} />
        </button>
      </div>
    </div>
  );
}
