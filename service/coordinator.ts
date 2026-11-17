import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { join } from "node:path";
import {
  existsSync,
  openSync,
  closeSync,
  readdirSync,
  mkdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { open as openFile } from "node:fs/promises";
import { randomUUID as id, createHash } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { z } from "zod";
import { parse, stringify } from "yaml";
import { backup } from "node:sqlite";
import { Store, redact } from "./storage";
import { atomicJSON, readJSON, token, alive, isOriginAllowed } from "./common";
import { makeProject } from "./seed";
import type {
  Session,
  Agent,
  Project,
  Layout,
  Task,
  Delivery,
  AgentMessage,
} from "../src/types";
import { CodexAdapter } from "./provider";
import { retireUnusedExamples } from "./cleanup";
import { DeliveryRouter } from "./delivery-router";
import { normalizePrompt, isTerminalResponse } from "./cli-screen";
import { CliMonitor, recoverLostInput } from "./cli-monitor";
import { CODEX_DEFAULT_ARGS } from "../src/cli-defaults";
import { VERSION } from "./version";
import { readLogTail, serviceLogPath } from "./diagnostics";
import { loadSettings, saveSettings, type Settings } from "./settings";
import { Vault } from "./vault";
import {
  CHAT_SOURCES,
  indexChats,
  searchChats,
  sourceInfo,
} from "./chat-history";
import { searchOutput } from "./terminal-search";
import { playSound, toast } from "./notify";
import { changeSummary, fileDiff } from "./summary";
import { historyStats, prune } from "./retention";
import { homedir } from "node:os";

const str = z.string().min(1).max(32000),
  key = z.string().uuid();

/** Attachments travel to a CLI as absolute paths it can open itself. */
function withAttachments(
  text: string,
  attachments: { path: string }[] = [],
) {
  if (!attachments.length) return text;
  return (
    text +
    "\n\nAttached files:\n" +
    attachments.map((a) => "- " + a.path).join("\n")
  );
}
const tabSchema = z.object({
  id: key,
  kind: z.enum([
    "terminal",
    "agent",
    "chat",
    "logs",
    "events",
    "tasks",
    "graph",
    "notes",
  ]),
  title: z.string().min(1).max(120),
  subjectId: key.optional(),
});
const layoutSchema: z.ZodType<any> = z.lazy(() =>
  z.union([
    z.object({
      id: key,
      type: z.literal("group"),
      tabs: z.array(tabSchema).max(100),
      active: z.string(),
    }),
    z.object({
      id: key,
      type: z.literal("split"),
      direction: z.enum(["row", "column"]),
      ratio: z.number().min(0.1).max(0.9),
      children: z.tuple([layoutSchema, layoutSchema]),
    }),
  ]),
);
export async function runCoordinator(dir: string) {
  const store = new Store(dir);
  retireUnusedExamples(store, dir);
  const vault = new Vault(store);
  store.vault = vault;
  let settings = loadSettings(store);
  const secret = token();
  const startedAt = new Date().toISOString();
  const clients = new Set<WebSocket>();
  const uiWindows=new Map<string,{id:string;pid:number;handle:number;paneId?:string;at:number}>();
  const subscriptions = new Map<WebSocket, Set<string>>();
  const owners = new Map<string, WebSocket>();
  const hosts = new Map<string, WebSocket>();
  const monitors = new Map<string, CliMonitor>();
  const buffers = new Map<string, { data: string; seq: number }>();
  const starting = new Map<string, Promise<any>>();
  const providers = new Map<string, CodexAdapter>();
  const activeTasks = new Set<string>();
  const deliveryRouter = new DeliveryRouter(store, dir, {
    host: (id) => hosts.get(id),
    changed,
    event,
    api: runApiDelivery,
  });
  function send(ws: WebSocket, value: any) {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 2 * 1024 * 1024) {
      ws.close(1013, "Slow consumer");
      return;
    }
    ws.send(JSON.stringify(value));
  }
  function broadcast(value: any) {
    for (const ws of clients) send(ws, value);
  }
  let changeTimer: ReturnType<typeof setTimeout> | undefined;
  function changed() {
    if (!changeTimer)
      changeTimer = setTimeout(() => {
        changeTimer = undefined;
        broadcast({ type: "changed" });
      }, 40);
  }
  function event(
    projectId: string,
    type: string,
    text: string,
    actor = "human",
    target?: string,
    taskId?: string,
  ) {
    const e = store.event(projectId, type, text, actor, target, taskId);
    broadcast({ type: "event", event: e });
    changed();
    notifyEvent(e);
    return e;
  }
  const ALERT_TITLE: Record<string, string> = {
    "task.completed": "Agent finished a task",
    "task.failed": "Agent task failed",
    "task.interrupted": "Agent work needs review",
    "approval.required": "Agent is waiting for approval",
    "delivery.uncertain": "Delivery needs review",
  };
  function notifyEvent(e: { projectId: string; type: string; text: string }) {
    if (!settings.notifications.enabled) return;
    const title = ALERT_TITLE[e.type];
    if (!title) return;
    const project = store.all<Project>("project").find((p) => p.id === e.projectId);
    if (settings.notifications.toast)
      toast(title + (project ? " · " + project.name : ""), e.text.slice(0, 300));
    if (settings.notifications.sound)
      playSound(settings.notifications.soundPath || undefined);
  }
  function workspaceRoot(projectId: string, agentId?: string) {
    const project = store.get<Project>("project", projectId);
    if (!agentId) return project.root;
    const a = store.get<Agent>("agent", agentId);
    if (a.projectId !== projectId)
      throw new Error("Agent belongs to another project");
    const s = store.get<Session>("session", a.terminalId);
    return s.lastCwd || s.cwd || project.root;
  }
  function setSession(session: Session) {
    store.put("session", session);
    changed();
  }
  function snapshot() {
    return {
      settings,
      vault: vault.status(),
      outbox: store
        .all<any>("outbox")
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
        .slice(0, 200),
      projects: store.all("project"),
      promptBackups: store.db
        .prepare(
          "SELECT json FROM resources WHERE kind='prompt-backup' AND json_extract(json,'$.status')<>'dismissed' ORDER BY CASE json_extract(json,'$.status') WHEN 'needs-review' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, rowid DESC LIMIT 500",
        )
        .all()
        .map((r) => JSON.parse(String(r.json))),
      composerDrafts: store.all("composer-draft"),
      nativeDrafts: store.all("native-draft").filter((d) => d.text),
      sessions: store.all("session").map((s: any) => ({
        ...s,
        owner: owners.has(s.id) ? "claimed" : undefined,
      })),
      agents: store.all("agent"),
      tasks: store.all("task"),
      deliveries: store
        .all<Delivery>("delivery")
        .sort((a, b) => b.order - a.order)
        .slice(0, 500),
      messages: store
        .all<AgentMessage>("message")
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 250),
      chats: store
        .all<any>("chat")
        .map((c) => ({ ...c, text: store.reveal(c.text) })),
      edges: store.all("edge"),
      logs: store.all("log"),
      savedLayouts: store.all("saved-layout"),
      approvals: store.all("approval"),
      events: store.events(undefined, undefined, undefined, 100),
      service: { pid: process.pid, startedAt, dataDir: dir },
    };
  }
  async function attach(session: Session) {
    const cfg = readJSON(join(dir, "hosts", session.id + ".json"));
    if (!cfg?.port || !alive(cfg.pid)) return false;
    try {
      const response = await fetch(`http://127.0.0.1:${cfg.port}`, {
        headers: { Authorization: `Bearer ${cfg.token}` },
        signal: AbortSignal.timeout(1000),
      });
      if (!response.ok) return false;
      const health = (await response.json()) as any;
      if (health.state === "exited") {
        setSession({
          ...session,
          state: "exited",
          exitCode: health.exitCode,
          lastCwd: health.lastCwd,
        });
        try {
          process.kill(cfg.pid);
        } catch {}
        return false;
      }
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${cfg.port}`, {
          headers: { Authorization: `Bearer ${cfg.token}` },
        });
        const t = setTimeout(() => {
          ws.terminate();
          reject(new Error("Terminal host timeout"));
        }, 2000);
        ws.once("error", (e) => {
          clearTimeout(t);
          reject(e);
        });
        ws.once("open", () => {
          clearTimeout(t);
          hosts.set(session.id, ws);
          resolve();
        });
        ws.on("message", (raw) => {
          try {
            const msg = JSON.parse(raw.toString());
            let s = store.get<Session>("session", session.id);
            if (msg.type === "replay") {
              monitors.get(s.id)?.dispose();
              buffers.set(s.id, { data: msg.data, seq: msg.seq });
              setSession({
                ...s,
                state: msg.state,
                pid: msg.pid,
                lastCwd: msg.lastCwd,
                error: undefined,
                cli: msg.cli,
              });
              const monitor = new CliMonitor(store, s.id, changed);
              monitors.set(s.id, monitor);
              monitor.replay(msg.data || "", msg.pid, msg.cli);
              const agent = s.agentId
                ? store.get<Agent>("agent", s.agentId)
                : undefined;
              if (agent) {
                ws.send(
                  JSON.stringify({
                    type: "automation",
                    enabled: agent.mode === "orchestrated",
                  }),
                );
                if (msg.latestReceipt)
                  deliveryRouter.acceptReceipt(msg.latestReceipt);
                deliveryRouter.kick(agent.id);
              }
            }
            if (msg.type === "output") {
              monitors.get(s.id)?.feed(msg.data || "");
              s = store.get<Session>("session", s.id);
              const prev = buffers.get(s.id) || { data: "", seq: 0 };
              buffers.set(s.id, {
                data: (prev.data + msg.data).slice(-512 * 1024),
                seq: msg.seq,
              });
              if (msg.lastCwd && msg.lastCwd !== s.lastCwd) {
                s = { ...s, lastCwd: msg.lastCwd };
                store.put("session", s);
              }
            }
            if (msg.type === "exit") {
              monitors.get(s.id)?.lost();
              setSession({ ...s, state: "exited", exitCode: msg.exitCode });
              event(
                s.projectId,
                "terminal.exited",
                `${s.title} exited (${msg.exitCode})`,
                "service",
                s.id,
              );
              if (s.agentId) deliveryRouter.hostEnded(s.agentId);
            }
            if (msg.type === "cli.state") {
              store.put("session", { ...s, cli: msg.cli });
              monitors.get(s.id)?.hostState(msg.cli);
              changed();
              if (s.agentId) deliveryRouter.kick(s.agentId);
            }
            if (msg.type === "delivery.receipt")
              deliveryRouter.acceptReceipt(msg.receipt);
            if (msg.type === "delivery.rejected" && msg.deliveryId)
              deliveryRouter.rejected(msg.deliveryId, msg.error);
            if (msg.type === "cli.event" && s.agentId) {
              if (msg.event.sessionId)
                store.put("agent", {
                  ...store.get("agent", s.agentId),
                  nativeSessionId: msg.event.sessionId,
                });
              changed();
            }
            for (const client of clients)
              if (subscriptions.get(client)?.has(s.id)) send(client, msg);
          } catch (e) {
            console.error("Host event:", e);
          }
        });
        ws.on("close", () => {
          if (hosts.get(session.id) === ws) {
            hosts.delete(session.id);
            const s = store.get<Session>("session", session.id);
            if (s.state === "running")
              setSession({ ...s, state: "interrupted" });
            if (!alive(readJSON(join(dir, "hosts", s.id + ".json"))?.pid))
              monitors.get(s.id)?.lost();
            monitors.get(s.id)?.dispose();
            monitors.delete(s.id);
            if (
              s.agentId &&
              !alive(readJSON(join(dir, "hosts", s.id + ".json"))?.pid)
            )
              deliveryRouter.hostEnded(s.agentId);
          }
        });
      });
      return true;
    } catch {
      return false;
    }
  }
  async function startSession(sid: string, restarted = false) {
    if (starting.has(sid)) return starting.get(sid);
    const work = (async () => {
      let s = store.get<Session>("session", sid);
      if (
        hosts.get(sid)?.readyState === WebSocket.OPEN &&
        s.state === "running"
      )
        return s;
      if (await attach(s)) return store.get("session", sid);
      if (hosts.size >= 40)
        throw new Error(
          "40 live terminal limit reached. Stop an unused session first.",
        );
      const cfg = readJSON(join(dir, "hosts", sid + ".json"));
      if (cfg?.pid && alive(cfg.pid))
        throw new Error(
          "A terminal host is still starting. Try again shortly.",
        );
      const agent = s.agentId
        ? store.get<Agent>("agent", s.agentId)
        : undefined;
      let mcp: { url: string; token: string } | undefined;
      if (agent && s.launch) {
        const value = token();
        store.put("host-credential", {
          id: agent.id,
          projectId: agent.projectId,
          hash: createHash("sha256").update(value).digest("hex"),
        });
        mcp = {
          url: `http://127.0.0.1:${readJSON(join(dir, "service.json")).port}/mcp`,
          token: value,
        };
      }
      atomicJSON(join(dir, "hosts", sid + ".json"), {
        ...s,
        cliReadyPattern: agent?.cliReadyPattern,
        token: token(),
        mcp,
      });
      setSession({
        ...s,
        state: "starting",
        error: undefined,
        restarted: restarted || s.restarted,
      });
      const log = openSync(join(dir, "hosts", sid + ".log"), "a");
      const child = spawn(
        process.execPath,
        [process.argv[1], "--host", sid, "--data", dir],
        { detached: true, windowsHide: true, stdio: ["ignore", log, log] },
      );
      child.unref();
      closeSync(log);
      for (let attempt = 0; attempt < 80; attempt++) {
        await new Promise((r) => setTimeout(r, 100));
        const c = readJSON(join(dir, "hosts", sid + ".json"));
        if (c?.state === "error") throw new Error(c.error);
        if (c?.port && (await attach(store.get("session", sid)))) {
          event(
            s.projectId,
            restarted ? "terminal.restarted" : "terminal.started",
            `${s.title} ${restarted ? "restarted; previous process execution was not restored" : "started"}`,
            "service",
            sid,
          );
          return store.get("session", sid);
        }
      }
      throw new Error(
        "Terminal host did not start. Check its log in the data folder.",
      );
    })()
      .catch((e) => {
        const s = store.get<Session>("session", sid);
        setSession({ ...s, state: "error", error: e.message });
        throw e;
      })
      .finally(() => starting.delete(sid));
    starting.set(sid, work);
    return work;
  }
  async function stopSession(sid: string) {
    const s = store.get<Session>("session", sid);
    monitors.get(sid)?.lost();
    monitors.get(sid)?.dispose();
    monitors.delete(sid);
    if (s.agentId) deliveryRouter.hostEnded(s.agentId);
    hosts.get(sid)?.send(JSON.stringify({ type: "stop" }));
    hosts.get(sid)?.close();
    hosts.delete(sid);
    owners.delete(sid);
    setSession({ ...s, state: "stopped" });
    event(s.projectId, "terminal.stopped", `Stopped ${s.title}`, "human", sid);
  }
  function validateLayout(layout: Layout, projectId: string) {
    if (JSON.stringify(layout).length > 250000)
      throw new Error("Layout too large");
    layoutSchema.parse(layout);
    const seen = new Set<string>();
    function visit(node: Layout, depth: number) {
      if (depth > 12) throw new Error("Maximum split depth reached");
      if (seen.has(node.id)) throw new Error("Duplicate pane ID");
      seen.add(node.id);
      if (node.type === "split")
        node.children.forEach((c) => visit(c, depth + 1));
      else {
        if (node.tabs.length && !node.tabs.some((t) => t.id === node.active))
          throw new Error("Active tab is missing");
        for (const tab of node.tabs) {
          if (seen.has(tab.id)) throw new Error("Duplicate tab ID");
          seen.add(tab.id);
          if (
            ["terminal", "agent"].includes(tab.kind) &&
            (!tab.subjectId ||
              store.get("session", tab.subjectId).projectId !== projectId)
          )
            throw new Error("Terminal belongs to a different project");
        }
      }
    }
    visit(layout, 0);
  }
  function dispatch(agentId: string) {
    deliveryRouter.kick(agentId);
  }
  async function runApiDelivery(a: Agent, delivery: Delivery) {
    activeTasks.add(a.id);
    try {
      let provider = providers.get(a.id);
      if (!provider) {
        provider = new CodexAdapter(
          store.get<Session>("session", a.terminalId).cwd,
          a.nativeSessionId,
          (method, params) => {
            const current = store
              .all<Delivery>("delivery", a.projectId)
              .find(
                (d) =>
                  d.agentId === a.id &&
                  ["sending", "delivered"].includes(d.status),
              );
            if (method === "turn/started" && current)
              deliveryRouter.acceptReceipt({
                id: current.id,
                epoch: "app-server",
                hash: "",
                phase: "submitted",
                at: new Date().toISOString(),
                submittedAt: new Date().toISOString(),
              });
            if (method === "approval") {
              store.put("approval", {
                id: id(),
                projectId: a.projectId,
                agentId: a.id,
                requestId: params.requestId,
                text: redact(JSON.stringify(params)),
                at: new Date().toISOString(),
              });
              event(
                a.projectId,
                "approval.required",
                "Codex requests permission. Review the exact request in the task board.",
                "agent:" + a.id,
                a.id,
                current?.taskId,
              );
            }
            if (method === "item/completed") {
              const item = params.item;
              if (item?.type === "agentMessage")
                event(
                  a.projectId,
                  "agent.message",
                  item.text || "",
                  "agent:" + a.id,
                  a.id,
                  current?.taskId,
                );
              else if (item?.type === "commandExecution")
                event(
                  a.projectId,
                  "agent.command",
                  String(item.command) + "\n" + (item.aggregatedOutput || ""),
                  "agent:" + a.id,
                  a.id,
                  current?.taskId,
                );
            }
          },
        );
        providers.set(a.id, provider);
      }
      return await provider.run(delivery.text, (thread) =>
        store.put("agent", {
          ...store.get("agent", a.id),
          nativeSessionId: thread,
        }),
      );
    } catch (e) {
      providers.get(a.id)?.close();
      providers.delete(a.id);
      throw e;
    } finally {
      activeTasks.delete(a.id);
    }
  }
  function permission(actor: string, target: string, capability: string) {
    if (actor === "human") return;
    const from = actor.replace(/^agent:/, "");
    const edge = store
      .all("edge")
      .find(
        (e) =>
          e.source === from &&
          e.target === target &&
          e.capabilities.includes(capability),
      );
    if (!edge)
      throw Object.assign(
        new Error(`Connection does not grant ${capability}`),
        { status: 403 },
      );
  }
  async function rpc(method: string, p: any, actor = "human"): Promise<any> {
    if (
      actor !== "human" &&
      ![
        "task.create",
        "message.send",
        "message.list",
        "task.result",
        "task.list",
        "agent.list",
        "events.search",
      ].includes(method)
    )
      throw Object.assign(
        new Error("Agent credential cannot manage the workspace"),
        { status: 403 },
      );
    if (
      actor !== "human" &&
      p.projectId &&
      store.get<Agent>("agent", actor.slice(6)).projectId !== p.projectId
    )
      throw Object.assign(
        new Error("Credential is scoped to another project"),
        { status: 403 },
      );
    switch (method) {
      case "snapshot":
        return snapshot();
      case 'ui.register':{
        const v=z.object({id:z.string().max(100),pid:z.number().int().positive(),handle:z.number().int().nonnegative(),paneId:key.optional()}).parse(p);
        uiWindows.set(v.id,{...v,at:Date.now()});return true;
      }
      case 'ui.focus':{
        const v=z.object({nativeId:z.string().min(1).max(160),provider:z.enum(['codex','claude','opencode','freebuff']),includeStopped:z.boolean().optional()}).parse(p);
        const agent=store.all<Agent>('agent').find(a=>a.provider===v.provider&&(a.nativeSessionId===v.nativeId||store.get<Session>('session',a.terminalId).cliArgs?.includes(v.nativeId)));
        const session=agent?store.get<Session>('session',agent.terminalId):undefined;
        if(!session)return {found:false};
        if(session.state!=='running'&&agent?.adapter!=='app-server'&&!v.includeStopped)return {found:false};
        const project=store.get<Project>('project',session.projectId);
        let target:{groupId:string;tabId:string}|undefined;
        const visit=(node:any)=>{if(node.type==='group'){const tab=node.tabs.find((t:any)=>t.subjectId===session.id);if(tab){node.active=tab.id;target={groupId:node.id,tabId:tab.id};}}else node.children.forEach(visit);};
        visit(project.layout);if(!target)return {found:false};
        const windows=[...uiWindows.values()].filter(w=>Date.now()-w.at<30000);
        const window=windows.find(w=>w.paneId===target!.groupId)||windows.find(w=>w.id==='main');
        if(!window)return {found:false,detail:'Open the updated TermSanity desktop window first'};
        project.revision++;store.put('project',project);changed();
        broadcast({type:'ui.focus',windowId:window.id,projectId:project.id,...target});
        return {found:true,projectId:project.id,sessionId:session.id,sessionState:session.state,adapter:agent?.adapter,...target,handle:window.handle,pid:window.pid};
      }
      case "project.create": {
        const v = z
          .object({ name: z.string().min(1).max(80), root: str })
          .parse(p);
        const project = store.transaction(() =>
          makeProject(store, v.name, v.root),
        );
        changed();
        return project;
      }
      case "project.update": {
        const v = z
          .object({
            id: key,
            name: z.string().min(1).max(80).optional(),
            notes: z.string().max(100000).optional(),
            cliAutomationDefault: z.boolean().optional(),
            graphPositions: z
              .record(
                key,
                z.object({
                  x: z.number().min(-100000).max(100000),
                  y: z.number().min(-100000).max(100000),
                }),
              )
              .optional(),
          })
          .parse(p);
        const obj = { ...store.get("project", v.id), ...v };
        store.put("project", obj);
        changed();
        return obj;
      }
      case "project.duplicate": {
        const v = z
          .object({
            id: key,
            name: z.string().trim().min(1).max(80).optional(),
          })
          .parse(p);
        const source = store.get<Project>("project", v.id);
        const copy = store.transaction(() => {
          const created = makeProject(
            store,
            (v.name || `${source.name} copy`).slice(0, 80),
            source.root,
          );
          const merged = {
            ...created,
            notes: source.notes,
            cliAutomationDefault: source.cliAutomationDefault,
            graphPositions: source.graphPositions,
          };
          store.put("project", merged);
          store.event(
            created.id,
            "project.duplicated",
            `Duplicated ${source.name} without its tabs or running terminals`,
          );
          return merged;
        });
        changed();
        return copy;
      }
      case "project.delete": {
        const projectId = key.parse(p.id);
        const target = store.get<Project>("project", projectId);
        const last = store.all<Project>("project").length === 1;
        for (const s of store.all<Session>("session", projectId))
          if (s.state === "running") await stopSession(s.id);
        store.transaction(() => {
          store.db
            .prepare("DELETE FROM resources WHERE project_id=?")
            .run(projectId);
        });
        store.db
          .prepare("DELETE FROM events WHERE project_id=?")
          .run(projectId);
        // The workspace always needs somewhere to run: deleting the only
        // project leaves a fresh empty one on the same folder.
        const replacement = last
          ? makeProject(store, "Workspace", target.root)
          : undefined;
        changed();
        return { deleted: projectId, replacementId: replacement?.id };
      }
      case "layout.save": {
        const v = z
          .object({
            projectId: key,
            revision: z.number().int(),
            layout: z.any(),
          })
          .parse(p);
        const project = store.get<Project>("project", v.projectId);
        if (project.revision !== v.revision)
          throw Object.assign(
            new Error(
              "Layout changed in another window. Latest layout has been loaded; try again.",
            ),
            { status: 409 },
          );
        validateLayout(v.layout, project.id);
        project.layout = v.layout;
        project.revision++;
        store.put("project", project);
        changed();
        return project;
      }
      case "layout-template.save": {
        const v = z
          .object({
            id: key.optional(),
            projectId: key,
            name: z.string().trim().min(1).max(80),
            layout: z.any(),
          })
          .parse(p);
        store.get("project", v.projectId);
        validateLayout(v.layout, v.projectId);
        if (v.id && store.get("saved-layout", v.id).projectId !== v.projectId)
          throw new Error("Saved layout belongs to another project");
        const template = {
          ...v,
          id: v.id || id(),
          updatedAt: new Date().toISOString(),
        };
        store.put("saved-layout", template);
        event(
          v.projectId,
          "layout.templateSaved",
          `Saved layout: ${v.name}`,
          "human",
          template.id,
        );
        return template;
      }
      case "layout-template.delete": {
        const template = store.get("saved-layout", key.parse(p.id));
        store.delete("saved-layout", template.id);
        event(
          template.projectId,
          "layout.templateDeleted",
          `Removed saved layout: ${template.name}`,
          "human",
          template.id,
        );
        return true;
      }
      case "session.create": {
        const v = z
          .object({
            projectId: key,
            title: z.string().min(1).max(120),
            executable: str,
            args: z.array(z.string().max(8192)).max(50).default([]),
            cwd: str,
            recovery: z.enum(["relaunch", "prompt", "never"]).default("prompt"),
            provider: z
              .enum(["codex", "claude", "opencode", "freebuff", "generic"])
              .optional(),
            adapter: z.enum(["cli", "app-server"]).optional(),
            cliAutomation: z.boolean().optional(),
            cliReadyPattern: z.string().max(200).optional(),
            cliArgs: z.array(z.string().max(8192)).max(50).optional(),
          })
          .parse(p);
        const project = store.get<Project>("project", v.projectId);
        if (!existsSync(v.cwd))
          throw new Error("Working directory does not exist");
        const sid = id(),
          aid = v.provider ? id() : undefined;
        const s = { ...v, id: sid, state: "stopped", agentId: aid };
        if (v.provider === "codex" && v.cliArgs === undefined)
          Object.assign(s, { cliArgs: CODEX_DEFAULT_ARGS });
        store.transaction(() => {
          store.put("session", s);
          if (aid)
            store.put("agent", {
              id: aid,
              projectId: v.projectId,
              name: v.title,
              provider: v.provider,
              terminalId: sid,
              role: "",
              mode:
                v.adapter === "app-server"
                  ? "paused"
                  : (v.cliAutomation ?? project.cliAutomationDefault)
                    ? "orchestrated"
                    : "human_takeover",
              adapter: v.adapter || "cli",
              cliReadyPattern: v.cliReadyPattern,
            });
        });
        event(
          v.projectId,
          "terminal.created",
          `Created ${v.title}`,
          actor,
          sid,
        );
        return s;
      }
      case "session.start": {
        const sid = key.parse(p.id);
        const s = store.get<Session>("session", sid);
        if (s.state !== "running")
          store.put("session", { ...s, launch: undefined });
        return startSession(sid);
      }
      case "session.launchAgent": {
        const sid = key.parse(p.id);
        const s = store.get<Session>("session", sid);
        if (s.state === "running")
          throw new Error(
            "Stop this shell before launching a new agent process.",
          );
        const a = store.get<Agent>("agent", s.agentId || "");
        if (
          a.adapter !== "cli" ||
          !["codex", "claude", "opencode", "freebuff", "generic"].includes(
            a.provider,
          )
        )
          throw new Error("Choose a supported CLI agent");
        store.put("session", { ...s, launch: a.provider });
        return startSession(sid);
      }
      case "session.stop":
        return stopSession(key.parse(p.id));
      case "session.update": {
        const v = z
          .object({
            id: key,
            title: z.string().min(1).max(120).optional(),
            recovery: z.enum(["relaunch", "prompt", "never"]).optional(),
            restarted: z.literal(false).optional(),
          })
          .parse(p);
        const s = { ...store.get("session", v.id), ...v };
        setSession(s);
        return s;
      }
      case "session.output":
        return (
          buffers.get(key.parse(p.id)) ||
          readJSON(join(dir, "hosts", p.id + ".output.json")) || {
            data: "",
            seq: 0,
          }
        );
      case "agent.mode": {
        const v = z
          .object({
            id: key,
            mode: z.enum([
              "human_takeover",
              "orchestrated",
              "paused",
              "read_only",
            ]),
          })
          .parse(p);
        const a = store.get<Agent>("agent", v.id);
        store.put("agent", { ...a, mode: v.mode });
        owners.delete(a.terminalId);
        hosts.get(a.terminalId)?.send(
          JSON.stringify({
            type: "automation",
            enabled: v.mode === "orchestrated",
          }),
        );
        if (
          a.adapter === "app-server" &&
          a.mode === "orchestrated" &&
          v.mode !== "orchestrated"
        )
          await providers.get(a.id)?.interrupt();
        event(
          a.projectId,
          "agent.ownership",
          `${a.name}: ${v.mode}`,
          actor,
          a.id,
        );
        void dispatch(a.id);
        return true;
      }
      case "agent.token": {
        const a = store.get<Agent>("agent", key.parse(p.id));
        const value = token();
        store.put("credential", {
          id: a.id,
          projectId: a.projectId,
          hash: createHash("sha256").update(value).digest("hex"),
        });
        event(
          a.projectId,
          "credential.rotated",
          `Rotated scoped MCP credential for ${a.name}`,
          "human",
          a.id,
        );
        return {
          token: value,
          url: `http://127.0.0.1:${(server.address() as any).port}/mcp`,
        };
      }
      case "agent.newThread": {
        const a = store.get<Agent>("agent", key.parse(p.id));
        if (activeTasks.has(a.id))
          throw new Error(
            "Pause this agent and wait for its active task to finish first.",
          );
        providers.get(a.id)?.close();
        providers.delete(a.id);
        store.put("agent", {
          ...a,
          nativeSessionId: undefined,
          mode: "paused",
        });
        event(
          a.projectId,
          "agent.threadReset",
          `Started a new conversation. Previous native thread: ${a.nativeSessionId || "none"}`,
          "human",
          a.id,
        );
        return true;
      }
      case "approval.respond": {
        const v = z
          .object({ id: key, decision: z.enum(["accept", "decline"]) })
          .parse(p);
        const a = store.get("approval", v.id);
        const provider = providers.get(a.agentId);
        if (!provider)
          throw new Error(
            "Provider is no longer connected. Review the interrupted task.",
          );
        provider.respond(a.requestId, v.decision);
        store.delete("approval", v.id);
        event(
          a.projectId,
          "approval." + v.decision,
          a.text,
          "human",
          a.agentId,
        );
        return true;
      }
      case "task.create": {
        const v = z
          .object({
            projectId: key,
            assigneeId: key,
            instructions: str,
            idempotencyKey: str,
            source: str.default("User-authored instruction"),
          })
          .parse(p);
        const a = store.get<Agent>("agent", v.assigneeId);
        if (a.projectId !== v.projectId)
          throw new Error("Agent belongs to another project");
        permission(actor, a.id, "delegate");
        const scopedKey = JSON.stringify([
          v.projectId,
          actor,
          v.idempotencyKey,
        ]);
        const old = store.db
          .prepare("SELECT task_id FROM idempotency WHERE key=?")
          .get(scopedKey) as any;
        if (old) {
          const existing = store.get<Task>("task", old.task_id);
          if (
            existing.assigneeId !== v.assigneeId ||
            existing.instructions !== v.instructions
          )
            throw Object.assign(
              new Error(
                "Idempotency key was already used for a different task",
              ),
              { status: 409 },
            );
          return existing;
        }
        const task = {
          id: id(),
          ...v,
          status: "queued",
          createdAt: new Date().toISOString(),
          requester: actor,
        };
        store.transaction(() => {
          store.put("task", task);
          store.db
            .prepare("INSERT INTO idempotency(key,task_id) VALUES(?,?)")
            .run(scopedKey, task.id);
          const queued = store.event(
            v.projectId,
            "task.queued",
            v.instructions,
            actor,
            a.id,
            task.id,
          );
          const delivery = deliveryRouter.enqueue(
            "task",
            a,
            v.instructions,
            actor,
            task.id,
            queued.seq,
          );
          Object.assign(task, { deliveryId: delivery.id });
          store.put("task", task);
        });
        changed();
        void dispatch(a.id);
        return task;
      }
      case "task.update": {
        const v = z
          .object({
            id: key,
            status: z.enum([
              "queued",
              "running",
              "waiting",
              "completed",
              "failed",
              "interrupted",
              "cancelled",
            ]),
            result: z.string().max(32000).optional(),
          })
          .parse(p);
        const t = store.get<Task>("task", v.id);
        if (
          v.status === "queued" &&
          t.deliveryId &&
          ["interrupted", "failed", "cancelled"].includes(t.status)
        ) {
          const d = store.get<Delivery>("delivery", t.deliveryId);
          if (d.status === "cancelled")
            store.put("delivery", { ...d, status: "failed" });
          if (d.status !== "queued") return deliveryRouter.retry(d.id);
        }
        const transitions: Record<string, string[]> = {
          queued: ["running", "waiting", "cancelled"],
          running: [
            "waiting",
            "completed",
            "failed",
            "interrupted",
            "cancelled",
          ],
          waiting: [
            "queued",
            "running",
            "completed",
            "failed",
            "interrupted",
            "cancelled",
          ],
          interrupted: ["queued", "completed", "failed", "cancelled"],
          failed: ["queued", "completed", "cancelled"],
          completed: [],
          cancelled: ["queued"],
        };
        if (v.status !== t.status && !transitions[t.status]?.includes(v.status))
          throw new Error(`Cannot change ${t.status} to ${v.status}`);
        if (
          t.status === "running" &&
          ["cancelled", "interrupted", "waiting"].includes(v.status)
        )
          await providers.get(t.assigneeId)?.interrupt();
        store.put("task", { ...t, ...v });
        if (t.deliveryId) {
          const d = store.get<Delivery>("delivery", t.deliveryId);
          if (["cancelled", "completed", "failed"].includes(v.status)) {
            store.put("delivery", {
              ...d,
              status: v.status,
              result: v.result,
              completedAt: new Date().toISOString(),
            });
          }
        }
        event(
          t.projectId,
          "task." + v.status,
          v.result || t.instructions,
          actor,
          t.assigneeId,
          t.id,
        );
        if (v.status === "queued") void dispatch(t.assigneeId);
        return true;
      }
      case "task.result": {
        const v = z.object({ id: key, result: str }).parse(p);
        const t = store.get<any>("task", v.id);
        if (actor !== "human" && actor !== "agent:" + t.assigneeId)
          throw new Error("Only the assignee can submit this result");
        store.put("task", {
          ...t,
          status: "completed",
          result: redact(v.result),
        });
        if (t.deliveryId) {
          const d = store.get<Delivery>("delivery", t.deliveryId);
          store.put("delivery", {
            ...d,
            status: "completed",
            result: redact(v.result),
            completedAt: new Date().toISOString(),
          });
        }
        event(
          t.projectId,
          "task.completed",
          v.result,
          actor,
          t.assigneeId,
          t.id,
        );
        return true;
      }
      case "task.list": {
        const tasks = store.all("task", key.parse(p.projectId));
        return actor === "human"
          ? tasks
          : tasks.filter(
              (t) =>
                t.assigneeId === actor.slice(6) ||
                t.requester === actor ||
                store
                  .all("edge")
                  .some(
                    (e) =>
                      e.source === actor.slice(6) &&
                      e.target === t.assigneeId &&
                      e.capabilities.includes("observe"),
                  ),
            );
      }
      case "agent.list":
        return store.all("agent", key.parse(p.projectId));
      case "message.send": {
        const v = z
          .object({
            projectId: key,
            to: key,
            text: str,
            idempotencyKey: str.optional(),
          })
          .parse(p);
        const target = store.get<Agent>("agent", v.to);
        if (target.projectId !== v.projectId) throw new Error("Wrong project");
        permission(actor, v.to, "message");
        normalizePrompt(v.text);
        const scopedKey = JSON.stringify([
          "message",
          v.projectId,
          actor,
          v.idempotencyKey || id(),
        ]);
        const old = store.db
          .prepare("SELECT task_id FROM idempotency WHERE key=?")
          .get(scopedKey) as any;
        if (old) {
          const existing = store.get<AgentMessage>("message", old.task_id);
          if (existing.to !== v.to || existing.text !== v.text)
            throw new Error(
              "Idempotency key was already used for a different message",
            );
          return existing;
        }
        const message: AgentMessage = {
          id: id(),
          projectId: v.projectId,
          to: v.to,
          source: actor,
          text: v.text,
          createdAt: new Date().toISOString(),
          status: "queued",
          deliveryId: "",
        };
        store.transaction(() => {
          const queued = store.event(
            v.projectId,
            "message.queued",
            v.text,
            actor,
            v.to,
          );
          const delivery = deliveryRouter.enqueue(
            "message",
            target,
            v.text,
            actor,
            message.id,
            queued.seq,
          );
          message.deliveryId = delivery.id;
          store.put("message", message);
          const draft = store
            .all("composer-draft")
            .find(
              (d) =>
                d.id === target.terminalId && d.requestId === v.idempotencyKey,
            );
          if (draft) store.delete("composer-draft", draft.id);
          store.db
            .prepare("INSERT INTO idempotency(key,task_id) VALUES(?,?)")
            .run(scopedKey, message.id);
        });
        changed();
        dispatch(target.id);
        return message;
      }
      case "delivery.retry":
        return deliveryRouter.retry(key.parse(p.id));
      case "delivery.review":
        return deliveryRouter.review(key.parse(p.id));
      case "draft.save": {
        const v = z
          .object({
            id: key,
            text: z.string().max(32000),
            attachments: z
              .array(
                z.object({
                  path: str,
                  name: str,
                  kind: z.enum(["image", "file"]),
                }),
              )
              .max(12)
              .optional(),
            requestId: key,
            updatedAt: z.string().datetime(),
          })
          .parse(p);
        const session = store.get<Session>("session", v.id);
        const submitted = store.db
          .prepare("SELECT task_id FROM idempotency WHERE key=?")
          .get(
            JSON.stringify([
              "message",
              session.projectId,
              "human",
              v.requestId,
            ]),
          );
        if (submitted) return { submitted: true };
        const old = store.all("composer-draft").find((d) => d.id === v.id);
        if (old && old.updatedAt > v.updatedAt) return old;
        const draft = { ...v, projectId: session.projectId };
        store.put("composer-draft", draft);
        changed();
        return draft;
      }
      case "prompt.update": {
        const v = z
          .object({ id: key, text: z.string().min(1).max(32000) })
          .parse(p);
        const b = store.get<any>("prompt-backup", v.id);
        store.put("prompt-backup", {
          ...b,
          text: v.text,
          detail:
            "Edited from the recovery view. Still never replayed automatically.",
        });
        event(
          b.projectId,
          "prompt.edited",
          "Edited a saved prompt copy",
          actor,
          b.sessionId,
        );
        changed();
        return true;
      }
      case "prompt.dismiss": {
        const b = store.get("prompt-backup", key.parse(p.id));
        store.put("prompt-backup", { ...b, status: "dismissed" });
        changed();
        return true;
      }
      case "prompt.restore": {
        const b = store.get("prompt-backup", key.parse(p.id)),
          session = store.get<Session>("session", b.sessionId);
        if (session.state !== "running" || !session.activity?.provider)
          throw new Error(
            "Launch or resume the CLI first, then restore this saved text",
          );
        if (session.activity.state !== "idle")
          throw new Error("Wait for the CLI to be idle before restoring input");
        if (
          store.all("native-draft").some((d) => d.id === session.id && d.text)
        )
          throw new Error(
            "The CLI already has a draft; copy the saved text instead",
          );
        if (session.agentId) {
          const a = store.get<Agent>("agent", session.agentId);
          store.put("agent", { ...a, mode: "human_takeover" });
          hosts
            .get(session.id)
            ?.send(JSON.stringify({ type: "automation", enabled: false }));
        }
        const text = normalizePrompt(b.text);
        monitors.get(session.id)?.capture("\x1b[200~" + text + "\x1b[201~");
        hosts.get(session.id)?.send(
          JSON.stringify({
            type: "input",
            id: session.id,
            data: "\x1b[200~" + text + "\x1b[201~",
          }),
        );
        event(
          session.projectId,
          "prompt.restored",
          "Restored saved text into the CLI draft without submitting it",
          "human",
          session.id,
        );
        return true;
      }
      case "message.list": {
        const messages = store.all<AgentMessage>(
          "message",
          key.parse(p.projectId),
        );
        return messages
          .filter(
            (m) =>
              actor === "human" ||
              m.source === actor ||
              m.to === actor.slice(6) ||
              store
                .all("edge", m.projectId)
                .some(
                  (e) =>
                    e.source === actor.slice(6) &&
                    e.target === m.to &&
                    e.capabilities.includes("observe"),
                ),
          )
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, 250);
      }
      case "events.search": {
        const v = z
          .object({
            projectId: key.optional(),
            q: z.string().max(500).optional(),
            type: z.string().max(80).optional(),
          })
          .parse(p);
        if (actor !== "human") {
          const a = store.get<Agent>("agent", actor.slice(6));
          v.projectId = a.projectId;
          const observed = store
            .all("edge", a.projectId)
            .filter(
              (e) => e.source === a.id && e.capabilities.includes("observe"),
            )
            .map((e) => e.target);
          return store
            .events(v.projectId, v.q, v.type)
            .filter(
              (e) =>
                e.actor === actor ||
                e.target === a.id ||
                (e.target && observed.includes(e.target)),
            );
        }
        return store.events(v.projectId, v.q, v.type);
      }
      case "chat.add": {
        const v = z
          .object({
            projectId: key,
            text: str,
            url: z.string().url().optional(),
            source: z.enum([
              "User-authored note",
              "Manually copied ChatGPT excerpt",
              "External conversation reference",
            ]),
          })
          .parse(p);
        store.get("project", v.projectId);
        if (vault.configured && !vault.unlocked)
          throw Object.assign(
            new Error("Unlock history before saving a planning note."),
            { status: 423 },
          );
        const safeNote = redact(v.text);
        const note = {
          ...v,
          id: id(),
          at: new Date().toISOString(),
          text: vault.configured ? vault.seal(safeNote) : safeNote,
        };
        store.put("chat", note);
        event(v.projectId, "chat.note", v.text, actor, note.id);
        return note;
      }
      case "log.configure": {
        const v = z
          .object({ id: key, projectId: key, path: z.string().max(4096) })
          .parse(p);
        store.get("project", v.projectId);
        store.put("log", v);
        changed();
        return v;
      }
      case "log.read": {
        const v = z.object({ id: key }).parse(p);
        const log = store.get("log", v.id);
        if (!log.path) return { text: "", size: 0 };
        const file = await openFile(log.path, "r");
        try {
          const stat = await file.stat();
          if (!stat.isFile()) throw new Error("Choose a regular log file");
          const length = Math.min(128 * 1024, stat.size);
          const buffer = Buffer.alloc(length);
          await file.read(buffer, 0, length, Math.max(0, stat.size - length));
          const text = buffer.toString("utf8");
          if (text.includes("\0"))
            throw new Error(
              "This looks like a binary file. Choose a UTF-8 text log.",
            );
          return {
            text: redact(text),
            size: stat.size,
            modified: stat.mtime.toISOString(),
            truncated: stat.size > length,
          };
        } finally {
          await file.close();
        }
      }
      case "edge.save": {
        const v = z
          .object({
            projectId: key,
            id: key.optional(),
            source: key,
            target: key,
            capabilities: z
              .array(z.enum(["observe", "message", "delegate", "control"]))
              .min(1)
              .refine(
                (caps) => !caps.includes("control"),
                "Terminal control is not available. Choose observe, message or delegate.",
              ),
          })
          .parse(p);
        const endpoints = [
          ...store.all("agent", v.projectId),
          ...store.all("session", v.projectId),
        ];
        if (
          !endpoints.find((e) => e.id === v.source) ||
          !endpoints.find((e) => e.id === v.target) ||
          v.source === v.target
        )
          throw new Error("Choose two different endpoints in this project");
        if (
          v.capabilities.includes("delegate") &&
          !store.all("agent", v.projectId).some((a) => a.id === v.target)
        )
          throw new Error("Only agents accept delegated tasks");
        const edge = { ...v, id: v.id || id() };
        store.put("edge", edge);
        event(
          v.projectId,
          "connection.updated",
          `${v.source} → ${v.target}: ${v.capabilities.join(", ")}`,
          actor,
          edge.id,
        );
        return edge;
      }
      case "edge.delete": {
        const edge = store.get("edge", key.parse(p.id));
        store.delete("edge", edge.id);
        event(
          edge.projectId,
          "connection.removed",
          "Connection removed",
          actor,
          edge.id,
        );
        return true;
      }
      case "yaml.export": {
        const projectId = key.parse(p.projectId);
        return stringify({
          version: 1,
          project: store.get("project", projectId),
          sessions: store
            .all("session", projectId)
            .map(({ pid, owner, state, error, ...s }: any) => s),
          agents: store.all("agent", projectId),
          connections: store.all("edge", projectId),
        });
      }
      case "yaml.preview": {
        const doc = parse(str.parse(p.yaml));
        if (
          doc?.version !== 1 ||
          !doc.project ||
          !Array.isArray(doc.connections)
        )
          throw new Error("Expected a TermSanity version 1 workspace export");
        const current = store.get("project", doc.project.id);
        validateLayout(doc.project.layout, current.id);
        for (const e of doc.connections)
          if (
            !store
              .all("agent", current.id)
              .concat(store.all("session", current.id))
              .some((a) => a.id === e.source) ||
            !store
              .all("agent", current.id)
              .concat(store.all("session", current.id))
              .some((a) => a.id === e.target)
          )
            throw new Error("Unknown connection endpoint");
        return {
          projectId: current.id,
          name: current.name,
          connections: doc.connections.length,
          revision: current.revision,
        };
      }
      case "yaml.import": {
        const preview = await rpc("yaml.preview", p);
        const doc = parse(p.yaml);
        const project = store.get<Project>("project", preview.projectId);
        if (p.revision !== project.revision)
          throw new Error("Workspace changed after preview");
        store.transaction(() => {
          for (const edge of store.all("edge", project.id))
            store.delete("edge", edge.id);
          for (const edge of doc.connections) {
            const v = z
              .object({
                id: key,
                source: key,
                target: key,
                capabilities: z
                  .array(z.enum(["observe", "message", "delegate", "control"]))
                  .min(1)
                  .refine(
                    (caps) => !caps.includes("control"),
                    "Terminal control is not available. Choose observe, message or delegate.",
                  ),
              })
              .parse(edge);
            store.put("edge", { ...v, projectId: project.id });
          }
          store.put("project", {
            ...project,
            layout: doc.project.layout,
            revision: project.revision + 1,
          });
          store.event(
            project.id,
            "workspace.imported",
            "Imported reviewed YAML layout and connections",
          );
        });
        changed();
        return true;
      }
      case "settings.get":
        return settings;
      case "diagnostics": {
        const sessions = store.all<Session>("session");
        const count = (sql: string) => {
          try {
            return Number((store.db.prepare(sql).get() as any)?.c) || 0;
          } catch {
            return 0;
          }
        };
        let bytes = 0;
        try {
          bytes = statSync(join(dir, "workspace.sqlite")).size;
        } catch {}
        const status = vault.status();
        return [
          "TermSanity diagnostics",
          `generated: ${new Date().toISOString()}`,
          `version: ${VERSION}`,
          `service: pid ${process.pid} · up ${Math.round((Date.now() - new Date(startedAt).getTime()) / 60000)} min · node ${process.version} · ${process.platform} ${process.arch}`,
          `data folder: ${dir}`,
          `database: ${(bytes / 1048576).toFixed(1)} MB · ${count("SELECT COUNT(*) c FROM events")} events`,
          `workspace: ${store.all("project").length} projects · ${sessions.length} sessions (${sessions.filter((s) => s.state === "running").length} running) · ${store.all("agent").length} agents · ${store.all("task").length} tasks`,
          `terminals attached: ${hosts.size} · UI windows: ${uiWindows.size}`,
          `settings: theme ${settings.theme} · terminal ${settings.terminal.fontSize} pt · notifications ${settings.notifications.enabled ? "on" : "off"} (toast ${settings.notifications.toast ? "on" : "off"}, sound ${settings.notifications.sound ? "on" : "off"}) · retention ${settings.retention.days}d/${settings.retention.chatDays}d · history ${status.configured ? (status.unlocked ? "encrypted, unlocked" : "encrypted, locked") : "not encrypted"}`,
          `log: ${serviceLogPath(dir)}`,
          "",
          "--- recent log ---",
          readLogTail(dir, 150) || "(no entries yet)",
        ].join("\n");
      }
      case "settings.update": {
        const v = z
          .object({
            theme: z.enum(["dark", "light", "system"]).optional(),
            terminal: z
              .object({ fontSize: z.number().min(8).max(22).optional() })
              .optional(),
            notifications: z
              .object({
                enabled: z.boolean().optional(),
                toast: z.boolean().optional(),
                sound: z.boolean().optional(),
                soundPath: z.string().max(4096).optional(),
                soundRepeat: z.number().int().min(1).max(5).optional(),
                autoOpenNeedsYou: z.boolean().optional(),
                channels: z
                  .object({
                    push: z.boolean().optional(),
                    email: z.boolean().optional(),
                    sms: z.boolean().optional(),
                  })
                  .optional(),
                email: z.string().max(200).optional(),
                phone: z.string().max(40).optional(),
              })
              .optional(),
            retention: z
              .object({
                days: z.number().int().min(0).max(3650).optional(),
                chatDays: z.number().int().min(0).max(3650).optional(),
              })
              .optional(),
            chatIndex: z
              .object({
                enabled: z.boolean().optional(),
                sources: z.record(z.string(), z.boolean()).optional(),
              })
              .optional(),
            privacy: z
              .object({ requirePassword: z.boolean().optional() })
              .optional(),
          })
          .parse(p);
        settings = saveSettings(store, v as any);
        changed();
        return settings;
      }
      case "vault.status":
        return vault.status();
      case "vault.setup": {
        const v = z
          .object({ password: z.string().min(8).max(200) })
          .parse(p);
        const status = vault.setup(v.password, store);
        settings = saveSettings(store, { privacy: { requirePassword: true } });
        event(
          "",
          "vault.enabled",
          "History encryption enabled. Archived activity and chat transcripts are sealed.",
          "human",
        );
        changed();
        return status;
      }
      case "vault.unlock": {
        const v = z.object({ password: z.string().max(200) }).parse(p);
        const status = vault.unlock(v.password);
        changed();
        return status;
      }
      case "vault.lock":
        return vault.lock();
      case "vault.remove": {
        const v = z.object({ password: z.string().max(200) }).parse(p);
        const status = vault.remove(v.password);
        settings = saveSettings(store, { privacy: { requirePassword: false } });
        event(
          "",
          "vault.disabled",
          "History password removed. Archived rows are stored in the clear again.",
          "human",
        );
        changed();
        return status;
      }
      case "search.output": {
        const v = z
          .object({
            projectId: key.optional(),
            q: z.string().min(1).max(300),
            limit: z.number().int().min(1).max(200).optional(),
          })
          .parse(p);
        return searchOutput(
          dir,
          store.all<Session>("session"),
          buffers,
          v.q,
          { projectId: v.projectId, limit: v.limit },
        );
      }
      case "search.chats": {
        const v = z
          .object({
            q: z.string().max(300).default(""),
            source: z.string().max(40).optional(),
            limit: z.number().int().min(1).max(100).optional(),
          })
          .parse(p);
        if (vault.configured && !vault.unlocked)
          return { hits: [], scanned: 0, truncated: false, locked: true };
        // "Plus this one": planning notes written in TermSanity are part of
        // the same search as the vendor transcripts.
        const needle = v.q.trim().toLowerCase();
        const notes = store.all<any>("chat");
        const internal = notes
          .map((c) => ({ note: c, text: store.reveal(String(c.text || "")) }))
          .filter(({ text }) => !needle || text.toLowerCase().includes(needle))
          .sort((a, b) => String(b.note.at).localeCompare(String(a.note.at)))
          .slice(0, 30)
          .map(({ note, text }) => ({
            id: note.id,
            source: "termsanity",
            sourceName: "TermSanity planning",
            path: "",
            title:
              text
                .split("\n")
                .find((line) => line.trim().length > 3)
                ?.slice(0, 90) || "Planning note",
            at: note.at,
            snippet: text.slice(0, 320),
            score: 3,
          }));
        if (v.source === "termsanity")
          return { hits: internal, scanned: notes.length, truncated: false };
        const external = searchChats(store, vault, v.q, {
          source: v.source,
          limit: v.limit,
        });
        if (v.source) return external;
        return {
          ...external,
          hits: [...internal, ...external.hits].slice(
            0,
            Math.max(1, Math.min(100, v.limit || 40)),
          ),
        };
      }
      case "chats.sources":
        return {
          sources: [
            {
              id: "termsanity",
              name: "TermSanity planning",
              available: true,
              roots: [dir],
              documents: store.count("chat"),
              enabled: true,
            },
            ...sourceInfo(
              store,
              settings.chatIndex.sources,
              home,
              appData,
              localData,
            ),
          ],
          stats: historyStats(store),
          indexing,
          enabled: settings.chatIndex.enabled,
        };
      case "chats.reindex":
        return runIndex(true);
      case "summary.get": {
        const v = z
          .object({ projectId: key, agentId: key.optional() })
          .parse(p);
        return changeSummary(workspaceRoot(v.projectId, v.agentId));
      }
      case "summary.diff": {
        const v = z
          .object({
            projectId: key,
            agentId: key.optional(),
            path: z.string().min(1).max(4096),
          })
          .parse(p);
        return fileDiff(workspaceRoot(v.projectId, v.agentId), v.path);
      }
      case "outbox.add": {
        const attachments = z
          .array(
            z.object({
              path: str,
              name: str,
              kind: z.enum(["image", "file"]),
            }),
          )
          .max(12)
          .default([]);
        const v = z
          .object({
            sessionId: key,
            text: z.string().min(1).max(32000),
            attachments,
          })
          .parse(p);
        const s = store.get<Session>("session", v.sessionId);
        const now = new Date().toISOString();
        const item = {
          id: id(),
          projectId: s.projectId,
          sessionId: s.id,
          text: v.text,
          attachments: v.attachments,
          status: "queued",
          createdAt: now,
          updatedAt: now,
        };
        store.put("outbox", item);
        event(
          s.projectId,
          "prompt.queued",
          `Held a prompt for ${s.title}`,
          actor,
          s.id,
        );
        return item;
      }
      case "outbox.update": {
        const v = z
          .object({
            id: key,
            text: z.string().min(1).max(32000).optional(),
            attachments: z
              .array(
                z.object({
                  path: str,
                  name: str,
                  kind: z.enum(["image", "file"]),
                }),
              )
              .max(12)
              .optional(),
          })
          .parse(p);
        const item = store.get<any>("outbox", v.id);
        const next = { ...item, ...v, updatedAt: new Date().toISOString() };
        store.put("outbox", next);
        changed();
        return next;
      }
      case "outbox.remove": {
        store.delete("outbox", key.parse(p.id));
        changed();
        return true;
      }
      case "outbox.requeue": {
        const item = store.get<any>("outbox", key.parse(p.id));
        const next = {
          ...item,
          status: "queued",
          error: undefined,
          updatedAt: new Date().toISOString(),
        };
        store.put("outbox", next);
        changed();
        return next;
      }
      case "outbox.send": {
        const item = store.get<any>("outbox", key.parse(p.id));
        const s = store.get<Session>("session", item.sessionId);
        if (!s.agentId)
          throw new Error(
            "This terminal is not an agent. Copy the prompt instead of submitting it.",
          );
        store.put("outbox", {
          ...item,
          status: "sending",
          updatedAt: new Date().toISOString(),
        });
        try {
          await rpc(
            "message.send",
            {
              projectId: item.projectId,
              to: s.agentId,
              text: withAttachments(item.text, item.attachments || []),
              idempotencyKey: item.id,
            },
            "human",
          );
          store.put("outbox", {
            ...item,
            status: "sent",
            error: undefined,
            updatedAt: new Date().toISOString(),
          });
        } catch (e: any) {
          store.put("outbox", {
            ...item,
            status: "interrupted",
            error: e.message,
            updatedAt: new Date().toISOString(),
          });
          throw e;
        }
        changed();
        return true;
      }
      case "attachment.save": {
        const v = z
          .object({
            name: z.string().min(1).max(200),
            data: z.string().min(1).max(12 * 1024 * 1024),
          })
          .parse(p);
        const match =
          /^data:(image\/(?:png|jpeg|jpg|gif|webp)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/.exec(
            v.data,
          );
        if (!match)
          throw new Error(
            "Only PNG, JPEG, GIF, WebP and PDF attachments are supported",
          );
        const buffer = Buffer.from(match[2], "base64");
        if (buffer.length > 8 * 1024 * 1024)
          throw new Error("Attachment is larger than 8 MiB");
        const subtype = match[1].includes("pdf") ? "pdf" : match[1].split("/")[1];
        const ext =
          ({ png: "png", jpeg: "jpg", jpg: "jpg", gif: "gif", webp: "webp", pdf: "pdf" } as Record<string, string>)[subtype] || "bin";
        const folder = join(dir, "attachments");
        mkdirSync(folder, { recursive: true });
        const path = join(folder, id() + "." + ext);
        writeFileSync(path, buffer, { mode: 0o600 });
        return {
          path,
          name: v.name.slice(0, 200),
          kind: subtype === "pdf" ? "file" : "image",
        };
      }
      case "notify.test": {
        const v = z.object({ sound: z.boolean().optional() }).parse(p);
        if (v.sound !== false) playSound(settings.notifications.soundPath || undefined);
        if (settings.notifications.toast)
          toast(
            "TermSanity notifications are on",
            "This is how an agent will get your attention.",
          );
        return true;
      }
      case "retention.apply":
        return prune(store, settings, dir);
      case "bulk.run": {
        const v = z
          .object({
            action: z.enum([
              "stop-terminals",
              "restart-shells",
              "pause-agents",
              "resume-agents",
              "prune",
            ]),
            projectId: key.optional(),
          })
          .parse(p);
        const sessions = store
          .all<Session>("session")
          .filter((s) => !v.projectId || s.projectId === v.projectId);
        if (v.action === "stop-terminals") {
          let stopped = 0;
          for (const s of sessions)
            if (["running", "starting", "interrupted"].includes(s.state)) {
              await stopSession(s.id);
              stopped++;
            }
          return { stopped };
        }
        if (v.action === "restart-shells") {
          let restarted = 0;
          for (const s of sessions)
            if (!s.agentId && s.state !== "running") {
              if (s.state !== "stopped") await stopSession(s.id).catch(() => {});
              await startSession(s.id, true).catch(() => {});
              restarted++;
            }
          return { restarted };
        }
        if (v.action === "pause-agents" || v.action === "resume-agents") {
          const mode = v.action === "pause-agents" ? "paused" : "orchestrated";
          let updated = 0;
          for (const a of store
            .all<Agent>("agent")
            .filter((a) => !v.projectId || a.projectId === v.projectId)) {
            store.put("agent", { ...a, mode });
            hosts.get(a.terminalId)?.send(
              JSON.stringify({
                type: "automation",
                enabled: mode === "orchestrated",
              }),
            );
            updated++;
          }
          event(
            v.projectId || "",
            "agent.bulkMode",
            `${updated} agent${updated === 1 ? "" : "s"} set to ${mode}`,
            "human",
          );
          return { updated };
        }
        return prune(store, settings, dir);
      }
      case "backup": {
        const destination = join(
          dir,
          "backup-" +
            new Date().toISOString().replace(/[:.]/g, "-") +
            ".sqlite",
        );
        await backup(store.db, destination);
        return destination;
      }
      case "service.shutdown": {
        setTimeout(() => {
          for (const host of hosts.values()) host.close();
          store.db.close();
          process.exit(0);
        }, 150);
        return true;
      }
      default:
        throw Object.assign(new Error("Unknown operation"), { status: 404 });
    }
  }
  // CLI hosts survive the controller. Their receipts reconcile running turns below.
  for (const task of store.all<Task>("task"))
    if (task.status === "running") {
      const agent = store.get<Agent>("agent", task.assigneeId);
      if (
        agent.adapter !== "app-server" &&
        task.deliveryId &&
        ["sending", "delivered"].includes(
          store.get<Delivery>("delivery", task.deliveryId).status,
        )
      )
        continue;
      store.put("task", { ...task, status: "interrupted" });
      store.event(
        task.projectId,
        "task.interrupted",
        "Controller restarted. Review changes before retrying.",
        "service",
        task.assigneeId,
        task.id,
      );
    }
  for (const d of store.all<Delivery>("delivery")) {
    const a = store.get<Agent>("agent", d.agentId);
    if (
      a.adapter === "app-server" &&
      ["sending", "delivered"].includes(d.status)
    )
      deliveryRouter.acceptReceipt({
        id: d.id,
        epoch: "app-server",
        hash: "",
        phase: "uncertain",
        at: new Date().toISOString(),
        error:
          "The controller restarted during this API turn; review changes before retrying",
      });
  }
  for (const approval of store.all("approval"))
    store.delete("approval", approval.id);
  for (const a of store.all<Agent>("agent"))
    if (a.adapter === "app-server" && a.mode === "orchestrated") {
      store.put("agent", { ...a, mode: "paused" });
      store.event(
        a.projectId,
        "agent.paused",
        "Controller restarted. Review interrupted work, then explicitly resume orchestration.",
        "service",
        a.id,
      );
    }
  if (!store.all("project").length)
    makeProject(
      store,
      "My workspace",
      process.env.TERMSANITY_ROOT || process.env.USERPROFILE || process.cwd(),
    );
  for (const s of store.all<Session>("session")) {
    if (await attach(s)) continue;
    recoverLostInput(store, s.id);
    if (s.agentId) deliveryRouter.hostEnded(s.agentId);
    if (
      s.state === "running" ||
      s.state === "starting" ||
      s.state === "interrupted"
    ) {
      setSession({ ...s, state: "interrupted", restarted: true });
      if (s.recovery === "relaunch" && !s.agentId)
        void startSession(s.id, true).catch(console.error);
    }
  }
  for (const item of store.all<any>("outbox"))
    if (item.status === "sending")
      store.put("outbox", {
        ...item,
        status: "interrupted",
        error: "The controller stopped before this prompt was submitted",
        updatedAt: new Date().toISOString(),
      });
  const home = process.env.USERPROFILE || homedir(),
    appData = process.env.APPDATA || join(home, "AppData", "Roaming"),
    localData = process.env.LOCALAPPDATA || join(home, "AppData", "Local");
  let indexing = false;
  function runIndex(force = false, only?: string) {
    if (indexing)
      return {
        files: 0,
        documents: 0,
        skipped: 0,
        truncated: false,
        total: 0,
        busy: true,
      };
    indexing = true;
    try {
      return {
        ...indexChats(store, vault, {
          home,
          appData,
          localData,
          sources: settings.chatIndex.sources,
          only,
          maxFiles: only ? 400 : 1200,
          force,
        }),
        busy: false,
      };
    } finally {
      indexing = false;
    }
  }
  if (settings.chatIndex.enabled) {
    // Index one source at a time so a large transcript folder never stalls
    // terminal output. Only changed files are parsed on each pass.
    let delay = 2700;
    for (const source of CHAT_SOURCES) {
      setTimeout(() => {
        try {
          runIndex(false, source.id);
        } catch (e) {
          console.error("Chat index:", e);
        }
      }, delay);
      delay += 700;
    }
  }
  if (settings.retention.days || settings.retention.chatDays)
    setTimeout(() => prune(store, settings, dir), 8000);
  setInterval(() => {
    if (settings.retention.days || settings.retention.chatDays)
      prune(store, settings, dir);
  }, 6 * 60 * 60 * 1000);
  const server = createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (!isOriginAllowed(origin)) {
      res.writeHead(403).end();
      return;
    }
    if (origin) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Authorization, Content-Type, MCP-Protocol-Version",
    );
    res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }
    const bearer = req.headers.authorization?.replace(/^Bearer /, "");
    let actor = "human";
    if (bearer !== secret) {
      const hash = createHash("sha256")
        .update(bearer || "")
        .digest("hex");
      const credential = [
        ...store.all("credential"),
        ...store.all("host-credential"),
      ].find((c) => c.hash === hash);
      if (req.url !== "/mcp" || !credential) {
        res.writeHead(401).end();
        return;
      }
      actor = "agent:" + credential.id;
    }
    res.setHeader("Content-Type", "application/json");
    try {
      if (req.url === "/health") {
        res.end(
          JSON.stringify({ ok: true, pid: process.pid, version: VERSION }),
        );
        return;
      }
      if (!["/rpc", "/mcp"].includes(req.url || "") || req.method !== "POST") {
        res.writeHead(404).end();
        return;
      }
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1024 * 1024) throw new Error("Request too large");
      }
      if (req.url === "/mcp") {
        const request = JSON.parse(body);
        if (request.method?.startsWith("notifications/")) {
          res.writeHead(202).end();
          return;
        }
        const defs = [
          [
            "list_messages",
            "Read received messages, your sent messages, delivery status, and agent replies",
            { project_id: { type: "string" } },
          ],
          [
            "list_agents",
            "List project agents",
            { project_id: { type: "string" } },
          ],
          [
            "list_tasks",
            "List durable tasks",
            { project_id: { type: "string" } },
          ],
          [
            "assign_task",
            "Queue a durable task; requires delegate permission",
            {
              project_id: { type: "string" },
              agent_id: { type: "string" },
              instructions: { type: "string" },
              idempotency_key: { type: "string" },
            },
          ],
          [
            "send_message",
            "Deliver a message to the agent when automatic delivery is enabled; otherwise queue it. Requires message permission.",
            {
              project_id: { type: "string" },
              to_agent_id: { type: "string" },
              text: { type: "string" },
              idempotency_key: { type: "string" },
            },
          ],
          [
            "submit_result",
            "Submit result for a task assigned to this agent",
            { task_id: { type: "string" }, summary: { type: "string" } },
          ],
          [
            "read_event_log",
            "Search this project event log",
            { project_id: { type: "string" }, query: { type: "string" } },
          ],
        ] as const;
        let result: any;
        try {
          if (request.method === "initialize")
            result = {
              protocolVersion: "2024-11-05",
              capabilities: { tools: {} },
              serverInfo: { name: "termsanity", version: VERSION },
            };
          else if (request.method === "tools/list")
            result = {
              tools: defs.map(([name, description, properties]) => ({
                name,
                description,
                inputSchema: {
                  type: "object",
                  properties,
                  required: Object.keys(properties).filter(
                    (k) =>
                      k !== "query" &&
                      !(name === "send_message" && k === "idempotency_key"),
                  ),
                  additionalProperties: false,
                },
              })),
            };
          else if (request.method === "tools/call") {
            const a = request.params?.arguments || {};
            const mapping: Record<string, [string, any]> = {
              list_messages: ["message.list", { projectId: a.project_id }],
              list_agents: ["agent.list", { projectId: a.project_id }],
              list_tasks: ["task.list", { projectId: a.project_id }],
              assign_task: [
                "task.create",
                {
                  projectId: a.project_id,
                  assigneeId: a.agent_id,
                  instructions: a.instructions,
                  idempotencyKey: a.idempotency_key,
                  source: "MCP instruction from " + actor,
                },
              ],
              send_message: [
                "message.send",
                {
                  projectId: a.project_id,
                  to: a.to_agent_id,
                  text: a.text,
                  idempotencyKey: a.idempotency_key,
                },
              ],
              submit_result: [
                "task.result",
                { id: a.task_id, result: a.summary },
              ],
              read_event_log: [
                "events.search",
                { projectId: a.project_id, q: a.query },
              ],
            };
            const call = mapping[request.params?.name];
            if (!call) throw new Error("Unknown tool");
            result = {
              content: [
                {
                  type: "text",
                  text: JSON.stringify(await rpc(call[0], call[1], actor)),
                },
              ],
            };
          } else throw new Error("Unknown MCP method");
          res.end(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
        } catch (e: any) {
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: request.id,
              error: { code: -32000, message: redact(e.message) },
            }),
          );
        }
        return;
      }
      const { method, params } = JSON.parse(body);
      const result = await rpc(z.string().parse(method), params || {});
      res.end(JSON.stringify({ result: result ?? null }));
    } catch (e: any) {
      res.writeHead(e.status || 400);
      res.end(JSON.stringify({ error: redact(e.message) }));
    }
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });
  server.on("upgrade", (req, socket, head) => {
    if (!isOriginAllowed(req.headers.origin)) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws));
  });
  wss.on("connection", (ws) => {
    let authenticated = false;
    const timer = setTimeout(() => {
      if (!authenticated) ws.close(1008);
    }, 3000);
    ws.on("message", (raw) => {
      try {
        const m = JSON.parse(raw.toString());
        if (!authenticated) {
          if (m.type !== "auth" || m.token !== secret) {
            ws.close(1008);
            return;
          }
          authenticated = true;
          clearTimeout(timer);
          clients.add(ws);
          subscriptions.set(ws, new Set());
          send(ws, { type: "ready" });
          return;
        }
        const sid = key.parse(m.id);
        if (m.type === "subscribe") {
          store.get("session", sid);
          subscriptions.get(ws)!.add(sid);
          send(ws, {
            type: "replay",
            id: sid,
            ...(buffers.get(sid) ||
              readJSON(join(dir, "hosts", sid + ".output.json")) || {
                data: "",
                seq: 0,
              }),
          });
        } else if (m.type === "unsubscribe") {
          subscriptions.get(ws)?.delete(sid);
          if (owners.get(sid) === ws) owners.delete(sid);
        } else if (m.type === "release") {
          if (owners.get(sid) === ws) owners.delete(sid);
        } else if (m.type === "claim") {
          const owner = owners.get(sid);
          if (owner && owner !== ws && m.force !== true) {
            send(ws, {
              type: "input.denied",
              id: sid,
              message:
                "Another window owns input. Focus this terminal there or close that view.",
            });
            return;
          }
          if (owner && owner !== ws && m.force === true) {
            send(owner, {
              type: "input.denied",
              id: sid,
              message: "Input moved to another window.",
            });
            const s = store.get<Session>("session", sid);
            event(
              s.projectId,
              "terminal.inputTakeover",
              "Human transferred terminal input to another window.",
              "human",
              sid,
            );
          }
          owners.set(sid, ws);
          send(ws, { type: "claimed", id: sid });
        } else if (m.type === "input" || m.type === "resize") {
          const s = store.get<Session>("session", sid);
          const a = s.agentId
            ? store.get<Agent>("agent", s.agentId)
            : undefined;
          // The headless terminal already answers device queries for managed CLIs.
          if (
            m.type === "input" &&
            s.cli?.processKind === "agent-cli" &&
            typeof m.data === "string" &&
            isTerminalResponse(m.data)
          )
            return;
          if (
            m.type === "input" &&
            (owners.get(sid) !== ws || (a && a.mode !== "human_takeover"))
          ) {
            send(ws, {
              type: "input.denied",
              id: sid,
              message: a
                ? "Switch to Manual CLI to type here."
                : "Click to take terminal input.",
            });
            return;
          }
          if (
            m.type === "input" &&
            (typeof m.data !== "string" || m.data.length > 65536)
          )
            return;
          if (m.type === "input") monitors.get(sid)?.capture(m.data);
          if (
            m.type === "resize" &&
            Number.isFinite(m.cols) &&
            Number.isFinite(m.rows)
          )
            monitors.get(sid)?.resize(m.cols, m.rows);
          hosts.get(sid)?.send(JSON.stringify(m));
        }
      } catch (e: any) {
        send(ws, { type: "error", message: redact(e.message) });
      }
    });
    ws.on("close", () => {
      clearTimeout(timer);
      clients.delete(ws);
      subscriptions.delete(ws);
      for (const [sid, owner] of owners) if (owner === ws) owners.delete(sid);
    });
  });
  const previousPort = readJSON(join(dir, "service.json"))?.port;
  const port =
    Number.isInteger(previousPort) &&
    previousPort > 1024 &&
    previousPort < 65536
      ? previousPort
      : 0;
  await new Promise<void>((resolve, reject) => {
    server.once("error", (error: any) => {
      if (error.code === "EADDRINUSE") server.listen(0, "127.0.0.1", resolve);
      else reject(error);
    });
    server.listen(port, "127.0.0.1", resolve);
  });
  atomicJSON(join(dir, "service.json"), {
    port: (server.address() as any).port,
    token: secret,
    pid: process.pid,
    startedAt,
    version: VERSION,
  });
  // Reattach workers after a transient IPC failure; hosts keep ownership of ConPTY.
  setInterval(() => {
    for (const a of store.all<Agent>("agent")) dispatch(a.id);
  }, 1000);
  setInterval(() => {
    for (const s of store.all<Session>("session"))
      if (s.state === "interrupted" && !hosts.has(s.id) && !starting.has(s.id))
        void attach(s).then((attached) => {
          if (
            !attached &&
            s.agentId &&
            !alive(readJSON(join(dir, "hosts", s.id + ".json"))?.pid)
          )
            deliveryRouter.hostEnded(s.agentId);
        });
  }, 5000);
  console.log(`TermSanity controller ready (${process.pid})`);
}
