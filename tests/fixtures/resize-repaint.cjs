// Reproduce an inline agent clearing and re-emitting its entire history.
const fs = require("node:fs");
const log = process.argv[2];
let generation = 0,
  writer,
  paused = false,
  index = 0;
const record = (value) => fs.appendFileSync(log, JSON.stringify(value) + "\n");
const size = () => `${process.stdout.columns}x${process.stdout.rows}`;
const initial = () =>
  process.stdout.write("\x1b[2J\x1b[HREADY FRAME " + size() + "\r\nPrompt > ");
const rebuild = () => {
  const own = ++generation;
  clearInterval(writer);
  paused = false;
  index = 0;
  record({ type: "resize", generation: own, size: size() });
  // Delay and fragment the erase, as real resize reflow can be deferred.
  setTimeout(() => {
    if (own !== generation) return;
    process.stdout.write("\x1b[");
    setTimeout(() => {
      if (own !== generation) return;
      process.stdout.write("2J\x1b[3J\x1b[H\x1b[?2026h");
      writer = setInterval(() => {
        if (own !== generation || paused) return;
        for (let j = 0; j < 12; j++)
          process.stdout.write(
            `REBUILD_ROW ${String(index++).padStart(4, "0")} historical transcript text\r\n`,
          );
        if (index === 300) {
          paused = true;
          process.stdout.write("\x1b[6n");
          // The terminal must keep parsing/answering queries while covered.
          setTimeout(() => {
            if (own === generation && paused) {
              record({ type: "query-timeout" });
              paused = false;
            }
          }, 1200);
        }
        if (index >= 900) {
          clearInterval(writer);
          process.stdout.write(
            "\x1b[2J\x1b[HFINAL FRAME " + size() + "\r\nPrompt > \x1b[?2026l",
          );
          record({ type: "finished", generation: own, size: size() });
        }
      }, 20);
    }, 10);
  }, 90);
};
process.stdin.setRawMode(true);
process.stdin.resume();
let input = "";
process.stdin.on("data", (data) => {
  input = (input + data.toString()).slice(-128);
  if (/\x1b\[\d+;\d+R/.test(input)) {
    input = "";
    paused = false;
    record({ type: "query-reply" });
  } else record({ type: "input", data: data.toString() });
});
process.stdout.on("resize", rebuild);
initial();
