// Quiet scrollback fixture. Real PTY resize events are counted separately.
const fs = require("node:fs");
const log = process.argv[2];
let line = 0;
// Pace output so ConPTY exposes real scrollback, rather than one final screen
// after an enormous write that finishes before the first paint.
const output = setInterval(() => {
  process.stdout.write(`Saved line ${String(line++).padStart(4, "0")}\r\n`);
  if (line === 450) {
    clearInterval(output);
    process.stdout.write("READY FOR RESIZE\r\n");
  }
}, 5);
process.stdout.on("resize", () => fs.appendFileSync(log, JSON.stringify({ cols: process.stdout.columns, rows: process.stdout.rows }) + "\n"));
process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.on("data", () => {});
