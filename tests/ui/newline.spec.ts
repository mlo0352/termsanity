import { test, expect } from "@playwright/test";
import { toolingService } from "../tooling-helper.mjs";
import { resolve, join } from "node:path";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { stripVTControlCharacters } from "node:util";

let s: any, project: any, agent: any, raw: any;
const shells: any[] = [];
const cleanup: (() => Promise<void>)[] = [];
let submissions: string, rawInput: string;
test.beforeAll(async () => {
  s = await toolingService(
    { after: (fn: any) => cleanup.push(fn) },
    "ui-newline",
  );
  project = (await s.rpc("snapshot")).projects[0];
  submissions = join(s.dir, "submissions.jsonl");
  rawInput = join(s.dir, "raw-input.txt");
  agent = await s.rpc("session.create", {
    projectId: project.id,
    title: "Multiline agent",
    provider: "generic",
    cliAutomation: false,
    executable: process.execPath,
    args: [resolve("tests/fixtures/interactive-agent.cjs"), submissions, "500"],
    cwd: project.root,
  });
  await s.rpc("session.launchAgent", { id: agent.id });
  raw = await s.rpc("session.create", {
    projectId: project.id,
    title: "Raw terminal",
    executable: process.execPath,
    args: [resolve("tests/fixtures/terminal-links.cjs"), rawInput],
    cwd: project.root,
  });
  await s.rpc("session.start", { id: raw.id });
  for (const executable of [
    "powershell.exe",
    "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
  ]) {
    const shell = await s.rpc("session.create", {
      projectId: project.id,
      title: executable.includes("pwsh")
        ? "PowerShell 7"
        : "Windows PowerShell",
      executable,
      args: ["-NoLogo", "-NoProfile"],
      cwd: project.root,
    });
    await s.rpc("session.start", { id: shell.id });
    shells.push(shell);
  }
  const tabs = [agent, raw, ...shells].map((session) => ({
    id: randomUUID(),
    kind: session.agentId ? "agent" : "terminal",
    title: session.title,
    subjectId: session.id,
  }));
  await s.rpc("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout: { ...project.layout, tabs, active: tabs[0].id },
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

test("Shift+Enter adds one newline in CLI and composer, keeps drafts on reload and sends only on Enter", async ({
  page,
}) => {
  const input = page.locator(".terminal-surface:visible textarea");
  await input.focus();
  await page.keyboard.type("first line");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("second line");
  await expect
    .poll(
      async () =>
        (await s.rpc("snapshot")).nativeDrafts.find(
          (x: any) => x.id === agent.id,
        )?.text,
    )
    .toBe("first line\nsecond line");
  expect(await readFile(submissions, "utf8").catch(() => "")).toBe("");
  await page.reload();
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
  await input.focus();
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => readFile(submissions, "utf8").catch(() => ""))
    .toContain(JSON.stringify("first line\nsecond line"));
  const composer = page.getByRole("textbox", {
    name: "Message to agent",
    exact: true,
  });
  await composer.fill("composer first");
  await composer.press("Shift+Enter");
  await composer.pressSequentially("composer second");
  await expect(composer).toHaveValue("composer first\ncomposer second");
  await expect(page.locator(".draft-save-state")).toHaveText("Draft saved");
  expect((await s.rpc("snapshot")).deliveries).toHaveLength(0);
  await page.reload();
  await expect(composer).toHaveValue("composer first\ncomposer second");
  await composer.press("Enter");
  await expect
    .poll(async () => (await s.rpc("snapshot")).deliveries.length)
    .toBe(1);
});

test("Shift+Enter reaches an unbracketed terminal as LF, while Enter remains CR", async ({
  page,
}) => {
  await page.getByRole("tab", { name: /Raw terminal/ }).click();
  await page.locator(".terminal-surface:visible textarea").focus();
  await page.keyboard.type("first");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("second");
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => readFile(rawInput, "utf8"))
    .toBe("first\nsecond\r");
});

test("Shift+Enter adds a line in both Windows PowerShell and PowerShell 7 without executing it", async ({
  page,
}) => {
  for (const shell of shells) {
    await page.getByRole("tab", { name: new RegExp(shell.title) }).click();
    const surface = page.locator(".terminal-surface:visible");
    await expect
      .poll(async () =>
        stripVTControlCharacters(
          (await s.rpc("session.output", { id: shell.id })).data,
        ),
      )
      .toContain("PS ");
    await surface.locator("textarea").focus();
    await page.keyboard.type("Write-Output 'NEWLINE_FIRST'");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("Write-Output 'NEWLINE_SECOND'");
    const before = stripVTControlCharacters(
      (await s.rpc("session.output", { id: shell.id })).data,
    );
    expect(before).not.toMatch(/(?:^|\r?\n)NEWLINE_FIRST\r?\n/);
    await page.keyboard.press("Enter");
    await expect
      .poll(async () =>
        stripVTControlCharacters(
          (await s.rpc("session.output", { id: shell.id })).data,
        ),
      )
      .toMatch(/NEWLINE_FIRST\r?\nNEWLINE_SECOND\r?\n/);
  }
});
