// Ask Codex for the hashes of only our generated lifecycle hooks. Trust is
// supplied in this invocation's config; no global settings or other hooks change.
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
(async () => {
  let text = "";
  for await (const data of process.stdin) text += data;
  const cfg = JSON.parse(text);
  const child = spawn(cfg.command, [...cfg.args, "app-server"], {
    cwd: cfg.cwd,
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const pending = new Map();
  let next = 0;
  const timer = setTimeout(() => {
    child.kill();
    process.exitCode = 1;
  }, 5000);
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    try {
      const message = JSON.parse(line);
      const p = pending.get(message.id);
      if (p) {
        pending.delete(message.id);
        message.error
          ? p.reject(new Error(message.error.message))
          : p.resolve(message.result);
      }
    } catch {}
  });
  child.stdin.on("error", () => {});
  child.on("error", () => {});
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      pending.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  try {
    await call("initialize", {
      clientInfo: { name: "termsanity_hooks", version: "1" },
      capabilities: { experimentalApi: true },
    });
    child.stdin.write(
      JSON.stringify({ method: "initialized", params: {} }) + "\n",
    );
    const result = await call("hooks/list", { cwds: [cfg.cwd] });
    const entries = result.data || result.entries || [];
    const hooks = entries
      .flatMap((e) => e.hooks || [])
      .filter(
        (h) =>
          h.source === "sessionFlags" &&
          h.command === cfg.hookCommand &&
          h.currentHash &&
          h.key,
      );
    // A partial response is not enough to suppress the CLI's review prompt.
    if (hooks.length !== 4)
      throw new Error(
        "Codex did not identify all four managed lifecycle hooks",
      );
    const config = await call("config/read", {
      includeLayers: true,
      cwd: cfg.cwd,
    });
    // Do not shadow another lifecycle hook configured in a user/project layer.
    // Older/managed configurations can retain completion-hook identity capture.
    for (const layer of config.layers || []) {
      if (
        JSON.stringify(layer.name || layer.source || {}).includes(
          "sessionFlags",
        )
      )
        continue;
      if (
        ["SessionStart", "UserPromptSubmit", "SessionEnd", "Interrupt"].some(
          (event) => layer.config?.hooks?.[event]?.length,
        )
      )
        throw new Error("Existing lifecycle hooks retained");
    }
    process.stdout.write(
      JSON.stringify({
        hooks: hooks.map((h) => ({
          key: h.key,
          hash: h.currentHash,
          trust: h.trustStatus,
        })),
        state: config.config?.hooks?.state || {},
      }),
    );
  } finally {
    clearTimeout(timer);
    lines.close();
    child.kill();
  }
})().catch(() => {
  process.exitCode = 1;
});
