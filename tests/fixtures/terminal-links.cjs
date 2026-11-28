const fs = require("node:fs");
const input = process.argv[2];
if (input) fs.writeFileSync(input, "");
const plain = "https://example.com/admin?q=hello%20world&path=%2Fteam#reports";
const labeled = "https://example.com/hidden-target?from=codex#details";
const wrapped =
  "https://example.com/reports/" + "abcdefghij".repeat(28) + "?download=1";
let size = "";
function draw() {
  const nextSize = process.stdout.columns + "x" + process.stdout.rows;
  if (size === nextSize) return;
  size = nextSize;
  process.stdout.write(
    "\x1b[2J\x1b[H01234567890123456789" +
      "\x1b[2;1H" +
      plain +
      "\x1b[4;1H\x1b]8;;" +
      labeled +
      "\x07Production admin\x1b]8;;\x07" +
      "\x1b[6;1H\x1b]8;;javascript:alert(1)\x07Unsafe link\x1b]8;;\x07" +
      "\x1b[8;1H日本語 café " +
      plain +
      "\x1b[10;1H" +
      wrapped +
      "\x1b[16;1HOrdinary terminal text" +
      "\x1b[?1000h\x1b[?1006h",
  );
}
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on("data", (d) => {
  if (input) fs.appendFileSync(input, d);
});
process.stdout.on("resize", draw);
draw();
