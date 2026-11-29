// Identity metadata only. Never stores hook prompts, results or credentials.
const fs = require("node:fs");
const valid = (r) =>
  r &&
  typeof r.epoch === "string" &&
  r.epoch.length <= 80 &&
  typeof r.nativeId === "string" &&
  /^[\w][\w.-]{0,159}$/.test(r.nativeId) &&
  typeof r.provider === "string" &&
  /^[\w-]{1,32}$/.test(r.provider);
const fileFor = (hostFile) => hostFile + ".conversations.jsonl";
function read(hostFile, epoch) {
  try {
    const file = fileFor(hostFile),
      stat = fs.statSync(file);
    // SQLite retains indexed older entries; cap raw reads if a terminal has
    // accumulated an unusually large transition journal.
    const size = Math.min(stat.size, 16 * 1024 * 1024),
      fd = fs.openSync(file, "r");
    let value;
    try {
      const b = Buffer.alloc(size);
      fs.readSync(fd, b, 0, size, stat.size - size);
      value = b.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
    return value.split("\n").flatMap((line) => {
      try {
        const r = JSON.parse(line);
        return valid(r) && (!epoch || r.epoch === epoch) ? [r] : [];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}
function append(hostFile, record) {
  if (!valid(record)) return false;
  const row = {
    epoch: record.epoch,
    nativeId: record.nativeId,
    provider: record.provider,
    at: record.at || new Date().toISOString(),
    kind: String(record.kind || "session").slice(0, 32),
    source: String(record.source || "hook").slice(0, 40),
    cwd: typeof record.cwd === "string" ? record.cwd.slice(0, 2048) : undefined,
  };
  row.active = record.active !== false;
  const file = fileFor(hostFile);
  // Hooks and the host can report the same identity. Duplicate transitions are
  // harmless, but skip the common repeated-turn case without reading the log.
  let last;
  try {
    const fd = fs.openSync(file, "r"),
      size = fs.fstatSync(fd).size,
      n = Math.min(size, 4096),
      b = Buffer.alloc(n);
    try {
      fs.readSync(fd, b, 0, n, size - n);
      last = b.toString("utf8").trim().split("\n").at(-1);
    } finally {
      fs.closeSync(fd);
    }
    last = JSON.parse(last);
  } catch {}
  if (
    last?.nativeId === row.nativeId &&
    last?.provider === row.provider &&
    last?.epoch === row.epoch &&
    last?.active === row.active
  ) {
    const fd = fs.openSync(file, "a", 0o600);
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    return false;
  }
  const fd = fs.openSync(file, "a", 0o600);
  try {
    fs.writeSync(fd, "\n" + JSON.stringify(row) + "\n");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return true;
}
module.exports = { read, append, fileFor };
