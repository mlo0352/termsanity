// Maintain a logical text draft, not a keystroke log. Commit before forwarding Tab/Enter.
export class NativeInput {
  text = "";
  cursor = 0;
  uncertain = false;
  private pending = "";
  private paste = false;
  private killed = "";
  constructor(saved?: { text: string; cursor: number; uncertain?: boolean }) {
    if (saved) {
      this.text = saved.text;
      this.cursor = saved.cursor;
      this.uncertain = !!saved.uncertain;
    }
  }
  reset() {
    this.text = "";
    this.cursor = 0;
    this.uncertain = false;
    this.pending = "";
    this.paste = false;
  }
  feed(
    data: string,
    submit: (
      text: string,
      kind: "queued" | "submitted",
      uncertain: boolean,
    ) => void,
    queueEnabled = true,
  ) {
    this.pending += data;
    const insert = (text: string) => {
      if (this.text.length + text.length > 48000) this.uncertain = true;
      this.text = (
        this.text.slice(0, this.cursor) +
        text +
        this.text.slice(this.cursor)
      ).slice(0, 48000);
      this.cursor = Math.min(this.text.length, this.cursor + text.length);
    };
    const previous = () =>
      Array.from(this.text.slice(0, this.cursor)).at(-1)?.length || 1;
    const next = () =>
      String.fromCodePoint(this.text.codePointAt(this.cursor) || 32).length;
    while (this.pending) {
      if (this.paste) {
        const end = this.pending.indexOf("\x1b[201~");
        if (end < 0) {
          const safe = Math.max(0, this.pending.length - 6);
          insert(this.pending.slice(0, safe));
          this.pending = this.pending.slice(safe);
          return;
        }
        insert(this.pending.slice(0, end));
        this.pending = this.pending.slice(end + 6);
        this.paste = false;
        continue;
      }
      if (this.pending.startsWith("\x1b[200~")) {
        this.pending = this.pending.slice(6);
        this.paste = true;
        continue;
      }
      if (this.pending[0] === "\x1b") {
        const match = this.pending.match(
          /^\x1b(?:\[[0-?]*[ -/]*[@-~]|O[A-Za-z]|[\r\nbf])/,
        );
        if (!match) {
          if (this.pending.length < 64 && !/[A-Za-z~\r\n]$/.test(this.pending))
            return;
          this.uncertain = true;
          this.pending = this.pending.slice(1);
          continue;
        }
        const seq = match[0];
        this.pending = this.pending.slice(seq.length);
        if (["\x1b[I", "\x1b[O"].includes(seq)) continue;
        if (seq === "\x1bb" || seq === "\x1b[1;5D") {
          this.cursor = this.text
            .slice(0, this.cursor)
            .replace(/\s*\S+\s*$/, "").length;
          continue;
        }
        if (seq === "\x1bf" || seq === "\x1b[1;5C") {
          this.cursor +=
            this.text.slice(this.cursor).match(/^\s*\S+\s*/)?.[0].length || 0;
          continue;
        }
        if (seq === "\x1b[D" || seq === "\x1bOD")
          this.cursor = Math.max(0, this.cursor - previous());
        else if (seq === "\x1b[C" || seq === "\x1bOC")
          this.cursor = Math.min(this.text.length, this.cursor + next());
        else if (["\x1b[H", "\x1bOH", "\x1b[1~", "\x1b[7~"].includes(seq))
          this.cursor = 0;
        else if (["\x1b[F", "\x1bOF", "\x1b[4~", "\x1b[8~"].includes(seq))
          this.cursor = this.text.length;
        else if (seq === "\x1b[3~")
          this.text =
            this.text.slice(0, this.cursor) +
            this.text.slice(this.cursor + next());
        else if (
          seq === "\x1b\r" ||
          seq === "\x1b\n" ||
          seq === "\x1b[13;28;13;1;16;1_"
        )
          insert("\n");
        else if (seq === "\x1b[13;28;13;0;16;1_") continue;
        else if (!/\[(?:[\d;]*[cRn]|200~|201~)$/.test(seq))
          this.uncertain = true;
        continue;
      }
      const cp = this.pending.codePointAt(0)!;
      const c = String.fromCodePoint(cp);
      this.pending = this.pending.slice(c.length);
      if (c === "\t" && !queueEnabled) {
        this.uncertain = true;
        continue;
      }
      if (c === "\r" || c === "\t") {
        if (this.text.trim())
          submit(
            this.text,
            c === "\t" ? "queued" : "submitted",
            this.uncertain,
          );
        this.text = "";
        this.cursor = 0;
        this.uncertain = false;
      } else if (c === "\n") insert("\n");
      else if (c === "\x7f" || c === "\b") {
        if (this.cursor) {
          const previous =
            Array.from(this.text.slice(0, this.cursor)).at(-1)?.length || 1;
          this.text =
            this.text.slice(0, this.cursor - previous) +
            this.text.slice(this.cursor);
          this.cursor -= previous;
        }
      } else if (c === "\x01") this.cursor = 0;
      else if (c === "\x05") this.cursor = this.text.length;
      else if (c === "\x15") {
        this.killed = this.text.slice(0, this.cursor);
        this.text = this.text.slice(this.cursor);
        this.cursor = 0;
      } else if (c === "\x0b") {
        this.killed = this.text.slice(this.cursor);
        this.text = this.text.slice(0, this.cursor);
      } else if (c === "\x17") {
        const start = this.text
          .slice(0, this.cursor)
          .replace(/\s*\S+\s*$/, "").length;
        this.killed = this.text.slice(start, this.cursor);
        this.text = this.text.slice(0, start) + this.text.slice(this.cursor);
        this.cursor = start;
      } else if (c === "\x19") insert(this.killed);
      else if (c === "\x03") {
        this.text = "";
        this.cursor = 0;
      } else if (cp >= 32) insert(c);
    }
  }
}
