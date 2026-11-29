import { test, expect } from "@playwright/test";
import { toolingService, until } from "../tooling-helper.mjs";
import { randomUUID } from "node:crypto";
import { resolve, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
let service: any, project: any, session: any, unsent: any, dismissed: any;
const cleanup: (() => Promise<unknown>)[] = [];
test.beforeAll(async () => {
  service = await toolingService(
    { after: (fn: any) => cleanup.push(fn) },
    "ui-resize-recovery",
  );
  project = await service.rpc("project.create", {
    name: "Resize and recovery",
    root: service.dir,
  });
  session = await service.rpc("session.create", {
    projectId: project.id,
    title: "Quiet scrollback",
    cwd: service.dir,
    executable: process.execPath,
    args: [
      resolve("tests/fixtures/resize-terminal.cjs"),
      join(service.dir, "resizes.jsonl"),
    ],
  });
  await service.rpc("session.start", { id: session.id });
  session = await until(async () => {
    const s = (await service.rpc("snapshot")).sessions.find(
      (s: any) => s.id === session.id,
    );
    return s?.state === "running" && s.pid && s;
  });
  const tab = randomUUID();
  await service.rpc("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout: {
      ...project.layout,
      tabs: [
        {
          id: tab,
          kind: "terminal",
          title: session.title,
          subjectId: session.id,
        },
      ],
      active: tab,
    },
  });
  const db = new DatabaseSync(join(service.dir, "workspace.sqlite"));
  const insert = (kind: string, status: string, text: string) => {
    const b = {
      id: randomUUID(),
      projectId: project.id,
      sessionId: session.id,
      kind,
      status,
      text,
      createdAt: new Date().toISOString(),
    };
    db.prepare(
      "INSERT INTO resources(kind,id,project_id,json) VALUES('prompt-backup',?,?,?)",
    ).run(b.id, project.id, JSON.stringify(b));
    return b;
  };
  unsent = insert(
    "queued",
    "needs-review",
    "Real pending prompt after a crash",
  );
  dismissed = insert("queued", "dismissed", "Previously dismissed queue");
  insert("submitted", "completed", "Legitimate delivered message");
  insert("submitted", "sent", "Sent before restart, completion unknown");
  db.close();
});
test.afterAll(async () => {
  for (const fn of cleanup) await fn();
});
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const original = WebSocket.prototype.send;
    (window as any).__sizes = [];
    (window as any).__lastSizeAt = performance.now();
    (window as any).__subscriptions = 0;
    WebSocket.prototype.send = function (data: any) {
      try {
        const m = JSON.parse(data);
        if (m.type === "resize") {
          (window as any).__sizes.push(m);
          (window as any).__lastSizeAt = performance.now();
        }
        if (m.type === "subscribe") (window as any).__subscriptions++;
      } catch {}
      return original.call(this, data);
    };
  });
  await page.route("**/__bootstrap", (r) => r.fulfill({ json: service.creds }));
  await page.goto("/?project=" + project.id);
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
});
test("clicks do not resize a terminal, a drag burst sends its final size once, and scrolled history stays in place", async ({
  page,
}) => {
  const terminal = page.locator(".xterm");
  await expect(terminal).toBeVisible();
  await expect
    .poll(() => terminal.innerText(), { timeout: 15000 })
    .toContain("READY FOR RESIZE");
  await page.evaluate(() =>
    document.fonts.ready.then(() => {
      (window as any).__fontsReadyAt = performance.now();
    }),
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          performance.now() -
          Math.max(
            (window as any).__lastSizeAt,
            (window as any).__fontsReadyAt,
          ),
      ),
    )
    .toBeGreaterThan(600);
  await page.evaluate(() => {
    (window as any).__sizes = [];
    (window as any).__subscriptions = 0;
  });
  for (let i = 0; i < 4; i++)
    await terminal.click({ position: { x: 100, y: 80 } });
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => (window as any).__sizes.length)).toBe(0);
  const bottomLine = await page.locator(".xterm-rows>div").first().innerText();
  await terminal.hover();
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(200);
  const firstLine = await page.locator(".xterm-rows>div").first().innerText();
  expect(firstLine).toContain("Saved line");
  expect(firstLine).not.toBe(bottomLine);
  for (const width of [1410, 1370, 1340, 1300, 1270])
    await page.setViewportSize({ width, height: 940 });
  await page.waitForTimeout(650);
  const sizes = await page.evaluate(() => (window as any).__sizes);
  expect(sizes.length).toBe(1);
  expect(await page.evaluate(() => (window as any).__subscriptions)).toBe(0);
  expect(await page.locator(".xterm-rows>div").first().innerText()).toBe(
    firstLine,
  );
  await expect(terminal).not.toContainText("READY FOR RESIZE");
  expect(
    (await service.rpc("snapshot")).sessions.find(
      (s: any) => s.id === session.id,
    ).pid,
  ).toBe(session.pid);
});
test("dismissal clears the unsent warning without asking to dismiss sent messages or bringing old queues back", async ({
  page,
}) => {
  const recovery = page.locator(".input-recovery");
  await recovery.locator(":scope>summary").click();
  await expect(recovery.locator(":scope>summary")).toContainText(
    "Unsent input needs review",
  );
  await expect(recovery).toContainText(unsent.text);
  await expect(
    recovery.getByRole("button", { name: "Dismiss saved copy", exact: true }),
  ).toHaveCount(1);
  await recovery
    .getByRole("button", { name: "Dismiss saved copy", exact: true })
    .click();
  await expect(recovery.locator(":scope>summary")).toContainText(
    "Input history",
  );
  await expect(
    recovery.getByRole("button", { name: "Dismiss saved copy", exact: true }),
  ).toHaveCount(0);
  await recovery.locator(".sent-input-history>summary").click();
  await expect(recovery).toContainText("Legitimate delivered message");
  await expect(recovery).toContainText(
    "Sent before restart, completion unknown",
  );
  await expect(recovery).not.toContainText(dismissed.text);
  await expect(
    recovery.getByRole("button", { name: "Re-queue", exact: true }),
  ).toHaveCount(0);
  await page.reload();
  await expect(recovery.locator(":scope>summary")).toContainText(
    "Input history",
  );
  const snapshot = await service.rpc("snapshot");
  expect(snapshot.promptBackups.some((b: any) => b.id === unsent.id)).toBe(
    false,
  );
});
test("project path has an explicit Details action, without a misleading folder settings gear", async ({
  page,
}) => {
  const folder = page.locator(".project-folder");
  await expect(
    folder.getByRole("button", { name: "Project details", exact: true }),
  ).toHaveText("Details");
  await expect(folder.locator("span")).toHaveAttribute("title", project.root);
  await folder
    .getByRole("button", { name: "Project details", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText("Project name");
  await expect(
    page.getByRole("dialog").getByRole("textbox", { name: "Project name" }),
  ).toHaveValue(project.name);
});
