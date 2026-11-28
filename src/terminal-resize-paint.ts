import type { Terminal } from "@xterm/xterm";

/** Keep the last visible viewport while an inline TUI rebuilds its scrollback.
 * Parsing stays live: device queries, input and saved output are never buffered.
 */
export function terminalResizePaint(term: Terminal, container: HTMLElement) {
  let frame: HTMLDivElement | undefined;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let firstPaint = 0,
    secondPaint = 0;
  let watchUntil = 0,
    holdUntil = 0,
    revision = 0,
    disposed = false;
  let escapeTail = "";
  let synchronized = false;
  const clearPaints = () => {
    cancelAnimationFrame(firstPaint);
    cancelAnimationFrame(secondPaint);
  };
  const remove = () => {
    clearTimeout(quiet);
    clearTimeout(deadline);
    clearPaints();
    frame?.remove();
    frame = undefined;
  };
  const reveal = () => {
    clearTimeout(quiet);
    if (!frame || disposed) return;
    const expected = revision;
    term.refresh(0, term.rows - 1);
    clearPaints();
    firstPaint = requestAnimationFrame(() => {
      secondPaint = requestAnimationFrame(() => {
        if (revision === expected) remove();
      });
    });
  };
  const snapshot = () => {
    if (frame || disposed) return;
    const screen = term.element?.querySelector<HTMLElement>(".xterm-screen");
    if (!screen || !screen.clientWidth || !screen.clientHeight) return;
    const bounds = screen.getBoundingClientRect();
    const outer = container.getBoundingClientRect();
    const clone = screen.cloneNode(true) as HTMLElement;
    clone
      .querySelectorAll("textarea,input,.xterm-helpers,[id]")
      .forEach((el) => el.remove());
    const sourceCanvases = screen.querySelectorAll("canvas");
    clone.querySelectorAll("canvas").forEach((canvas, i) => {
      try {
        canvas.getContext("2d")?.drawImage(sourceCanvases[i], 0, 0);
      } catch {}
    });
    Object.assign(clone.style, {
      position: "absolute",
      left: bounds.left - outer.left + "px",
      top: bounds.top - outer.top + "px",
      width: bounds.width + "px",
      height: bounds.height + "px",
    });
    frame = document.createElement("div");
    frame.className =
      "terminal-resize-frame " +
      [...term.element!.classList].filter((c) => c !== "xterm").join(" ");
    frame.setAttribute("aria-hidden", "true");
    frame.inert = true;
    frame.style.backgroundColor = term.options.theme?.background || "#121519";
    frame.append(clone);
    container.append(frame);
    // A malformed or continuously streaming program cannot leave a stale
    // viewport over live output indefinitely. Any user input reveals it sooner.
    deadline = setTimeout(() => {
      watchUntil = 0;
      remove();
    }, 5000);
  };
  const settle = (expected: number) => {
    if (!frame || disposed || expected !== revision || synchronized) return;
    clearTimeout(quiet);
    quiet = setTimeout(reveal, Math.max(140, holdUntil - Date.now()));
  };
  const cancel = () => {
    watchUntil = 0;
    revision++;
    remove();
  };
  const interaction = (event: Event) => {
    if (container.contains(event.target as Node)) cancel();
  };
  // Document capture runs before link, clipboard and terminal mouse handlers.
  for (const event of ["pointerdown", "keydown", "wheel", "touchstart"])
    document.addEventListener(event, interaction, {
      capture: true,
      passive: true,
    });
  return {
    resize() {
      if (disposed) return;
      watchUntil = Date.now() + 8000;
      holdUntil = Date.now() + 300;
      revision++;
      clearPaints();
      snapshot();
      settle(revision);
    },
    output(data: string) {
      revision++;
      clearPaints();
      const combined = escapeTail + data;
      escapeTail = combined.match(/\x1b(?:\[[\d;?]*)?$/)?.[0] || "";
      // The terminal's own synchronized-output timeout is shorter than some
      // complete transcript rebuilds. Hold until the provider really ends its
      // frame, while continuing to parse every chunk and answer its queries.
      for (const match of combined.matchAll(/\x1b\[\?([\d;]+)([hl])/g))
        if (match[1].split(";").includes("2026"))
          synchronized = match[2] === "h";
      // Codex can defer its history rebuild until a later draw/focus event.
      if (Date.now() < watchUntil && /\x1b\[[23]J/.test(combined)) snapshot();
      clearTimeout(quiet);
      const expected = revision;
      term.write(data, () => settle(expected));
    },
    cancel,
    reset() {
      cancel();
      escapeTail = "";
      synchronized = false;
    },
    dispose() {
      disposed = true;
      cancel();
      for (const event of ["pointerdown", "keydown", "wheel", "touchstart"])
        document.removeEventListener(event, interaction, true);
    },
  };
}
