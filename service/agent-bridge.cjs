#!/usr/bin/env node
// Runs inside a receiving CLI's shell. Only that agent's restricted credential
// is inherited; never fall back to the human/controller credential.
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
async function main() {
  const [command = "whoami", file] = process.argv.slice(2);
  if (["help", "--help", "-h"].includes(command)) {
    console.log(
      JSON.stringify(
        {
          usage: "agent-bridge <command> [arguments.json | - for stdin]",
          commands: {
            whoami: {},
            tasks: { project_id: "project UUID" },
            messages: { project_id: "project UUID" },
            assign: {
              project_id: "project UUID",
              agent_id: "recipient UUID",
              instructions: "task",
              idempotency_key: "stable request key",
            },
            batch: {
              project_id: "project UUID",
              assignments: [
                { agent_id: "recipient UUID", instructions: "task" },
              ],
              idempotency_key: "stable batch key",
            },
            send: {
              project_id: "project UUID",
              to_agent_id: "recipient UUID",
              text: "message",
              idempotency_key: "stable request key",
            },
            result: { task_id: "task UUID", summary: "result" },
          },
          note: "Call whoami for your identity, project and permitted peers. Use a new key for new work; reuse the same key only when retrying the same request.",
        },
        null,
        2,
      ),
    );
    return;
  }
  const names = {
    whoami: "whoami",
    team: "whoami",
    agents: "list_agents",
    tasks: "list_tasks",
    messages: "list_messages",
    assign: "assign_task",
    batch: "assign_tasks",
    send: "send_message",
    result: "submit_result",
  };
  const name = names[command];
  if (!name)
    throw Error(
      "Use whoami, tasks, messages, assign, batch, send or result. Supply a JSON file (or - for stdin) for arguments.",
    );
  const url = process.env.TERMSANITY_MCP_URL,
    token = process.env.TERMSANITY_MCP_TOKEN;
  if (!url || !token)
    throw Error(
      "This shell has no TermSanity agent credential. Run from the managed agent terminal.",
    );
  const endpoint = new URL(url);
  if (
    !["127.0.0.1", "[::1]"].includes(endpoint.hostname) ||
    endpoint.protocol !== "http:"
  )
    throw Error("Agent bridge requires the local service endpoint");
  let arguments_ = {};
  if (file) {
    const source =
      file === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(file, "utf8");
    if (Buffer.byteLength(source) > 128 * 1024)
      throw Error("Arguments file is too large");
    arguments_ = JSON.parse(source);
  }
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: randomUUID(),
      method: "tools/call",
      params: { name, arguments: arguments_ },
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok)
    throw Error("Agent tool request failed: HTTP " + response.status);
  const result = await response.json();
  if (result.error) throw Error(result.error.message);
  const output = result.result;
  for (const item of output?.content || [])
    if (item.type === "text") process.stdout.write(item.text + "\n");
  if (output?.isError) process.exitCode = 1;
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
