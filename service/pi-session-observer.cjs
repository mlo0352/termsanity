// Read-only telemetry from files written by this exact CLI process. Do not
// scan other processes' histories or infer identity from the newest file.
const fs = require("node:fs"),
  { syncBuiltinESMExports } = require("node:module"),
  { randomUUID } = require("node:crypto");
const hostFile = process.env.TERMSANITY_HOST_FILE,
  epoch = process.env.TERMSANITY_CLI_EPOCH;
if (hostFile && epoch) {
  const journal = require("./identity-journal.cjs"),
    fds = new Map(),
    original = {
      openSync: fs.openSync,
      closeSync: fs.closeSync,
      writeFileSync: fs.writeFileSync,
      appendFileSync: fs.appendFileSync,
    };
  let activeId,
    lastId,
    chain = Promise.resolve();
  const paths = new Map();
  function hook(kind, result = "") {
    const sessionId = activeId;
    chain = chain.then(async () => {
      try {
        const h = JSON.parse(fs.readFileSync(hostFile, "utf8"));
        await fetch("http://127.0.0.1:" + h.port + "/hook", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + h.token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            kind,
            epoch,
            eventId: randomUUID(),
            sessionId,
            source: "native-session-write",
            cwd: process.cwd(),
            result,
          }),
          signal: AbortSignal.timeout(2000),
        });
      } catch {}
    });
  }
  function inspect(path, data, messages = false) {
    try {
      if (
        typeof path !== "string" ||
        !/[\\/]\.free-pi[\\/]agent[\\/]sessions[\\/].+\.jsonl$/.test(path)
      )
        return;
      // A resumed file is appended without rewriting its header. Read only
      // the header of this exact file being written, never scan other chats.
      if (messages && !paths.has(path)) {
        const fd = original.openSync(path, "r");
        try {
          const header = Buffer.alloc(8192);
          const length = fs.readSync(fd, header, 0, header.length, 0);
          inspect(
            path,
            header.subarray(0, length).toString("utf8").split("\n")[0],
          );
        } finally {
          original.closeSync(fd);
        }
      }
      if (paths.has(path)) activeId = paths.get(path);
      for (const line of String(data).split("\n")) {
        if (!line.startsWith("{")) continue;
        let e;
        try {
          e = JSON.parse(line);
        } catch {
          continue;
        }
        if (e.type === "session" && /^[a-f\d-]{36}$/i.test(e.id)) {
          activeId = e.id;
          paths.set(path, e.id);
          if (lastId === activeId) continue;
          lastId = activeId;
          journal.append(hostFile, {
            epoch,
            nativeId: activeId,
            provider: "free-pi",
            kind: "session",
            source: "native-session-write",
            cwd: e.cwd || process.cwd(),
            active: true,
          });
          hook("session");
        }
        if (messages && activeId && e.type === "message" && e.message) {
          const m = e.message;
          if (m.role === "user") hook("busy");
          if (
            m.role === "assistant" &&
            ["stop", "length", "error", "aborted"].includes(m.stopReason)
          ) {
            const result = Array.isArray(m.content)
              ? m.content
                  .filter((c) => c.type === "text")
                  .map((c) => c.text)
                  .join("\n")
              : String(m.content || "");
            hook(
              ["error", "aborted"].includes(m.stopReason)
                ? "failed"
                : "complete",
              result.slice(0, 128000),
            );
          }
        }
      }
    } catch {}
  }
  fs.openSync = function (path, ...args) {
    const fd = original.openSync.call(this, path, ...args);
    if (typeof path === "string" && /[wa]/.test(String(args[0])))
      fds.set(fd, { path, fresh: String(args[0]).includes("x") });
    return fd;
  };
  fs.closeSync = function (fd) {
    try {
      return original.closeSync.call(this, fd);
    } finally {
      fds.delete(fd);
    }
  };
  fs.writeFileSync = function (file, data, ...args) {
    const result = original.writeFileSync.call(this, file, data, ...args);
    const entry = typeof file === "number" ? fds.get(file) : null;
    inspect(entry?.path || file, data, entry?.fresh === true);
    return result;
  };
  fs.appendFileSync = function (file, data, ...args) {
    const result = original.appendFileSync.call(this, file, data, ...args);
    inspect(typeof file === "number" ? fds.get(file)?.path : file, data, true);
    return result;
  };
  syncBuiltinESMExports();
}
