// A hookless CLI that strands a delivery the way opencode can: either it fails
// with a provider error and keeps the prompt editable, or it goes silent while
// showing its work indicator.
const [mode = "error"] = process.argv.slice(2);
let input = "",
  pending = "",
  pasting = false,
  busy = false;
const draw = () => process.stdout.write("\x1b[2J\x1b[H\x1b[?2004h› " + input);
function submit() {
  if (busy || !input.trim()) return;
  busy = true;
  if (mode === "error") {
    process.stdout.write(
      "\x1b[2J\x1b[HInsufficient Balance (request_id: 3f1c-test)\r\n",
    );
    // opencode leaves the failed prompt in its box instead of returning to ready.
    // One editable line, so the prompt reader still sees a draft.
    process.stdout.write("› " + input.replace(/\r?\n/g, " "));
    return;
  }
  process.stdout.write("\x1b[2J\x1b[HWorking… esc to interrupt");
  if (mode === "retained")
    // The turn ends, but the CLI keeps the submitted prompt in its box, which
    // is what opencode does after a successful turn.
    setTimeout(() => {
      process.stdout.write(
        "\x1b[2J\x1b[HREADY_OK\r\n› " + input.replace(/\r?\n/g, " "),
      );
    }, 300);
}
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
      draw();
      continue;
    }
    const c = pending[0];
    pending = pending.slice(1);
    if (c === "\r") submit();
    else if (c === "\x03") process.exit(0);
    else if (c !== "\n") {
      input += c;
      draw();
    }
  }
});
draw();
