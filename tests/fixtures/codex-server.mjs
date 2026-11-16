import { createInterface } from "node:readline";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
let start,
  held = false;
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize")
    send({ id: m.id, result: { userAgent: "test" } });
  if (["thread/start", "thread/resume"].includes(m.method))
    send({
      id: m.id,
      result: { thread: { id: m.params.threadId || "test-thread" } },
    });
  if (m.method === "thread/resume")
    send({ method: "test/resumed", params: {} });
  if (m.method === "turn/start") {
    if (m.params.input[0].text === "crash") {
      process.exit(9);
      return;
    }
    start = m.params;
    send({
      id: m.id,
      result: { turn: { id: "test-turn", status: "inProgress" } },
    });
    send({ method: "turn/started", params: { turn: { id: "test-turn" } } });
    if (start.input[0].text === "wait") {
      held = true;
      return;
    }
    send({
      method: "item/commandExecution/requestApproval",
      id: 999,
      params: {
        threadId: "test-thread",
        turnId: "test-turn",
        command: "git status",
      },
    });
  }
  if (m.id === 999 && m.result) {
    send({
      method: "item/agentMessage/delta",
      params: { delta: "Task result from structured provider" },
    });
    send({
      method: "item/completed",
      params: {
        item: {
          type: "agentMessage",
          text: "Task result from structured provider",
        },
      },
    });
    send({
      method: "turn/completed",
      params: {
        turn: {
          id: "test-turn",
          status: m.result.decision === "accept" ? "completed" : "interrupted",
        },
      },
    });
  }
  if (m.method === "turn/interrupt") {
    send({ id: m.id, result: {} });
    send({
      method: "turn/completed",
      params: { turn: { id: "test-turn", status: "interrupted" } },
    });
  }
});
