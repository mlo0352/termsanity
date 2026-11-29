import { test, expect } from "@playwright/test";
import { toolingService } from "../tooling-helper.mjs";
import { join, resolve } from "node:path";
let s: any, p: any;
const cleanup: (() => Promise<unknown>)[] = [];
test.beforeAll(async () => {
  s = await toolingService(
    { after: (f: any) => cleanup.push(f) },
    "ui-terminal-space",
  );
});
test.afterAll(async () => {
  for (const f of cleanup) await f();
});
test("per-terminal small text and compact controls persist while tools details stay out of the way", async ({
  page,
}) => {
  p = await s.rpc("project.create", { name: "Compact terminals", root: s.dir });
  let disconnected = true;
  let activeSocket: any;
  await page.routeWebSocket(`ws://127.0.0.1:${s.creds.port}/`, (client) => {
    if (disconnected) {
      client.close({ code: 1013, reason: "Fixture interruption" });
      return;
    }
    activeSocket = client;
    client.connectToServer();
  });
  await page.route("**/__bootstrap", (r) => r.fulfill({ json: s.creds }));
  await page.goto("/?project=" + p.id);
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "false",
  );
  await page
    .getByRole("button", { name: "New nested tab", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "AI agent", exact: true }).click();
  await dialog.getByLabel("Provider", { exact: true }).selectOption("generic");
  await dialog
    .getByLabel("Executable path", { exact: true })
    .fill(process.execPath);
  await dialog
    .getByLabel("Arguments", { exact: true })
    .fill(
      '"' +
        resolve("tests/fixtures/interactive-agent.cjs") +
        '" "' +
        join(s.dir, "input.jsonl") +
        '" 500',
    );
  await dialog.getByRole("button", { name: "Add agent", exact: true }).click();
  const view = page.locator(".terminal-view:visible");
  await expect(view.locator(".terminal-stage")).toBeVisible();
  disconnected = false;
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
    { timeout: 15000 },
  );
  const saved = () =>
    s
      .rpc("snapshot")
      .then((v: any) => v.sessions.find((v: any) => v.projectId === p.id));
  await expect.poll(async () => (await saved()).state).toBe("running");
  const pid = (await saved()).pid;
  await view
    .getByRole("button", { name: "Smaller terminal text", exact: true })
    .click();
  await expect.poll(async () => (await saved()).terminalFontSize).toBe(12);
  await view
    .getByRole("button", { name: "Compact terminal", exact: true })
    .click();
  await expect(view).toHaveClass(/compact-terminal/);
  await page.reload();
  await expect(page.locator(".terminal-view:visible")).toHaveClass(
    /compact-terminal/,
  );
  await expect(
    page.getByRole("button", { name: "Reset terminal text size", exact: true }),
  ).toHaveText("12");
  expect((await saved()).pid).toBe(pid);
  await page
    .getByRole("button", { name: "Reset terminal text size", exact: true })
    .click();
  await expect.poll(async () => (await saved()).terminalFontSize).toBeNull();
  const composer = page.getByRole("textbox", {
    name: "Message to agent",
    exact: true,
  });
  await composer.fill("Keep this draft through a disconnect");
  await page
    .locator(".xterm:visible")
    .evaluate((el) => ((window as any).savedTerminalElement = el));
  disconnected = true;
  activeSocket.close({ code: 1013, reason: "Fixture interruption" });
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "false",
  );
  await expect(composer).toHaveValue("Keep this draft through a disconnect");
  await composer.fill("I can still edit while reconnecting");
  await expect(
    page.getByRole("heading", {
      name: "Connecting your workspace",
      exact: true,
    }),
  ).toHaveCount(0);
  disconnected = false;
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
    { timeout: 15000 },
  );
  await expect(composer).toHaveValue("I can still edit while reconnecting");
  expect(
    await page
      .locator(".xterm:visible")
      .evaluate((el) => el === (window as any).savedTerminalElement),
  ).toBe(true);
  expect((await saved()).pid).toBe(pid);
});
