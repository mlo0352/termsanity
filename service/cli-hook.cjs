// Invoked by provider hooks in this terminal instance only; never edits global CLI settings.
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const arg = (name) => {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
};
(async () => {
  const path = arg("--host"),
    provider = arg("--provider");
  if (!path) return;
  let input = "";
  if (provider === "codex") input = process.argv.at(-1);
  else
    for await (const chunk of process.stdin) {
      input += chunk;
      if (input.length > 1024 * 1024) break;
    }
  const value = JSON.parse(input || "{}");
  const event = value.hook_event_name || value.type || "";
  const kind =
    event === "agent-turn-complete" || event === "Stop"
      ? "complete"
      : event === "StopFailure"
        ? "failed"
        : event === "UserPromptSubmit"
          ? "busy"
          : event === "PermissionRequest" ||
              (event === "Notification" &&
                value.notification_type !== "idle_prompt")
            ? "attention"
            : event === "SessionStart"
              ? "session"
              : event === "Notification"
                ? "ready"
                : undefined;
  if (!kind) return;
  const body = {
    eventId: randomUUID(),
    kind,
    event,
    epoch: arg("--epoch"),
    sessionId: value["thread-id"] || value.session_id,
    result:
      value["last-assistant-message"] || value.last_assistant_message || "",
    turnId: value["turn-id"] || value.prompt_id,
  };
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const host = JSON.parse(fs.readFileSync(path, "utf8"));
      const r = await fetch("http://127.0.0.1:" + host.port + "/hook", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + host.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(1500),
      });
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
})().catch(() => {});
