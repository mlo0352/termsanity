const fs = require("node:fs");
const path = process.argv[2];
fs.writeFileSync(path, "");
process.stdout.write("COPY_THIS_TEXT\r\nInterrupt-test ready\r\n");
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on("data", (bytes) => {
  fs.appendFileSync(path, bytes);
  if (bytes.includes(3)) {
    process.stdout.write("\r\nTERMINAL_INTERRUPTED\r\n");
    process.exit(0);
  }
});
