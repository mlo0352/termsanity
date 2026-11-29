import { test, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { toolingService, until } from "../tooling-helper.mjs";
let s: any, p: any, session: any, neighbor: any;
const cleanup: (() => Promise<unknown>)[] = [];
const exactId = "2026-11-20T12-00-00.123Z",
  openId = "2026-11-29T12-00-00.456Z";
test.beforeAll(async () => {
  const config = resolve(".test-data", "ui-freebuff-config-" + randomUUID());
  s = await toolingService(
    { after: (f: any) => cleanup.push(f) },
    "ui-freebuff-resume",
    undefined,
    { FREEBUFF_CONFIG_DIR: config },
  );
  p = await s.rpc("project.create", { name: "Freebuff recovery", root: s.dir });
  for (const [id, text] of [
    [exactId, "Old exact chat"],
    [openId, "A chat still open"],
  ]) {
    const path = join(config, "projects", basename(s.dir), "chats", id);
    await mkdir(path, { recursive: true });
    await writeFile(
      join(path, "chat-messages.json"),
      JSON.stringify([
        { variant: "user", content: text },
        { variant: "assistant", content: "Correct restored context" },
      ]),
    );
    await writeFile(
      join(path, "run-state.json"),
      JSON.stringify({ sessionState: {} }),
    );
    if (id === openId)
      await writeFile(
        join(path, "log.jsonl"),
        JSON.stringify({ pid: process.pid, timestamp: Date.now() }) + "\n",
      );
  }
  await writeFile(
    join(config, `freebuff-live-${process.pid}.json`),
    JSON.stringify({ ownerPid: process.pid }),
  );
  session = await s.rpc("session.create", {
    projectId: p.id,
    title: "Interrupted Freebuff",
    provider: "freebuff",
    adapter: "cli",
    cwd: s.dir,
    executable: process.execPath,
    args: [],
  });
  neighbor = await s.rpc("session.create", {
    projectId: p.id,
    title: "Keep running",
    cwd: s.dir,
    executable: process.execPath,
    args: ["-e", "setInterval(()=>{},1000)"],
  });
  await s.rpc("session.start", { id: neighbor.id });
  neighbor = await until(async () =>
    (await s.rpc("snapshot")).sessions.find(
      (v: any) => v.id === neighbor.id && v.state === "running",
    ),
  );
  const db = new DatabaseSync(join(s.dir, "workspace.sqlite"));
  db.prepare("UPDATE resources SET json=? WHERE kind='session' AND id=?").run(
    JSON.stringify({
      ...session,
      state: "interrupted",
      everLaunched: true,
      launch: "freebuff",
    }),
    session.id,
  );
  db.close();
  const tab = randomUUID();
  await s.rpc("layout.save", {
    projectId: p.id,
    revision: p.revision,
    layout: {
      ...p.layout,
      tabs: [
        { id: tab, title: session.title, kind: "agent", subjectId: session.id },
      ],
      active: tab,
    },
  });
});
test.afterAll(async () => {
  for (const f of cleanup) await f();
});
test("Freebuff recovery offers saved chats and previews without an ID form, preserves the chosen ID and blocks active chats", async ({
  page,
}) => {
  await page.route("**/__bootstrap", (r) => r.fulfill({ json: s.creds }));
  await page.goto("/?project=" + p.id);
  await page
    .getByRole("button", { name: "Choose a saved Freebuff chat", exact: true })
    .click();
  const history = page.getByRole("dialog", { name: "Conversation history" });
  await expect(
    page.getByLabel("Saved conversation ID", { exact: true }),
  ).toHaveCount(0);
  await expect(history.getByLabel("Conversation source")).toHaveValue("folder");
  await history.getByRole("option", { name: /Old exact chat/ }).click();
  await expect(history.locator(".conversation-preview")).toContainText(
    "Correct restored context",
  );
  await history
    .getByRole("button", { name: "Use this conversation", exact: true })
    .click();
  await expect(history).toHaveCount(0);
  await expect(
    page.getByRole("button", {
      name: "Resume Freebuff conversation",
      exact: true,
    }),
  ).toBeEnabled();
  const after = await s.rpc("snapshot");
  expect(
    after.sessions.find((v: any) => v.id === session.id).conversation.nativeId,
  ).toBe(exactId);
  expect(after.sessions.find((v: any) => v.id === neighbor.id).pid).toBe(
    neighbor.pid,
  );
  await page
    .getByRole("button", { name: "Conversation history", exact: true })
    .click();
  await history.getByLabel("Conversation source").selectOption("folder");
  await history.getByRole("option", { name: /A chat still open/ }).click();
  await expect(history).toContainText("This chat is open in another process");
  await expect(
    history.getByRole("button", { name: "Resume here", exact: true }),
  ).toBeDisabled();
});
