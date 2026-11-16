import { Terminal } from "@xterm/headless";
import { randomUUID } from "node:crypto";
import { NativeInput } from "./native-input";
import { promptState } from "./cli-screen";
import type {
  CliActivity,
  CliStatus,
  Session,
  PromptBackup,
} from "../src/types";
import type { Store } from "./storage";

export function recoverLostInput(store: Store, sessionId: string) {
  store.transaction(() => {
    const s = store.get<Session>("session", sessionId),
      draft = store.all<any>("native-draft").find((d) => d.id === sessionId);
    if (draft?.text)
      store.put("prompt-backup", {
        id: randomUUID(),
        projectId: s.projectId,
        sessionId,
        text: draft.text,
        kind: "draft",
        status: "needs-review",
        createdAt: new Date().toISOString(),
        detail: "Unsent draft recovered after the terminal ended.",
      } satisfies PromptBackup);
    store.delete("native-draft", sessionId);
    for (const b of store
      .all<PromptBackup>("prompt-backup", s.projectId)
      .filter((b) => b.sessionId === sessionId))
      if (["queued", "submitted"].includes(b.status))
        store.put("prompt-backup", {
          ...b,
          status: "needs-review",
          detail:
            "The terminal ended. Check history before restoring this saved input.",
        });
  });
}

