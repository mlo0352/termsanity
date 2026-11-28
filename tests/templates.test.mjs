import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { toolingService } from "./tooling-helper.mjs";
const walk = (node) =>
  node.type === "group" ? [node] : node.children.flatMap(walk);
test("templates round-trip layout without private launch data; imports are stopped, fresh and idempotent", async (t) => {
  const s = await toolingService(t, "templates");
  const source = (await s.rpc("snapshot")).projects[0];
  const starters = await s.rpc("template.starters");
  assert.equal(starters.length, 3);
  const rich = structuredClone(starters[2]);
  walk(rich.layout)[0].tabs.push(
    { kind: "browser", browser: "edge" },
    { kind: "diagnostics" },
  );
  const text = JSON.stringify(rich),
    preview = await s.rpc("template.preview", { text });
  const root = join(s.dir, "new-project");
  await mkdir(root);
  const params = {
    text,
    root,
    name: "PRIVATE_WORKSPACE",
    digest: preview.digest,
    requestId: randomUUID(),
  };
  const p = await s.rpc("template.import", params);
  assert.deepEqual(await s.rpc("template.import", params), p);
  await assert.rejects(
    s.rpc("template.import", { ...params, name: "other" }),
    /already used/,
  );
  await assert.rejects(
    s.rpc("template.import", {
      ...params,
      requestId: randomUUID(),
      digest: "0".repeat(64),
    }),
    /changed after review/,
  );
  const snap = await s.rpc("snapshot");
  assert.equal(
    snap.projects.filter((x) => x.name === "PRIVATE_WORKSPACE").length,
    1,
  );
  const sessions = snap.sessions.filter((x) => x.projectId === p.id),
    agents = snap.agents.filter((x) => x.projectId === p.id),
    browsers = snap.browsers.filter((x) => x.projectId === p.id);
  assert.equal(sessions.length, 2);
  assert.equal(agents.length, 1);
  assert.equal(browsers.length, 1);
  for (const session of sessions) {
    assert.equal(session.state, "stopped");
    assert.equal(session.cwd, root);
    assert.deepEqual(session.args, []);
    assert.equal(session.pid, undefined);
    assert.equal(session.nativeConversationId, undefined);
  }
  assert.equal(agents[0].mode, "human_takeover");
  assert.equal(agents[0].role, "");
  assert.equal(browsers[0].state, "stopped");
  assert.equal(browsers[0].url, "about:blank");
  assert.equal(browsers[0].agentic, false);
  assert.equal(p.testRunOnOpen, false);
  assert.equal(p.cliAutomationDefault, false);
  assert.equal(
    walk(p.layout)
      .flatMap((g) => g.tabs)
      .filter((t) => t.kind === "diagnostics")
      .every((t) => t.deferred),
    true,
  );
  assert.equal(snap.edges.filter((x) => x.projectId === p.id).length, 0);
  const groups = walk(p.layout),
    session = sessions[0];
  groups[0].tabs[0].title = "PRIVATE_TAB";
  await s.rpc("layout.save", {
    projectId: p.id,
    revision: p.revision,
    layout: p.layout,
  });
  const exported = await s.rpc("template.export", { projectId: p.id });
  for (const privateValue of [
    root,
    p.id,
    session.id,
    "PRIVATE_WORKSPACE",
    "PRIVATE_TAB",
    "profileDir",
    "nativeConversationId",
    "executable",
    "permissions",
  ])
    assert.equal(exported.text.includes(privateValue), false, privateValue);
  const labels = await s.rpc("template.export", {
    projectId: p.id,
    includeLabels: true,
  });
  assert.match(labels.text, /PRIVATE_TAB/);
  const destination = join(s.dir, "shared.json");
  await s.rpc("template.saveFile", { path: destination, text: exported.text });
  assert.equal(await readFile(destination, "utf8"), exported.text);
  await assert.rejects(
    s.rpc("template.saveFile", {
      path: join(s.dir, "bad.exe"),
      text: exported.text,
    }),
    /JSON file/,
  );
  const copy = await s.rpc("template.import", {
    ...params,
    text: exported.text,
    digest: exported.preview.digest,
    requestId: randomUUID(),
  });
  assert.notEqual(copy.id, p.id);
  const copyIds = walk(copy.layout).flatMap((g) =>
    g.tabs.map((t) => t.subjectId).filter(Boolean),
  );
  assert.equal(
    copyIds.some(
      (id) =>
        sessions.some((x) => x.id === id) || browsers.some((x) => x.id === id),
    ),
    false,
  );
  assert.equal(
    (await s.rpc("snapshot")).projects.find((x) => x.id === source.id).layout
      .type,
    "group",
  );
});
test("template parser rejects commands, credentials, future versions, oversized payloads and pathological layouts", async (t) => {
  const s = await toolingService(t, "template-validation");
  const base = (await s.rpc("template.starters"))[0];
  for (const patch of [
    { version: 2 },
    { command: "bad" },
    { permissions: { control: true } },
    {
      layout: {
        type: "group",
        tabs: [{ kind: "terminal", args: ["bad"] }],
        active: 0,
      },
    },
  ])
    await assert.rejects(
      s.rpc("template.preview", {
        text: JSON.stringify({ ...base, ...patch }),
      }),
    );
  let layout = base.layout;
  for (let i = 0; i < 15; i++)
    layout = {
      type: "split",
      direction: "row",
      ratio: 0.5,
      children: [layout, base.layout],
    };
  await assert.rejects(
    s.rpc("template.preview", { text: JSON.stringify({ ...base, layout }) }),
    /nested splits/,
  );
  await assert.rejects(s.rpc("template.preview", { text: " ".repeat(262145) }));
});
