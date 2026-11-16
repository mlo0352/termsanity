import { existsSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type {
  Agent,
  Layout,
  Project,
  SavedLayout,
  Session,
  Task,
} from "../src/types";
import type { Store } from "./storage";

const originalExampleNames = new Set([
  "Architect",
  "Builder",
  "Reviewer",
  "Tests",
  "Explorer",
]);

// Early builds seeded these entries without creation events. Never retire an
// agent that was created explicitly, launched, linked, or assigned any work.
export function retireUnusedExamples(store: Store, dir: string) {
  let retired = 0;
  const tasks = store.all<Task & { requester?: string }>("task");
  const edges = store.all<{ source: string; target: string }>("edge");
  const credentials = store.all<{ id: string }>("credential");
  const approvals = store.all<{ agentId: string }>("approval");
  for (const project of store.all<Project>("project")) {
    const removable = store.all<Agent>("agent", project.id).filter((agent) => {
      if (
        !originalExampleNames.has(agent.name) ||
        agent.role !== agent.name.toLowerCase() ||
        agent.provider !== "codex" ||
        agent.adapter !== "cli" ||
        agent.mode !== "human_takeover" ||
        agent.nativeSessionId
      )
        return false;
      const session = store
        .all<Session>("session", project.id)
        .find((s) => s.id === agent.terminalId);
      if (
        !session ||
        session.agentId !== agent.id ||
        session.title !== agent.name ||
        session.state !== "stopped" ||
        session.pid ||
        session.lastCwd ||
        session.restarted ||
        session.error ||
        session.exitCode !== undefined
      )
        return false;
      if (
        [".json", ".output.json", ".log"].some((suffix) =>
          existsSync(join(dir, "hosts", session.id + suffix)),
        )
      )
        return false;
      const ids = [agent.id, session.id];
      if (
        tasks.some(
          (t) =>
            ids.includes(t.assigneeId) ||
            (t.requester &&
              [...ids, "agent:" + agent.id].includes(t.requester)),
        )
      )
        return false;
      if (
        edges.some((e) => ids.includes(e.source) || ids.includes(e.target)) ||
        credentials.some((c) => c.id === agent.id) ||
        approvals.some((a) => a.agentId === agent.id)
      )
        return false;
      const history = store.db
        .prepare(
          "SELECT 1 FROM events WHERE project_id=? AND (target IN (?,?) OR actor IN (?,?,?)) LIMIT 1",
        )
        .get(
          project.id,
          agent.id,
          session.id,
          agent.id,
          session.id,
          "agent:" + agent.id,
        );
      return !history;
    });
    if (!removable.length) continue;
    const sessionIds = new Set(removable.map((a) => a.terminalId));
    function strip(node: Layout): Layout {
      if (node.type === "split")
        return {
          ...node,
          children: node.children.map(strip) as [Layout, Layout],
        };
      const tabs = node.tabs.filter(
        (t) => !t.subjectId || !sessionIds.has(t.subjectId),
      );
      return {
        ...node,
        tabs,
        active: tabs.some((t) => t.id === node.active)
          ? node.active
          : tabs[0]?.id || "",
      };
    }
    store.transaction(() => {
      store.put("retired-example", {
        id: randomUUID(),
        projectId: project.id,
        retiredAt: new Date().toISOString(),
        agents: removable,
        sessions: store
          .all<Session>("session", project.id)
          .filter((s) => sessionIds.has(s.id)),
      });
      for (const agent of removable) {
        store.delete("agent", agent.id);
        store.delete("session", agent.terminalId);
      }
      const layout = strip(project.layout);
      if (JSON.stringify(layout) !== JSON.stringify(project.layout))
        store.put("project", {
          ...project,
          layout,
          revision: project.revision + 1,
        });
      for (const saved of store.all<SavedLayout>("saved-layout", project.id)) {
        const layout = strip(saved.layout);
        if (JSON.stringify(layout) !== JSON.stringify(saved.layout))
          store.put("saved-layout", {
            ...saved,
            layout,
            updatedAt: new Date().toISOString(),
          });
      }
      store.event(
        project.id,
        "workspace.exampleCleanup",
        `Removed ${removable.length} unused example agent entries.`,
        "service",
      );
    });
    retired += removable.length;
  }
  return retired;
}
