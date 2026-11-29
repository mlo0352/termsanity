import { useEffect, useRef, type RefObject } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";

/** Native drops expose absolute paths; browser File objects do not. */
export function useNativePathDrop(
  ref: RefObject<HTMLElement | null>,
  onPaths: (paths: string[]) => void,
  wholeTerminal = false,
) {
  const current = useRef(onPaths);
  current.current = onPaths;
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false,
      stop: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (disposed || event.payload.type !== "drop") return;
        const scope = wholeTerminal
          ? ref.current?.closest(".terminal-view")
          : ref.current;
        const { position, paths } = event.payload;
        const target = document.elementFromPoint(
          position.x / window.devicePixelRatio,
          position.y / window.devicePixelRatio,
        );
        if (scope && target && scope.contains(target)) current.current(paths);
      })
      .then((off) => {
        if (disposed) off();
        else stop = off;
      });
    return () => {
      disposed = true;
      stop?.();
    };
  }, [ref, wholeTerminal]);
}
