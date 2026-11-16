import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID as id } from "node:crypto";
const code = resolve(".test-data", "cleanup-code");
await mkdir(code, { recursive: true });
await build({
  entryPoints: ["service/cleanup.ts", "service/storage.ts"],
  outdir: code,
  bundle: true,
  platform: "node",
  format: "esm",
});
const { Store } = await import(pathToFileURL(join(code, "storage.js")));
const { retireUnusedExamples } = await import(
  pathToFileURL(join(code, "cleanup.js"))
);
async function fixture() {
  const dir = resolve(".test-data", "cleanup-" + id());
  await mkdir(join(dir, "hosts"), { recursive: true });
  const store = new Store(dir);
  const projectId = id(),
    shellId = id();
  const shell = {
    id: shellId,
    projectId,
    title: "PowerShell",
    executable: "pwsh.exe",
    args: [],
    cwd: dir,
    state: "running",
    recovery: "relaunch",
    pid: 12345,
  };
  store.put("session", shell);
  const tab = {
    id: id(),
    kind: "terminal",
    title: "PowerShell",
    subjectId: shellId,
  };
  const pane = { id: id(), type: "group", tabs: [tab], active: tab.id };
  store.put("project", {
    id: projectId,
    name: "Workspace",
    root: dir,
    layout: pane,
    revision: 0,
    notes: "",
  });
  function example(name = "Architect") {
    const agentId = id(),
      terminalId = id();
    const agent = {
      id: agentId,
      projectId,
      name,
      role: name.toLowerCase(),
      provider: "codex",
      mode: "human_takeover",
      adapter: "cli",
      terminalId,
    };
    const session = {
      id: terminalId,
      projectId,
      title: name,
      executable: "pwsh.exe",
      args: [],
      cwd: dir,
      state: "stopped",
      recovery: "prompt",
      agentId,
    };
    store.put("agent", agent);
    store.put("session", session);
    return { agent, session };
  }
  return { store, dir, projectId, shell, tab, pane, example };
}
test("unused legacy examples are retired from records and saved views without touching the live shell", async () => {
  const f = await fixture();
  try {
    const examples = [
      "Architect",
      "Builder",
      "Reviewer",
      "Tests",
      "Explorer",
    ].map(f.example);
    const tabs = examples.map(({ session, agent }) => ({
      id: id(),
      kind: "agent",
      title: agent.name,
      subjectId: session.id,
    }));
    f.store.put("saved-layout", {
      id: id(),
      projectId: f.projectId,
      name: "Previous example",
      updatedAt: new Date().toISOString(),
      layout: {
        id: id(),
        type: "split",
        direction: "row",
        ratio: 0.5,
        children: [
          f.pane,
          { id: id(), type: "group", tabs, active: tabs[0].id },
        ],
      },
    });
    assert.equal(retireUnusedExamples(f.store, f.dir), 5);
    assert.equal(f.store.all("agent").length, 0);
    assert.deepEqual(f.store.all("session"), [f.shell]);
    const saved = f.store.all("saved-layout")[0].layout;
    assert.equal(saved.children[1].tabs.length, 0);
    assert.equal(saved.children[1].active, "");
    assert.equal(f.store.all("retired-example")[0].agents.length, 5);
    assert.equal(retireUnusedExamples(f.store, f.dir), 0);
    assert.equal(
      f.store
        .events(f.projectId)
        .filter((e) => e.type === "workspace.exampleCleanup").length,
      1,
    );
  } finally {
    f.store.db.close();
  }
});
test("explicitly created, previously launched, linked, and task-bearing agents are retained", async () => {
  const f = await fixture();
  try {
    const manual = f.example();
    f.store.event(
      f.projectId,
      "terminal.created",
      "Created Architect",
      "human",
      manual.session.id,
    );
    const launched = f.example("Builder");
    await writeFile(join(f.dir, "hosts", launched.session.id + ".json"), "{}");
    const linked = f.example("Reviewer");
    f.store.put("edge", {
      id: id(),
      projectId: f.projectId,
      source: linked.agent.id,
      target: f.shell.id,
      capabilities: ["observe"],
    });
    const assigned = f.example("Tests");
    f.store.put("task", {
      id: id(),
      projectId: f.projectId,
      assigneeId: assigned.agent.id,
      status: "completed",
    });
    const configured = f.example("Explorer");
    f.store.put("agent", { ...configured.agent, role: "" });
    assert.equal(retireUnusedExamples(f.store, f.dir), 0);
    assert.equal(f.store.all("agent").length, 5);
    assert.equal(f.store.get("session", f.shell.id).pid, 12345);
  } finally {
    f.store.db.close();
  }
});
