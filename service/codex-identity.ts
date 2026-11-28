import type { Terminal } from "@xterm/headless";

/** Managed Codex puts the exact native ID first in its own status line. Only
 * inspect the footer below the live composer, never UUIDs in transcript text. */
export function codexFooterId(screen: Terminal): string | undefined {
  const b = screen.buffer.active;
  const lines = Array.from(
    { length: screen.rows },
    (_, i) => b.getLine(b.viewportY + i)?.translateToString(true) || "",
  );
  const prompt = /^\s*›/.test(lines[b.cursorY] || "") ? b.cursorY : -1;
  if (prompt < 0) return;
  for (let y = prompt + 1; y < Math.min(lines.length, prompt + 7); y++) {
    const match =
      /^\s*([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})(?:\s+·\s+|\s*$)/i.exec(
        lines[y],
      );
    if (match) return match[1];
  }
}
