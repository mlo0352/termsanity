import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** Full screen is an OS window state, independent of workspace focus mode. */
export default function useFullscreen(notify: (text: string) => void) {
  const [fullscreen, setFullscreen] = useState(false);
  const [busy, setBusy] = useState(false);
  const changing = useRef(false),
    revision = useRef(0),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    let dispose: (() => void) | undefined;
    const sync = async () => {
      if (changing.current) return;
      const attempt = ++revision.current;
      try {
        const value = isTauri()
          ? await getCurrentWindow().isFullscreen()
          : !!document.fullscreenElement;
        if (alive.current && attempt === revision.current && !changing.current)
          setFullscreen(value);
      } catch (e) {
        if (alive.current)
          notify("Could not read full-screen state: " + String(e));
      }
    };
    void sync();
    if (isTauri())
      void getCurrentWindow()
        .onResized(sync)
        .then((off) => {
          if (alive.current) dispose = off;
          else off();
        })
        .catch((e) => notify("Could not track window state: " + String(e)));
    else document.addEventListener("fullscreenchange", sync);
    return () => {
      alive.current = false;
      revision.current++;
      dispose?.();
      document.removeEventListener("fullscreenchange", sync);
    };
  }, [notify]);
  const toggle = useCallback(async () => {
    if (changing.current) return;
    changing.current = true;
    revision.current++;
    setBusy(true);
    const before = document.activeElement as HTMLElement | null;
    try {
      let value: boolean;
      if (isTauri()) {
        const win = getCurrentWindow();
        const target = !(await win.isFullscreen());
        await win.setFullscreen(target);
        value = await win.isFullscreen();
        if (value !== target)
          throw new Error("The window did not change its full-screen state.");
      } else {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
        value = !!document.fullscreenElement;
      }
      if (alive.current) setFullscreen(value);
    } catch (e) {
      notify("Could not change full-screen mode: " + String(e));
    } finally {
      changing.current = false;
      if (alive.current) {
        setBusy(false);
        requestAnimationFrame(() => {
          if (before?.isConnected) before.focus({ preventScroll: true });
        });
      }
    }
  }, [notify]);
  return { fullscreen, fullscreenBusy: busy, toggleFullscreen: toggle };
}
