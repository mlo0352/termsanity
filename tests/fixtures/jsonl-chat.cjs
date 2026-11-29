const { createInterface } = require("node:readline"),
  { randomUUID } = require("node:crypto");
const at = process.argv.indexOf("--resume");
const id = at >= 0 ? process.argv[at + 1] : randomUUID();
const emit = (value) => process.stdout.write(JSON.stringify(value) + "\n");
emit({ event: "ready", session_id: id });
createInterface({ input: process.stdin }).on("line", (line) => {
  const value = JSON.parse(line);
  if (value.cmd === "close") {
    emit({ event: "closed" });
    process.exit(0);
  }
  if (value.cmd === "turn") {
    emit({ event: "turn_start", session_id: id });
    setTimeout(() => {
      const reply = "ACK " + value.prompt;
      emit({ event: "assistant", text: reply });
      emit({ event: "turn_done", session_id: id, ok: true, reply });
    }, 120);
  }
});
