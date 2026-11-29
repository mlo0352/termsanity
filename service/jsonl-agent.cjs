// Optional machine-local adapter. The executable/profile is installed by its
// owner, never downloaded or bundled with a public TermSanity release.
const fs = require("node:fs"),
  { spawn } = require("node:child_process"),
  { createInterface } = require("node:readline"),
  { randomUUID } = require("node:crypto");
const journal = require("./identity-journal.cjs");
const [hostFile, epoch] = process.argv.slice(2),
  config = JSON.parse(fs.readFileSync(hostFile, "utf8")),
  profile = config.localProfile;
if (!profile || profile.protocol !== "jsonl-chat-v1")
  throw Error("A supported local chat profile is required");
let child,
  busy = false,
  ready = false,
  buffer = "",
  paste = false,
  stopping = false,
  nativeId =
    config.resumeRequest?.nativeId ||
    config.providerConversation?.nativeId ||
    config.conversation?.nativeId,
  reply = "",
  exiting = false;
let hookChain = Promise.resolve();
function hook(kind, result = "") {
  const body = {
    kind,
    epoch,
    eventId: randomUUID(),
    sessionId: nativeId,
    source: "local-jsonl-chat",
    cwd: process.cwd(),
    result,
  };
  if (nativeId)
    journal.append(hostFile, {
      epoch,
      nativeId,
      provider: "generic",
      kind,
      source: body.source,
      cwd: body.cwd,
      active: true,
    });
  hookChain = hookChain.then(async () => {
    try {
      const h = JSON.parse(fs.readFileSync(hostFile, "utf8"));
      await fetch("http://127.0.0.1:" + h.port + "/hook", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + h.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(2500),
      });
    } catch {}
  });
}
function prompt() {
  if (exiting) return;
  ready = true;
  busy = false;
  process.stdout.write("\x1b[?2004h\r\n> ");
  hook("ready");
}
function show(text) {
  process.stdout.write(
    String(text).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "") + "\r\n",
  );
}
function start(id) {
  nativeId = id;
  ready = false;
  busy = false;
  reply = "";
  stopping = false;
  const expand = (v) =>
    v.replaceAll("{cwd}", process.cwd()).replaceAll("{conversation}", id || "");
  child = spawn(
    profile.executable,
    [...profile.args, ...(id ? profile.resumeArgs : [])].map(expand),
    {
      cwd: process.cwd(),
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env },
    },
  );
  const current = child;
  let bytes = 0;
  const lines = createInterface({ input: current.stdout });
  lines.on("line", (line) => {
    if (current !== child) return;
    if (line.length > 1024 * 1024) {
      hook("failed", "Local adapter event exceeded limit");
      return;
    }
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      show(line);
      return;
    }
    if (e.session_id && /^[\w.-]{1,160}$/.test(e.session_id)) {
      nativeId = e.session_id;
      hook("session");
    }
    if (e.event === "ready") {
      show(profile.name + (nativeId ? " · " + nativeId : ""));
      prompt();
    } else if (e.event === "turn_start") {
      busy = true;
      ready = false;
      hook("busy");
    } else if (e.event === "assistant" && e.text) {
      reply += e.text + "\n";
      show(e.text);
    } else if (e.event === "needs_input") {
      show(e.message || e.error || "The local agent needs input.");
      hook("attention");
    } else if (e.event === "turn_done") {
      const result = String(e.reply || reply || e.error || "");
      if (!reply && result) show(result);
      hook(e.ok === false ? "failed" : "complete", result);
      prompt();
    } else if (e.event === "error") {
      show(e.error || e.message || "Local agent error");
      hook("failed", String(e.error || e.message || "Local agent error"));
      if (busy) prompt();
    }
  });
  current.stderr.on("data", (b) => {
    bytes += b.length;
    if (bytes < 128 * 1024) show(String(b));
  });
  current.on("error", (e) => {
    show(e.message);
    hook("failed", e.message);
    process.exitCode = 1;
  });
  current.on("exit", () => {
    if (current !== child) return;
    ready = false;
    if (!stopping && !exiting) {
      hook("interrupted");
      show(
        "Local agent exited. Restart this tab to resume its recorded conversation.",
      );
      process.exitCode = 1;
      process.stdin.pause();
    }
  });
}
async function changeChat(id) {
  if (busy || !ready) {
    show("Finish the current turn before changing chats.");
    return;
  }
  ready = false;
  stopping = true;
  const old = child;
  await new Promise((resolve) => {
    let timer;
    old.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    timer = setTimeout(() => {
      old.kill();
    }, 5000);
    old.stdin.write('{"cmd":"close"}\n');
  });
  start(id);
}
function submit() {
  const text = buffer.replace(/\r\n?/g, "\n");
  buffer = "";
  process.stdout.write("\r\n");
  if (text === "/new") {
    void changeChat();
    return;
  }
  if (text.startsWith("/resume ")) {
    const id = text.slice(8).trim();
    if (!/^[\w.-]{1,160}$/.test(id)) {
      show("Invalid conversation ID");
      prompt();
      return;
    }
    void changeChat(id);
    return;
  }
  if (!text.trim()) {
    if (ready) prompt();
    return;
  }
  if (busy || !ready) {
    show("Agent is busy; this input was not submitted. Use the saved queue.");
    return;
  }
  ready = false;
  busy = true;
  reply = "";
  hook("busy");
  child.stdin.write(JSON.stringify({ cmd: "turn", prompt: text }) + "\n");
}
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
let pending = "";
process.stdin.on("data", (data) => {
  pending += data.toString("utf8");
  while (pending) {
    if (pending.startsWith("\x1b[200~")) {
      paste = true;
      pending = pending.slice(6);
      continue;
    }
    if (pending.startsWith("\x1b[201~")) {
      paste = false;
      pending = pending.slice(6);
      continue;
    }
    if (pending[0] === "\x1b") {
      if (["\x1b[200~", "\x1b[201~"].some((s) => s.startsWith(pending))) break;
      const m = /^\x1b\[[0-9;?]*[a-zA-Z~]/.exec(pending);
      if (m) {
        if (m[0] === "\x1b[13;2u") buffer += "\n";
        pending = pending.slice(m[0].length);
        continue;
      }
      pending = pending.slice(1);
      continue;
    }
    const c = String.fromCodePoint(pending.codePointAt(0));
    pending = pending.slice(c.length);
    if (c === "\x03") {
      if (busy) child.stdin.write('{"cmd":"interrupt"}\n');
      else {
        buffer = "";
        process.stdout.write("^C");
        prompt();
      }
      continue;
    }
    if (c === "\x7f" || c === "\b") {
      if (buffer) {
        buffer = buffer.slice(0, -1);
        process.stdout.write("\b \b");
      }
      continue;
    }
    if ((c === "\r" || c === "\n") && !paste) {
      submit();
      continue;
    }
    if (c === "\t" || c === "\n" || c === "\r" || c >= " ") {
      buffer += c;
      process.stdout.write(c);
    }
  }
});
function close() {
  if (exiting) return;
  exiting = true;
  stopping = true;
  try {
    child.stdin.write('{"cmd":"close"}\n');
  } catch {}
  setTimeout(() => {
    child?.kill();
    process.exit();
  }, 1500).unref();
  process.stdin.pause();
}
process.on("SIGTERM", close);
process.on("SIGINT", close);
process.stdin.on("end", close);
start(nativeId);
