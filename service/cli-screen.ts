import { Terminal } from "@xterm/headless";
import type { CliStatus } from "../src/types";

/**
 * opencode and Freebuff draw a boxed input area and park the terminal cursor on
 * the frame instead of the text, so their prompt cannot be found by cursor
 * position. They are read from the box itself.
 */
function boxPrompt(
  screen: Terminal,
  provider: "opencode" | "freebuff",
): Pick<CliStatus, "state" | "detail"> | undefined {
  const b = screen.buffer.active;
  const lines = Array.from(
    { length: screen.rows },
    (_, i) => b.getLine(b.viewportY + i)?.translateToString(true) || "",
  );
  // Version and login dialogs can sit above a long blank area, outside any
  // short tail window, so they are matched against the whole visible screen.
  if (
    /update (?:now|available)\?|would you like to update|new version .*available/i.test(
      lines.join("\n"),
    )
  )
    return {
      state: "attention",
      detail: "The agent needs a choice or approval",
    };
  for (let y = lines.length - 1; y >= 0; y--) {
    const text = lines[y];
    let value: string;
    if (provider === "opencode") {
      const inner = text.match(/^\s*┃\s*(.*)$/);
      // The model chooser also sits inside the box border.
      if (!inner || !inner[1].trim() || /^Build\b/.test(inner[1].trim()))
        continue;
      value = inner[1];
    } else {
      if (!text.includes("▍")) continue;
      // The caret can be on an empty final line of a multiline draft. Read
      // its whole frame so that blank caret line never looks like empty input.
      let top = y,
        bottom = y;
      while (top > 0 && !lines[top].includes("╭")) top--;
      while (bottom < lines.length - 1 && !lines[bottom].includes("╰"))
        bottom++;
      value = (
        top < y &&
        bottom > y &&
        lines[top].includes("╭") &&
        lines[bottom].includes("╰")
          ? lines.slice(top + 1, bottom).join("\n")
          : text
      ).replace(/[│╭╮╰╯▍]/g, "");
    }
    if (!screen.modes.bracketedPasteMode)
      return {
        state: "unknown",
        detail: "Waiting for the CLI to enable bracketed paste",
      };
    if (
      !value.trim() ||
      /^(?:Ask anything|Enter a coding task or \/)/i.test(value.trim())
    )
      return { state: "ready", detail: "Waiting for a prompt" };
    return { state: "draft", detail: "A prompt is already being edited" };
  }
}