export class CliMonitor {
  private screen = new Terminal({
    cols: 100,
    rows: 30,
    scrollback: 100,
    allowProposedApi: true,
  });
  private input = new NativeInput();
  private tail = "";
  private provider: CliActivity["provider"];
  private state: CliActivity["state"] = "unknown";
  private pid?: number;
  private lastActivity = "";
  private nativeBusy = false;
  private hasOsc = false;
  private timer?: ReturnType<typeof setTimeout>;
  private inputEnabled = false;
  constructor(
    private store: Store,
    private sessionId: string,
    private changed: () => void,
  ) {}
  private session() {
    return this.store.get<Session>("session", this.sessionId);
  }
  private backups() {
    return this.store.db
      .prepare(
        "SELECT json FROM resources WHERE kind='prompt-backup' AND project_id=? AND json_extract(json,'$.sessionId')=? AND json_extract(json,'$.status')='queued' ORDER BY rowid ASC LIMIT 500",
      )
      .all(this.session().projectId, this.sessionId)
      .map((r) => JSON.parse(String(r.json)) as PromptBackup);
  }
  private backup(text: string, kind: PromptBackup["kind"], uncertain = false) {
    if (!text.trim()) return;
    const s = this.session();
    this.store.put("prompt-backup", {
      id: randomUUID(),
      projectId: s.projectId,
      sessionId: s.id,
      text,
      kind,
      status: uncertain
        ? "needs-review"
        : kind === "queued"
          ? "queued"
          : kind === "submitted"
            ? "submitted"
            : "needs-review",
      createdAt: new Date().toISOString(),
      detail: uncertain
        ? "Recovery copy: check the text and terminal history before sending again."
        : kind === "queued"
          ? "Queued with Tab in the CLI; this backup is never automatically replayed."
          : "Copy of input submitted directly in the CLI.",
    } satisfies PromptBackup);
    this.changed();
  }
  replay(data: string, pid?: number, cli?: CliStatus) {
    const saved = this.store
      .all<any>("native-draft")
      .find((d) => d.id === this.sessionId);
    if (saved?.text && saved.pid === pid) this.input = new NativeInput(saved);
    else if (saved?.text) {
      recoverLostInput(this.store, this.sessionId);
    }
    this.pid = pid;
    this.screen.reset();
    this.tail = "";
    this.provider = this.session().launch || this.session().activity?.provider;
    this.nativeBusy = false;
    this.feed(data, true);
    if (cli) this.hostState(cli);
    this.inputEnabled = true;
  }
  feed(data: string, replay = false) {
    const combined = this.tail + data;
    this.tail = combined.slice(-12000);
    const matches = [
      ...combined.matchAll(/\x1b\]7501;([^\x07\x1b]*)(?:\x07|\x1b\\)/g),
    ];
    if (matches.length) {
      const last = matches.at(-1)!;
      if (/(?:^|:)app=codex(?:$|:)/.test(last[1])) {
        this.provider = "codex";
        this.hasOsc = true;
        const next = last[1].match(/(?:^|:)state=(\w+)/)?.[1];
        if (next === "working") {
          if (this.state === "idle" && !replay) {
            const queued = this.backups()
              .filter((b) => b.status === "queued")
              .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
            if (queued)
              this.store.put("prompt-backup", {
                ...queued,
                status: "submitted",
                detail:
                  "The CLI started another turn. Check history before replaying this copy.",
              });
          }
          this.nativeBusy = true;
          this.publish("working", "Codex is working");
        } else if (next === "idle") {
          this.nativeBusy = false;
          this.publish("idle", "Codex is waiting for input");
        } else if (next === "blocked") {
          this.nativeBusy = false;
          this.publish("attention", "Codex needs input");
        }
        this.tail = combined.slice(last.index! + last[0].length).slice(-12000);
      }
    }
    // PowerShell's saved prompt emits OSC 7 after an embedded CLI exits.
    if (
      this.provider &&
      this.session().launch === undefined &&
      data.lastIndexOf("\x1b]7;file://") > data.lastIndexOf("\x1b]7501;")
    ) {
      this.provider = undefined;
      this.nativeBusy = false;
      this.hasOsc = false;
      this.input.reset();
      recoverLostInput(this.store, this.sessionId);
      this.publish(
        "unknown",
        "Shell is open; command activity is not reported",
      );
    }
    this.screen.write(data, () => {
      if (!this.provider && this.session().launch)
        this.provider = this.session().launch;
      if (!this.nativeBusy && this.provider && this.provider !== "codex") {
        const p = promptState(this.screen, this.provider);
        this.publish(
          p.state === "busy"
            ? "working"
            : p.state === "ready" || p.state === "draft"
              ? "idle"
              : p.state === "attention"
                ? "attention"
                : "unknown",
          p.detail,
        );
      }
    });
  }
  hostState(cli: CliStatus) {
    if (cli.processKind !== "agent-cli") return;
    this.provider = this.session().launch || this.provider || "generic";
    if (this.provider === "codex" && this.hasOsc) return;
    this.publish(
      cli.state === "busy"
        ? "working"
        : cli.state === "ready" || cli.state === "draft"
          ? "idle"
          : cli.state === "attention"
            ? "attention"
            : "unknown",
      cli.detail,
    );
  }
  resize(cols: number, rows: number) {
    this.screen.resize(
      Math.max(2, Math.min(500, cols)),
      Math.max(1, Math.min(300, rows)),
    );
  }
  capture(data: string) {
    if (!this.provider || this.state === "attention" || !this.inputEnabled)
      return;
    this.store.transaction(() => {
      this.input.feed(
        data,
        (text, kind, uncertain) => this.backup(text, kind, uncertain),
        this.state === "working",
      );
      const s = this.session();
      this.store.put("native-draft", {
        id: s.id,
        projectId: s.projectId,
        pid: this.pid,
        provider: this.provider,
        text: this.input.text,
        cursor: this.input.cursor,
        uncertain: this.input.uncertain,
        updatedAt: new Date().toISOString(),
      });
    });
    // Broadcast a compact change after editing settles; the durable write above is immediate.
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.changed(), 200);
  }
  lost() {
    recoverLostInput(this.store, this.sessionId);
    this.input.reset();
    this.publish(
      "unknown",
      "The terminal ended; saved input is available for review",
    );
    this.changed();
  }
  private publish(state: CliActivity["state"], detail: string) {
    if (state === "idle" && this.state === "working") {
      const pending = this.store.db
        .prepare(
          "SELECT json FROM resources WHERE kind='prompt-backup' AND project_id=? AND json_extract(json,'$.sessionId')=? AND json_extract(json,'$.status')='submitted'",
        )
        .all(this.session().projectId, this.sessionId);
      for (const row of pending) {
        const b = JSON.parse(String(row.json));
        this.store.put("prompt-backup", {
          ...b,
          status: "completed",
          detail:
            "The provider reported that the turn finished. Text copy retained for recovery.",
        });
      }
    }
    this.state = state;
    const value = JSON.stringify([this.provider, state, detail]);
    if (value === this.lastActivity) return;
    this.lastActivity = value;
    const s = this.session();
    this.store.put("session", {
      ...s,
      activity: {
        provider: this.provider,
        state,
        detail,
        observedAt: new Date().toISOString(),
        protectedInput: !!this.provider,
      },
    });
    this.changed();
  }
  dispose() {
    clearTimeout(this.timer);
    this.screen.dispose();
  }
}
