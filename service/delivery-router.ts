import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import type {
  Agent,
  AgentMessage,
  Delivery,
  Session,
  Task,
} from "../src/types";
import type { CliReceipt } from "./cli-protocol";
import type { Store } from "./storage";
import { redact } from "./storage";
import { readJSON } from "./common";
import { normalizePrompt } from "./cli-screen";

type Hooks = {
  canDeliver?: (sessionId: string) => boolean;
  host: (id: string) => WebSocket | undefined;
  changed: () => void;
  event: (
    projectId: string,
    type: string,
    text: string,
    actor?: string,
    target?: string,
    taskId?: string,
  ) => unknown;
  api: (
    agent: Agent,
    delivery: Delivery,
  ) => Promise<{ status: string; text: string }>;
};
export class DeliveryRouter {
  private pumping = new Set<string>();
  constructor(
    private store: Store,
    private dir: string,
    private hooks: Hooks,
  ) {}
  enqueue(
    kind: "task" | "message",
    agent: Agent,
    text: string,
    actor: string,
    resourceId: string,
    order: number,
  ): Delivery {
    if (
      this.store
        .all<Delivery>("delivery", agent.projectId)
        .filter((d) => ["queued", "sending"].includes(d.status)).length >= 500
    )
      throw new Error("This project already has 500 pending deliveries");
    const from =
      actor === "human"
        ? "You"
        : this.store.get<Agent>("agent", actor.replace(/^agent:/, "")).name;
    const bridgeHint = ["generic", "free-pi"].includes(agent.provider)
      ? 'Team tools if not listed: PowerShell & $env:TERMSANITY_NODE $env:TERMSANITY_AGENT_BRIDGE whoami; Bash "$TERMSANITY_NODE" "$TERMSANITY_AGENT_BRIDGE" whoami. Use help instead of whoami for JSON arguments.\n'
      : "";
    const prompt = normalizePrompt(
      `[TermSanity ${kind} ${resourceId}]\nTo: ${agent.name} (agent_id: ${agent.id})\n${actor === "human" ? "" : "Sender agent_id: " + actor.replace(/^agent:/, "") + "\n"}${agent.role ? "Role: " + agent.role + "\n" : ""}Supervised relay; agent_id persists across chats. ${kind === "task" ? "Use submit_result with this task ID, or return a clear final answer." : "Return a clear answer; the sender can read it with list_messages."}\n${bridgeHint}From: ${from}\n\n${text}`,
    );
    const delivery: Delivery = {
      id: randomUUID(),
      projectId: agent.projectId,
      agentId: agent.id,
      conversationId:
        agent.nativeSessionId ||
        this.store.get<Session>("session", agent.terminalId).conversation
          ?.nativeId,
      kind,
      ...(kind === "task" ? { taskId: resourceId } : { messageId: resourceId }),
      text: prompt,
      actor,
      status: "queued",
      createdAt: new Date().toISOString(),
      order,
    };
    this.store.put("delivery", delivery);
    return delivery;
  }
  isBusy(agentId: string) {
    return (
      this.pumping.has(agentId) ||
      this.store
        .all<Delivery>("delivery")
        .some(
          (d) =>
            d.agentId === agentId &&
            ["sending", "delivered"].includes(d.status),
        )
    );
  }
  kick(agentId: string) {
    void this.pump(agentId).catch((e) => console.error("Delivery routing:", e));
  }
  private status(
    delivery: Delivery,
    status: Delivery["status"],
    error?: string,
  ) {
    this.store.put("delivery", { ...delivery, status, error });
    if (delivery.messageId) {
      const message = this.store.get<AgentMessage>(
        "message",
        delivery.messageId,
      );
      this.store.put("message", { ...message, status });
    }
    this.hooks.changed();
  }
  private acknowledge(d: Delivery) {
    const a = this.store.get<Agent>("agent", d.agentId),
      host = this.hooks.host(a.terminalId);
    if (host?.readyState === WebSocket.OPEN)
      host.send(JSON.stringify({ type: "delivery.ack", deliveryId: d.id }));
  }
  acceptReceipt(receipt: CliReceipt) {
    // Deliveries are keyed by ID, so a receipt never needs a full table scan.
    const d = (() => {
      try {
        return this.store.get<Delivery>("delivery", receipt.id);
      } catch {
        return undefined;
      }
    })();
    if (!d) return;
    if (["cancelled", "completed", "failed"].includes(d.status)) {
      if (receipt.phase === "completed") this.acknowledge(d);
      return;
    }
    if (receipt.phase === "prepared") {
      if (d.status !== "sending") this.status(d, "sending");
      return;
    }
    if (receipt.phase === "submitted") {
      if (d.status === "delivered") return;
      this.store.transaction(() => {
        this.store.put("delivery", {
          ...d,
          status: "delivered",
          hostEpoch: receipt.epoch,
          deliveredAt: receipt.submittedAt,
          error: undefined,
        });
        if (d.taskId) {
          const task = this.store.get<Task>("task", d.taskId);
          if (!["cancelled", "completed", "failed"].includes(task.status))
            this.store.put("task", { ...task, status: "running" });
        }
        if (d.messageId)
          this.store.put("message", {
            ...this.store.get("message", d.messageId),
            status: "delivered",
          });
        this.store.event(
          d.projectId,
          d.kind + ".delivered",
          d.text,
          d.actor,
          d.agentId,
          d.taskId,
        );
      });
      this.hooks.changed();
      return;
    }
    if (receipt.phase === "completed") {
      const status = receipt.failed ? "failed" : "completed",
        result = redact(receipt.result || "");
      this.store.transaction(() => {
        this.store.put("delivery", {
          ...d,
          status,
          completedAt: receipt.completedAt,
          result,
          error: undefined,
        });
        if (d.taskId) {
          const task = this.store.get<Task>("task", d.taskId);
          if (!["cancelled", "completed", "failed"].includes(task.status))
            this.store.put("task", { ...task, status, result });
        }
        if (d.messageId)
          this.store.put("message", {
            ...this.store.get("message", d.messageId),
            status,
            reply: result,
          });
        this.store.event(
          d.projectId,
          d.kind + "." + status,
          result || "Agent turn finished",
          "agent:" + d.agentId,
          d.actor.startsWith("agent:") ? d.actor.slice(6) : d.agentId,
          d.taskId,
        );
      });
      this.acknowledge(d);
      this.hooks.changed();
      this.kick(d.agentId);
      return;
    }
    const error = receipt.error || "Delivery needs review before retrying";
    if (d.status === "uncertain" && d.error === error) return;
    this.store.transaction(() => {
      this.status(d, "uncertain", error);
      if (d.taskId) {
        const task = this.store.get<Task>("task", d.taskId);
        if (!["completed", "cancelled"].includes(task.status))
          this.store.put("task", { ...task, status: "interrupted" });
      }
      this.store.event(
        d.projectId,
        "delivery.uncertain",
        error,
        "service",
        d.agentId,
        d.taskId,
      );
    });
    this.hooks.changed();
  }
  rejected(deliveryId: string, error: string) {
    const d = (() => {
      try {
        return this.store.get<Delivery>("delivery", deliveryId);
      } catch {
        return undefined;
      }
    })();
    if (d && d.status === "sending") {
      this.status(d, "queued", error);
    }
  }
  hostEnded(agentId: string) {
    for (const d of this.store
      .all<Delivery>("delivery")
      .filter(
        (d) =>
          d.agentId === agentId && ["sending", "delivered"].includes(d.status),
      ))
      this.acceptReceipt({
        id: d.id,
        epoch: d.hostEpoch || "",
        hash: "",
        phase: "uncertain",
        at: new Date().toISOString(),
        error: "The CLI terminal ended; review its last output before retrying",
      });
  }
  /**
   * Some TUIs (opencode among them) keep a failed prompt in their input box and
   * never report a result. A human can retire that attempt, review the terminal,
   * and then use retry instead of restarting the agent.
   */
  review(id: string) {
    const d = this.store.get<Delivery>("delivery", id);
    if (d.status !== "delivered")
      throw new Error(
        "Only a submitted delivery with no recorded response can be marked for review",
      );
    const reason =
      "Marked for review: the CLI never reported a response. Check the terminal, then retry.";
    this.store.transaction(() => {
      this.status(d, "uncertain", reason);
      if (d.taskId) {
        const task = this.store.get<Task>("task", d.taskId);
        if (!["completed", "cancelled", "failed"].includes(task.status))
          this.store.put("task", { ...task, status: "interrupted" });
      }
      if (d.messageId)
        this.store.put("message", {
          ...this.store.get("message", d.messageId),
          status: "uncertain",
        });
      this.store.event(
        d.projectId,
        "delivery.uncertain",
        reason,
        "human",
        d.agentId,
        d.taskId,
      );
    });
    this.hooks.changed();
    return this.store.get<Delivery>("delivery", id);
  }
  retry(id: string) {
    const old = this.store.get<Delivery>("delivery", id);
    if (!["uncertain", "failed"].includes(old.status))
      throw new Error("Only failed or uncertain deliveries can be retried");
    const next = {
      ...old,
      id: randomUUID(),
      status: "queued" as const,
      createdAt: new Date().toISOString(),
      order: Date.now(),
      hostEpoch: undefined,
      conversationId: this.store.get<Agent>("agent", old.agentId)
        .nativeSessionId,
      error: undefined,
      result: undefined,
      deliveredAt: undefined,
      completedAt: undefined,
    };
    this.store.transaction(() => {
      const event = this.store.event(
        old.projectId,
        "delivery.retryRequested",
        "Human requested another attempt after reviewing delivery state",
        "human",
        old.agentId,
        old.taskId,
      );
      next.order = event.seq;
      this.store.put("delivery", { ...old, status: "cancelled" });
      this.store.put("delivery", next);
      if (old.taskId)
        this.store.put("task", {
          ...this.store.get("task", old.taskId),
          status: "queued",
          deliveryId: next.id,
        });
      if (old.messageId)
        this.store.put("message", {
          ...this.store.get("message", old.messageId),
          status: "queued",
          deliveryId: next.id,
        });
    });
    this.hooks.changed();
    this.kick(old.agentId);
    return next;
  }
  async reconcile(agent: Agent, session: Session) {
    if (agent.adapter === "app-server" || !session.cli) return;
    const config = readJSON(join(this.dir, "hosts", session.id + ".json"));
    if (!config?.port) return;
    for (const d of this.store
      .all<Delivery>("delivery", agent.projectId)
      .filter(
        (d) =>
          d.agentId === agent.id && ["sending", "delivered"].includes(d.status),
      )) {
      try {
        const response = await fetch(
          `http://127.0.0.1:${config.port}/delivery?id=${d.id}`,
          {
            headers: { Authorization: `Bearer ${config.token}` },
            signal: AbortSignal.timeout(1000),
          },
        );
        if (response.ok)
          this.acceptReceipt((await response.json()) as CliReceipt);
        else if (
          response.status === 404 &&
          d.status === "sending" &&
          d.hostEpoch === session.cli.epoch
        )
          this.status(d, "queued");
        else if (response.status === 404)
          this.acceptReceipt({
            id: d.id,
            epoch: d.hostEpoch || "",
            hash: "",
            phase: "uncertain",
            at: new Date().toISOString(),
            error: "The current CLI host has no receipt for this attempt",
          });
      } catch {}
    }
  }
  async pump(agentId: string) {
    if (this.pumping.has(agentId)) return;
    this.pumping.add(agentId);
    let again = false;
    try {
      const a = this.store.get<Agent>("agent", agentId),
        session = this.store.get<Session>("session", a.terminalId);
      await this.reconcile(a, session);
      if (this.hooks.canDeliver?.(session.id) === false) return;
      const all = this.store
        .all<Delivery>("delivery", a.projectId)
        .filter((d) => d.agentId === a.id);
      if (
        a.mode !== "orchestrated" ||
        all.some((d) =>
          ["sending", "delivered", "uncertain"].includes(d.status),
        )
      )
        return;
      const delivery = all
        .filter(
          (d) =>
            d.status === "queued" &&
            (!d.taskId ||
              this.store.get<Task>("task", d.taskId).status === "queued"),
        )
        .sort(
          (a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt),
        )[0];
      if (!delivery) return;
      if (
        delivery.conversationId &&
        delivery.conversationId !==
          (a.nativeSessionId || session.conversation?.nativeId)
      ) {
        this.status(
          delivery,
          "uncertain",
          "This prompt belongs to another conversation opened in this terminal. Resume that conversation, or review and retry it explicitly for the selected chat.",
        );
        if (delivery.taskId)
          this.store.put("task", {
            ...this.store.get<Task>("task", delivery.taskId),
            status: "interrupted",
          });
        return;
      }
      if (
        delivery.actor.startsWith("agent:") &&
        !this.store
          .all("edge")
          .some(
            (e) =>
              e.source === delivery.actor.slice(6) &&
              e.target === a.id &&
              e.capabilities.includes(
                delivery.kind === "task" ? "delegate" : "message",
              ),
          )
      ) {
        this.acceptReceipt({
          id: delivery.id,
          epoch: "permission",
          hash: "",
          phase: "completed",
          at: new Date().toISOString(),
          failed: true,
          result: "The connection permission was removed before delivery",
        });
        return;
      }
      if (a.adapter === "app-server") {
        this.status(delivery, "sending");
        try {
          const result = await this.hooks.api(a, delivery);
          this.acceptReceipt({
            id: delivery.id,
            epoch: "app-server",
            hash: "",
            phase: result.status === "interrupted" ? "uncertain" : "completed",
            at: new Date().toISOString(),
            completedAt: new Date().toISOString(),
            result: result.text,
            failed: result.status !== "completed",
            error:
              result.status === "interrupted"
                ? "Agent turn interrupted"
                : undefined,
          });
        } catch (e: any) {
          this.acceptReceipt({
            id: delivery.id,
            epoch: "app-server",
            hash: "",
            phase: "completed",
            at: new Date().toISOString(),
            completedAt: new Date().toISOString(),
            result: e.message,
            failed: true,
          });
        }
        again = true;
        return;
      }
      const host = this.hooks.host(session.id);
      if (
        !host ||
        session.state !== "running" ||
        session.cli?.processKind !== "agent-cli" ||
        session.cli.state !== "ready" ||
        !session.cli.automation
      )
        return;
      this.store.put("delivery", {
        ...delivery,
        status: "sending",
        hostEpoch: session.cli.epoch,
        error: undefined,
      });
      this.hooks.changed();
      host.send(
        JSON.stringify({
          type: "deliver",
          id: session.id,
          deliveryId: delivery.id,
          text: delivery.text,
        }),
      );
    } finally {
      this.pumping.delete(agentId);
      if (again)
        for (const a of this.store.all<Agent>("agent")) this.kick(a.id);
    }
  }
}
