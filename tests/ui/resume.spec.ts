import { test, expect } from "@playwright/test";
import { toolingService } from "../tooling-helper.mjs";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
let s: any, p: any, known: any, missing: any;
const cleanup: (() => Promise<void>)[] = [];
const nativeId = randomUUID();
test.beforeAll(async () => {
  s = await toolingService(
    { after: (fn: any) => cleanup.push(fn) },
    "ui-resume",
  );
  p = (await s.rpc("snapshot")).projects[0];
  known = await s.rpc("session.create", {
    projectId: p.id,
    title: "Saved Codex",
    provider: "codex",
    executable: "powershell.exe",
    cwd: p.root,
    args: [],
  });
  missing = await s.rpc("session.create", {
    projectId: p.id,
    title: "Missing identity",
    provider: "codex",
    executable: "powershell.exe",
    cwd: p.root,
    args: [],
  });
  const knownTab = randomUUID(),
    missingTab = randomUUID();
  await s.rpc("layout.save", {
    projectId: p.id,
    revision: p.revision,
    layout: {
      ...p.layout,
      tabs: [
        {
          id: knownTab,
          kind: "agent",
          title: known.title,
          subjectId: known.id,
        },
        {
          id: missingTab,
          kind: "agent",
          title: missing.title,
          subjectId: missing.id,
        },
      ],
      active: knownTab,
    },
  });
  const db = new DatabaseSync(join(s.dir, "workspace.sqlite"));
  for (const x of [known, missing]) {
    const row = JSON.parse(
      db
        .prepare("SELECT json FROM resources WHERE kind=? AND id=?")
        .get("session", x.id)!.json as string,
    );
    db.prepare("UPDATE resources SET json=? WHERE kind=? AND id=?").run(
      JSON.stringify({
        ...row,
        state: "running",
        launch: "codex",
        everLaunched: true,
      }),
      "session",
      x.id,
    );
  }
  const agent = JSON.parse(
    db
      .prepare("SELECT json FROM resources WHERE kind=? AND id=?")
      .get("agent", known.agentId)!.json as string,
  );
  db.prepare("UPDATE resources SET json=? WHERE kind=? AND id=?").run(
    JSON.stringify({ ...agent, nativeSessionId: nativeId }),
    "agent",
    known.agentId,
  );
  db.close();
  const dead = once(s.child, "exit");
  s.child.kill();
  await dead;
  s = await toolingService(
    { after: (fn: any) => cleanup.push(fn) },
    "ui-resume",
    s.dir,
  );
});
test.afterAll(async () => {
  for (const fn of cleanup) await fn();
});
test("interrupted conversation warnings survive reload, exact IDs are visible, and missing IDs never launch a fresh chat", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  await page.route("**/__bootstrap", (r) => r.fulfill({ json: s.creds }));
  await page.goto("/?project=" + p.id);
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
  await expect(page.getByRole("alert")).toContainText("BSOD");
  const warning = await page
    .locator(".conversation-warning:visible")
    .boundingBox();
  const start = await page.locator(".terminal-start:visible").boundingBox();
  expect(start!.y).toBeGreaterThanOrEqual(warning!.y + warning!.height);
  await expect(page.locator(".conversation-identity")).toContainText(nativeId);
  await expect(
    page.getByRole("button", {
      name: "Resume Codex conversation",
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "I’ve reviewed it", exact: true })
    .click();
  await expect(page.locator(".conversation-warning:visible")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
  await expect(
    page.getByRole("button", {
      name: "Resume Codex conversation",
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.locator(".conversation-warning:visible")).toHaveCount(0);
  await page.getByRole("tab", { name: /Missing identity/ }).click();
  await expect(page.getByLabel("Saved conversation ID")).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Resume Codex conversation",
      exact: true,
    }),
  ).toBeDisabled();
  await expect(
    page.getByText(
      "This terminal did not capture a conversation ID. Browse saved conversations to choose the chat, or paste its exact ID. Folder matches are suggestions.",
      { exact: true },
    ),
  ).toBeVisible();
  await page.route(`http://127.0.0.1:${s.creds.port}/rpc`, async (route) => {
    const body = route.request().postDataJSON();
    if (body.method === "session.launchAgent")
      await route.fulfill({
        status: 503,
        json: {
          error: "Resume fixture failed. Retry without starting a fresh chat.",
        },
      });
    else await route.continue();
  });
  await page.getByLabel("Saved conversation ID").fill(randomUUID());
  await page
    .getByRole("button", { name: "Resume Codex conversation", exact: true })
    .click();
  await expect(page.locator(".session-launch-error")).toContainText(
    "Resume fixture failed",
  );
  await expect(
    page.getByRole("button", {
      name: "Resume Codex conversation",
      exact: true,
    }),
  ).toBeEnabled();
  expect(
    (await s.rpc("snapshot")).sessions.find((x: any) => x.id === missing.id)
      .pid,
  ).toBeUndefined();
  await page
    .getByRole("button", { name: "New conversation", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Confirm new conversation", exact: true }),
  ).toBeVisible();
  expect(
    (await s.rpc("snapshot")).sessions.find((x: any) => x.id === missing.id)
      .pid,
  ).toBeUndefined();
  expect(errors).toEqual([]);
});

test("recovering an exact ID refreshes the view and enables Resume; launch errors stay next to the button", async ({
  page,
}) => {
  await page.route("**/__bootstrap", (r) => r.fulfill({ json: s.creds }));
  const recoveredId = randomUUID();
  await page.route(`http://127.0.0.1:${s.creds.port}/rpc`, async (route) => {
    const request = route.request().postDataJSON();
    if (
      request.method === "session.recoverIdentity" &&
      request.params.id === missing.id
    ) {
      const db = new DatabaseSync(join(s.dir, "workspace.sqlite"));
      const row = JSON.parse(
        db
          .prepare("SELECT json FROM resources WHERE kind='agent' AND id=?")
          .get(missing.agentId)!.json as string,
      );
      db.prepare("UPDATE resources SET json=? WHERE kind='agent' AND id=?").run(
        JSON.stringify({ ...row, nativeSessionId: recoveredId }),
        missing.agentId,
      );
      db.close();
      await route.fulfill({ json: { result: { nativeId: recoveredId } } });
    } else if (request.method === "session.launchAgent") {
      expect(request.params.id).toBe(missing.id);
      expect(request.params.intent).toBe("resume");
      await route.fulfill({
        status: 503,
        json: { error: "Visible resume failure" },
      });
    } else await route.continue();
  });
  await page.goto("/?project=" + p.id);
  await page.getByRole("tab", { name: /Missing identity/ }).click();
  await expect(page.locator(".conversation-identity:visible")).toContainText(
    recoveredId,
  );
  const resume = page.getByRole("button", {
    name: "Resume Codex conversation",
    exact: true,
  });
  await expect(resume).toBeEnabled();
  await resume.click();
  await expect(page.locator(".session-launch-error:visible")).toContainText(
    "Visible resume failure",
  );
  await expect(resume).toBeEnabled();
});
