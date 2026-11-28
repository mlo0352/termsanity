import type { Terminal, IMarker } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";

/** Fit once after a resize gesture settles, and send only changed cell sizes. */
export function terminalSizing(
  term: Terminal,
  fit: FitAddon,
  publish: (cols: number, rows: number) => void,
  visible: () => boolean,
  beforeResize: () => void = () => {},
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let anchorTimer: ReturnType<typeof setTimeout> | undefined;
  let anchor: IMarker | undefined;
  let disposed = false;
  let last: { cols: number; rows: number } | undefined;
  const releaseAnchor = () => {
    clearTimeout(anchorTimer);
    anchor?.dispose();
    anchor = undefined;
  };
  const restoreAnchor = () => {
    if (anchor && !anchor.isDisposed) term.scrollToLine(anchor.line);
  };
  const parsed = term.onWriteParsed(restoreAnchor);
  const fitNow = (force = false) => {
    clearTimeout(timer);
    if (disposed || !visible()) return;
    const size = fit.proposeDimensions();
    if (!size) return;
    const cols = Math.max(2, Math.min(500, size.cols));
    const rows = Math.max(1, Math.min(300, size.rows));
    if (cols !== term.cols || rows !== term.rows) {
      beforeResize();
      releaseAnchor();
      const buffer = term.buffer.active;
      if (buffer.type === "normal" && buffer.viewportY < buffer.baseY) {
        anchor = term.registerMarker(
          buffer.viewportY - buffer.baseY - buffer.cursorY,
        );
      }
      term.resize(cols, rows);
      restoreAnchor();
      // Keep a reader's place while the PTY/app paints its resized screen.
      // Pointer/keyboard/scroll input releases this immediately.
      anchorTimer = setTimeout(releaseAnchor, 400);
    }
    if (force || !last || cols !== last.cols || rows !== last.rows) {
      last = { cols, rows };
      publish(cols, rows);
    }
  };
  return {
    fitNow,
    schedule() {
      if (disposed) return;
      clearTimeout(timer);
      timer = setTimeout(() => fitNow(), 140);
    },
    releaseAnchor,
    dispose() {
      disposed = true;
      clearTimeout(timer);
      releaseAnchor();
      parsed.dispose();
    },
  };
}
