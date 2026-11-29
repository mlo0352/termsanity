import { test, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { toolingService, until } from "../tooling-helper.mjs";
let service: any, project: any, worker: any, source: any;
const cleanups: (() => Promise<unknown>)[] = [];
test.beforeAll(async () => {
  const dir = resolve(".test-data", "ui-team-" + randomUUID());
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "local-agent-profiles.json"),
    JSON.stringify([
      {
        id: "fixture",
        name: "Private test runner",
        executable: process.execPath,
        args: [resolve("tests/fixtures/jsonl-chat.cjs")],
        resumeArgs: ["--resume", "{conversation}"],
        protocol: "jsonl-chat-v1",
      },
    ]),
  );
  service = await toolingService(
    { after: (fn: any) => cleanups.push(fn) },
    "ui-team",
    dir,
  );
  const root = join(dir, "workspace");
  await mkdir(root);
  project = await service.rpc("project.create", { name: "Team fixture", root });
  for (const name of ["Orchestrator fixture", "Worker fixture"]) {
    const s = await service.rpc("session.create", {
      projectId: project.id,
      title: name,
      cwd: root,
      executable: process.execPath,
      provider: "generic",
      adapter: "cli",
      localProfileId: "fixture",
      cliAutomation: false,
    });
    if (!source) source = s;
    else worker = s;
  }
  await service.rpc("edge.save", {
    projectId: project.id,
    source: source.agentId,
    target: worker.agentId,
    capabilities: ["delegate", "message"],
  });
  const tab = randomUUID();
  await service.rpc("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout: {
      ...project.layout,
      tabs: [
        { id: tab, title: worker.title, kind: "agent", subjectId: worker.id },
      ],
      active: tab,
    },
  });
  await service.rpc("session.launchAgent", { id: worker.id, intent: "new" });
  await until(
    async () =>
      (await service.rpc("snapshot")).sessions.find(
        (s: any) => s.id === worker.id,
      )?.cli?.state === "ready",
  );
});
test.afterAll(async () => {
  for (const fn of cleanups) await fn();
});
test.beforeEach(async ({ page }) => {
  await page.route("**/__bootstrap", (r) => r.fulfill({ json: service.creds }));
  await page.goto("/?project=" + project.id);
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
});
test("graph inspector explains direction, copies a secret-free identity brief and reviews UUID tasks", async ({
  page,
}) => {
  await page.evaluate(() => {
    (window as any).__copies = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (s: string) => (window as any).__copies.push(s),
      },
    });
  });
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Connections", exact: true })
    .click();
  await page
    .locator(".react-flow__node")
    .filter({ hasText: "Orchestrator fixture" })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Orchestrator fixture · communication",
  });
  await expect(dialog).toContainText(source.agentId);
  await expect(dialog).toContainText("To agent: delegate, message");
  await expect(dialog).toContainText("From agent: none");
  await dialog
    .getByRole("button", { name: "Copy brief for this agent" })
    .click();
  const copies = await page.evaluate(() => (window as any).__copies);
  expect(copies[0]).toContain(worker.agentId);
  expect(copies[0]).not.toMatch(/Bearer |MCP_TOKEN/);
  await dialog
    .getByText("Paste tasks from the orchestrator", { exact: true })
    .click();
  await dialog
    .getByRole("textbox", { name: "Task assignments" })
    .fill(
      JSON.stringify([
        { agent_id: worker.agentId, instructions: "UI reviewed assignment" },
      ]),
    );
  await dialog.getByRole("button", { name: "Review tasks" }).click();
  expect((await service.rpc("snapshot")).tasks).toHaveLength(0);
  await dialog
    .getByRole("button", { name: "Queue 1 task", exact: true })
    .click();
  await expect
    .poll(async () => (await service.rpc("snapshot")).tasks.length)
    .toBe(1);
});
test("New creates a native conversation tab and selecting an old tab resumes its exact ID", async ({
  page,
}) => {
  const before = (await service.rpc("snapshot")).agents.find(
    (a: any) => a.id === worker.agentId,
  ).nativeSessionId;
  const response = page.waitForResponse(
    (r) =>
      r.url().endsWith("/rpc") &&
      r.request().postDataJSON()?.method === "session.newChat",
  );
  await page.getByRole("button", { name: "New chat in this agent" }).click();
  expect(await (await response).json()).toEqual({ result: { ok: true } });
  await expect
    .poll(
      async () =>
        (await service.rpc("snapshot")).agents.find(
          (a: any) => a.id === worker.agentId,
        ).nativeSessionId,
    )
    .not.toBe(before);
  const tabs = page.getByRole("group", { name: "Agent conversations" });
  await expect(tabs.locator("button.active")).toHaveCount(1);
  await expect(
    tabs.locator("button").filter({ hasText: /Chat \d/ }),
  ).toHaveCount(2);
  await tabs.locator(`button[title*="${before}"]`).click();
  await expect
    .poll(
      async () =>
        (await service.rpc("snapshot")).agents.find(
          (a: any) => a.id === worker.agentId,
        ).nativeSessionId,
    )
    .toBe(before);
});
test("standard Free Pi and locally registered runners are discoverable without argument arrays", async ({
  page,
}) => {
  await page
    .getByRole("button", { name: "New nested tab", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "AI agent", exact: true }).click();
  const provider = dialog.getByRole("combobox", {
    name: "Provider",
    exact: true,
  });
  await expect(provider.locator("option[value='free-pi']")).toHaveText(
    "Free Pi",
  );
  await provider.selectOption("local:fixture");
  await expect(
    dialog.getByText("Executable path", { exact: true }),
  ).toHaveCount(0);
  await provider.selectOption("free-pi");
  await dialog
    .getByRole("textbox", { name: "Tab name", exact: true })
    .fill("UI-saved Free Pi worker");
  await dialog
    .getByRole("checkbox", { name: "Start after adding", exact: true })
    .uncheck();
  await dialog
    .getByRole("button", { name: "Add planned agent", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(async () => {
      const saved = (await service.rpc("snapshot")).sessions.find(
        (s: any) => s.title === "UI-saved Free Pi worker",
      );
      return (
        saved && {
          provider: saved.provider,
          state: saved.state,
          args: saved.cliArgs,
        }
      );
    })
    .toEqual({ provider: "free-pi", state: "stopped", args: ["--new"] });
  await page
    .getByRole("button", { name: "New nested tab", exact: true })
    .first()
    .click();
  await dialog.getByRole("button", { name: "AI agent", exact: true }).click();
  await dialog
    .getByRole("combobox", { name: "Provider", exact: true })
    .selectOption("local:fixture");
  await dialog
    .getByRole("textbox", { name: "Tab name", exact: true })
    .fill("UI-created local worker");
  await dialog
    .getByRole("checkbox", { name: "Start after adding", exact: true })
    .check();
  await dialog.getByRole("button", { name: "Add agent", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(async () => {
      const created = (await service.rpc("snapshot")).sessions.find(
        (s: any) => s.title === "UI-created local worker",
      );
      return (
        created && {
          profile: created.localProfileId,
          state: created.state,
          cli: created.cli?.state,
        }
      );
    })
    .toEqual({ profile: "fixture", state: "running", cli: "ready" });
});
