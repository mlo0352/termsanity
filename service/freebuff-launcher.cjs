// Scope instrumentation to this launcher process; no global provider files change.
const fs = require("node:fs"),
  path = require("node:path"),
  cp = require("node:child_process");
const [entry, ownerFile, epoch, ...args] = process.argv.slice(2);
const spawn = cp.spawn;
let generation = 0;
cp.spawn = function (command, argv, options) {
  if (command === process.execPath && Array.isArray(argv) && argv[0] === entry)
    argv = [__filename, entry, ownerFile, epoch, ...argv.slice(1)];
  const startedAt = Date.now();
  const child = spawn.call(this, command, argv, {
    ...options,
    windowsHide: true,
  });
  if (/^freebuff(?:[.-][\w.-]+)?(?:\.exe)?$/i.test(path.basename(command))) {
    child.once("spawn", () => {
      const owned = ++generation;
      const persist = (attempt = 0) => {
        if (owned !== generation) return;
        const temporary = ownerFile + "." + process.pid + ".tmp";
        try {
          const fd = fs.openSync(temporary, "w", 0o600);
          try {
            fs.writeSync(
              fd,
              JSON.stringify({
                pid: child.pid,
                launcherPid: process.pid,
                epoch,
                startedAt,
              }),
            );
            fs.fsyncSync(fd);
          } finally {
            fs.closeSync(fd);
          }
          fs.renameSync(temporary, ownerFile);
        } catch {
          try {
            fs.unlinkSync(temporary);
          } catch {}
          if (attempt < 20) setTimeout(() => persist(attempt + 1), 50).unref();
          else
            console.error(
              "Freebuff identity tracking could not be saved. Local chat history remains available.",
            );
        }
      };
      persist();
    });
  }
  return child;
};
process.argv = [process.execPath, entry, ...args];
try {
  const launcher = require(entry);
  if (typeof launcher.main !== "function")
    throw Error(
      "This Freebuff launcher does not expose its supported main entry.",
    );
  Promise.resolve(launcher.main()).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
