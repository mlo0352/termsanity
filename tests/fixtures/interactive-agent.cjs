// A real ConPTY process with a prompt, bracketed paste, busy turns, and provider hooks.
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const [log, wait = "900"] = process.argv.slice(2);
let input = "",
  pending = "",
  pasting = false,
  busy = false;
const prompt = () => process.stdout.write("\x1b[2J\x1b[H\x1b[?2004h› " + input);
async function hook(kind, result) {
  const config = JSON.parse(
    fs.readFileSync(process.env.TERMSANITY_HOST_FILE, "utf8"),
  );
  await fetch(`http://127.0.0.1:${config.port}/hook`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + config.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      epoch: process.env.TERMSANITY_CLI_EPOCH,
      eventId: randomUUID(),
      kind,
      result,
      sessionId: "fixture-session",
    }),
  });
}
async function submit() {
  if (busy) return;
  const text = input;
  input = "";
  busy = true;
  fs.appendFileSync(log, JSON.stringify(text) + "\n");
  process.stdout.write("\x1b[2J\x1b[HWorking… esc to interrupt");
  setTimeout(async () => {
    busy = false;
    prompt();
    await hook("complete", "ACK: " + text).catch(() => {});
  }, Number(wait));
}
process.stdout.on("resize", () => {
  if (!busy) prompt();
});
process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.on("data", (data) => {
  pending += data.toString();
  while (pending) {
    if (pending.startsWith("\x1b[200~")) {
      pasting = true;
      pending = pending.slice(6);
      continue;
    }
    if (pasting) {
      const end = pending.indexOf("\x1b[201~");
      if (end < 0) {
        if (pending.includes("\x1b")) return;
        input += pending;
        pending = "";
        break;
      }
      input += pending.slice(0, end);
      pending = pending.slice(end + 6);
      pasting = false;
      prompt();
      continue;
    }
    const c = pending[0];
    pending = pending.slice(1);
    if (c === "\r") {
      void submit();
    } else if (c === "\x15") {
      input = "";
      prompt();
    } else if (c === "\x03") {
      process.exit(0);
    } else if (c !== "\n") {
      input += c;
      prompt();
    }
  }
});
prompt();
