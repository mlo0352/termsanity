const fs = require("node:fs");
const log = process.argv[2];
let draft = "",
  paste = false,
  buffer = "",
  busy = false;
const state = (working) =>
  process.stdout.write(
    "\x1b]7501;state=" + (working ? "working" : "idle") + ":app=codex\x1b\\",
  );
const render = () =>
  process.stdout.write(
    "\x1b[2J\x1b[H" +
      (busy ? "Working… esc to interrupt\r\n" : "") +
      "› " +
      draft +
      "\x1b[?2004h",
  );
process.stdin.setRawMode(true);
process.stdin.resume();
process.stdout.on("resize", render);
process.stdin.on("data", (data) => {
  buffer += data.toString();
  while (buffer) {
    if (buffer.startsWith("\x1b[200~")) {
      paste = true;
      buffer = buffer.slice(6);
      continue;
    }
    if (paste) {
      const end = buffer.indexOf("\x1b[201~");
      if (end < 0) return;
      draft += buffer.slice(0, end);
      buffer = buffer.slice(end + 6);
      paste = false;
      render();
      continue;
    }
    const c = buffer[0];
    buffer = buffer.slice(1);
    if (c === "\t") {
      fs.appendFileSync(
        log,
        JSON.stringify({ kind: "queued", text: draft }) + "\n",
      );
      draft = "";
      render();
    } else if (c === "\r") {
      fs.appendFileSync(
        log,
        JSON.stringify({ kind: "submitted", text: draft }) + "\n",
      );
      draft = "";
      busy = true;
      state(true);
      render();
    } else if (c === "\x15") {
      draft = "";
      render();
    } else if (c === "\x03") {
      process.exit(0);
    } else if (c === "\x04") {
      busy = false;
      state(false);
      render();
    } else {
      draft += c;
      render();
    }
  }
});
render();
state(false);