export function promptState(
  screen: Terminal,
  provider: string,
  customPattern?: string,
): Pick<CliStatus, "state" | "detail"> {
  const b = screen.buffer.active;
  const lines = Array.from(
    { length: screen.rows },
    (_, i) => b.getLine(b.viewportY + i)?.translateToString(true) || "",
  );
  let last = lines.length - 1;
  while (last >= 0 && !lines[last].trim()) last--;
  const tail = lines.slice(Math.max(0, last - 14), last + 1).join("\n");
  if (
    provider === "free-pi" &&
    /^─+\s*[^\p{L}\p{N}\n]*Working(?:\s*·|\s*─)/mu.test(tail)
  )
    return { state: "busy", detail: "The agent is working" };
  if (
    provider === "freebuff" &&
    /\bEnter:\s*(?:confirm(?: and send)?|retry)\b/i.test(tail)
  )
    return {
      state: "attention",
      detail: "Freebuff needs a choice; take input to continue",
    };
  if (
    /esc to (?:interrupt|stop)|esc.{0,4}interrupt|working[.…]|thinking[.…]|running.{0,30}(?:esc|interrupt)|press.{0,10}esc.{0,10}stop/i.test(
      tail,
    )
  )
    return { state: "busy", detail: "The agent is working" };
  if (provider === "opencode" || provider === "freebuff") {
    const box = boxPrompt(screen, provider);
    if (box) return box;
  }
  if (provider === "free-pi") {
    // Pi's editor is between horizontal rules; its parked cursor is outside
    // that editor. Never treat arbitrary blank transcript rows as a prompt.
    const rules = lines
      .map((line, i) => (/^\s*─{8,}\s*$/.test(line) ? i : -1))
      .filter((i) => i >= 0);
    const bottom = rules.at(-1),
      top = rules.at(-2);
    if (
      top !== undefined &&
      bottom !== undefined &&
      bottom - top <= 12 &&
      screen.modes.bracketedPasteMode
    ) {
      const content = lines
        .slice(top + 1, bottom)
        .join("\n")
        .trim();
      return !content || /^Try ["“].*\/help for commands$/.test(content)
        ? { state: "ready", detail: "Waiting for a prompt" }
        : { state: "draft", detail: "A prompt is already being edited" };
    }
  }
  for (let y = last; y >= Math.max(0, last - 12); y--) {
    const line = b.getLine(b.viewportY + y);
    if (!line) continue;
    const text = line.translateToString(true);
    let prefix = text.match(/^\s*[›❯>]\s*/);
    if (provider === "generic" && customPattern) {
      try {
        prefix = text.match(new RegExp(customPattern));
        if (prefix && prefix.index !== 0) prefix = null;
      } catch {
        return {
          state: "unknown",
          detail: "The configured ready prompt pattern is invalid",
        };
      }
    }
    if (!prefix) continue;
    // A retained editable prompt may wrap across physical rows. Only follow
    // xterm's actual continuation rows, never an unrelated transcript newline.
    if (y > b.cursorY) continue;
    let sameInput = true;
    for (let row = y + 1; row <= b.cursorY; row++)
      if (!b.getLine(b.viewportY + row)?.isWrapped) sameInput = false;
    if (!sameInput) continue;
    const start = prefix[0].length;
    let content = "";
    let inputText = "";
    for (let row = y; row <= b.cursorY; row++) {
      const part = b.getLine(b.viewportY + row);
      if (!part) continue;
      const from = row === y ? start : 0;
      inputText += part.translateToString(true).slice(from);
      for (let x = from; x < part.length; x++) {
        const c = part.getCell(x);
        if (c && !c.isDim()) content += c.getChars();
      }
    }
    const placeholder =
      /^(?:Ask Codex|Ask Claude|Try ["“]|What (?:would|can)|Describe |Explain this|Summarize |Write tests|Find and fix|Implement |Improve |Run \/|Type a message)/i.test(
        text.slice(start),
      );
    const atStart = b.cursorY === y && b.cursorX <= start;
    const empty =
      !inputText.trim() || !content.trim() || (placeholder && atStart);
    if (!empty)
      return { state: "draft", detail: "A prompt is already being edited" };
    if (!screen.modes.bracketedPasteMode)
      return {
        state: "unknown",
        detail: "Waiting for the CLI to enable bracketed paste",
      };
    return { state: "ready", detail: "Waiting for a prompt" };
  }
  if (
    /trust this folder|trust (?:the|this) (?:directory|workspace)|do you (?:want|allow)|would you like to|allow this|approve|approval required|permission required|enter (?:to )?(?:confirm|continue)|esc (?:to )?(?:cancel|back)|sign in|log in|login required|select (?:a |your )?(?:model|account)|enter.{0,12}api.key/i.test(
      tail,
    )
  )
    return {
      state: "attention",
      detail: "The agent needs a choice or approval",
    };
  return { state: "unknown", detail: "Waiting for the agent prompt" };
}

export function normalizePrompt(text: string) {
  const value = text.replace(/\r\n?/g, "\n");
  if (!value.trim() || value.length > 48000)
    throw new Error("Prompt must contain between 1 and 48000 characters");
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(value))
    throw new Error("Prompt contains terminal control characters");
  return value;
}
export const isTerminalResponse = (data: string) =>
  /^(?:\x1b\[(?:\??[\d;:]*[cRn]|[\d;]*t|[IO]))+$/u.test(data);
