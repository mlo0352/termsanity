import { test, expect } from "@playwright/test";
import { toolingService, until } from "../tooling-helper.mjs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
let s: any, project: any, session: any, wanted: string, other: string;
const cleanup: (() => Promise<unknown>)[] = [];
test.beforeAll(async () => {
  const home = join(
    process.cwd(),
    ".test-data",
    "ui-native-conversations-" + randomUUID(),
  );
  await mkdir(home);
  const old = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  try {
    s = await toolingService(
      { after: (fn: any) => cleanup.push(fn) },
      "ui-conversations",
    );
  } finally {
    if (old === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = old;
  }
  project = (await s.rpc("snapshot")).projects[0];
  session = await s.rpc("session.create", {
    projectId: project.id,
    title: "Interrupted Codex",
    provider: "codex",
    cwd: project.root,
    executable: process.execPath,
    args: ["-e", "setInterval(()=>{},1000)"],
  });
  wanted = randomUUID();
  other = randomUUID();
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  db.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,title TEXT,first_user_message TEXT,updated_at INTEGER)",
  );
  db.prepare("INSERT INTO threads VALUES(?,?,?,?,?)").run(
    wanted,
    session.cwd,
    "TermSanity recovery chat",
    "The precise chat we were working on before the crash",
    Date.now() / 1000,
  );
  db.prepare("INSERT INTO threads VALUES(?,?,?,?,?)").run(
    other,
    session.cwd,
    "Another chat in the same folder",
    "The folder alone cannot identify the current chat",
    Date.now() / 1000 + 1,
  );
  db.close();
  const state = new DatabaseSync(join(s.dir, "workspace.sqlite"));
  const row = JSON.parse(
    state
      .prepare("SELECT json FROM resources WHERE kind='session' AND id=?")
      .get(session.id).json,
  );
  state
    .prepare("UPDATE resources SET json=? WHERE kind='session' AND id=?")
    .run(
      JSON.stringify({
        ...row,
        launch: "codex",
        state: "interrupted",
        everLaunched: true,
      }),
      session.id,
    );
  state.close();
  const tab = randomUUID();
  await s.rpc("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout: {
      ...project.layout,
      tabs: [
        { id: tab, title: session.title, kind: "agent", subjectId: session.id },
      ],
      active: tab,
    },
  });
});
test.afterAll(async () => {
  for (const fn of cleanup) await fn();
});
test.beforeEach(async ({ page }) => {
  await page.route("**/__bootstrap", (r) => r.fulfill({ json: s.creds }));
  await page.goto("/?project=" + project.id);
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
});
test("an old missing-ID tab can preview, copy and choose the exact local chat instead of guessing or pasting an ID", async ({
  page,
}) => {
  await page.evaluate(() => {
    (window as any).__copies = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => (window as any).__copies.push(text),
      },
    });
  });
  await page
    .getByRole("button", { name: "Browse saved conversations", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Conversation history" });
  await expect(
    dialog
      .getByRole("listbox", { name: "Saved conversations" })
      .getByRole("option"),
  ).toHaveCount(2);
  expect(
    (await s.rpc("snapshot")).agents.find((a: any) => a.id === session.agentId)
      .nativeSessionId,
  ).toBeUndefined();
  await dialog
    .getByRole("option", { name: /TermSanity recovery chat/ })
    .click();
  await expect(dialog.locator(".conversation-preview")).toContainText(
    "The precise chat we were working on before the crash",
  );
  await dialog
    .getByRole("button", { name: "Copy selected conversation ID" })
    .click();
  expect(await page.evaluate(() => (window as any).__copies)).toEqual([wanted]);
  await dialog
    .getByRole("button", { name: "Use this conversation", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".conversation-identity:visible")).toContainText(
    wanted,
  );
  expect(
    (await s.rpc("snapshot")).agents.find((a: any) => a.id === session.agentId)
      .nativeSessionId,
  ).toBe(wanted);
  await page.reload();
  await page
    .getByRole("button", { name: "Conversation history", exact: true })
    .click();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("option", { name: /TermSanity recovery chat/ }),
  ).toBeVisible();
});
test("browsing another chat does not stop or retarget a running process", async ({
  page,
}) => {
  await s.rpc("session.start", { id: session.id });
  const running = await until(async () => {
    const row = (await s.rpc("snapshot")).sessions.find(
      (x: any) => x.id === session.id,
    );
    return row?.pid ? row : undefined;
  });
  await page
    .getByRole("button", { name: "Conversation history", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Conversation history" });
  await dialog.getByLabel("Conversation source").selectOption("folder");
  await dialog
    .getByRole("option", { name: /Another chat in the same folder/ })
    .click();
  await expect(
    dialog.getByRole("button", { name: "Resume here", exact: true }),
  ).toBeDisabled();
  await expect(dialog).toContainText(
    "This agent keeps running while you browse",
  );
  const snap = await s.rpc("snapshot");
  expect(snap.sessions.find((x: any) => x.id === session.id).pid).toBe(
    running.pid,
  );
  expect(
    snap.agents.find((a: any) => a.id === session.agentId).nativeSessionId,
  ).toBe(wanted);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await s.rpc("session.stop", { id: session.id });
});
