import { test, expect } from "@playwright/test";
import { toolingService, until } from "../tooling-helper.mjs";
import { join, resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
let s: any, project: any, terminal: any, input: string;
const cleanup: (() => Promise<unknown>)[] = [];
test.beforeAll(async () => {
  s = await toolingService(
    { after: (fn: any) => cleanup.push(fn) },
    "view-modes",
  );
  project = (await s.rpc("snapshot")).projects[0];
  input = join(s.dir, "keys.txt");
  terminal = await s.rpc("session.create", {
    projectId: project.id,
    title: "Mode terminal",
    executable: process.execPath,
    args: [resolve("tests/fixtures/terminal-links.cjs"), input],
    cwd: project.root,
  });
  await s.rpc("session.start", { id: terminal.id });
  await until(async () => {
    terminal = (await s.rpc("snapshot")).sessions.find(
      (v: any) => v.id === terminal.id,
    );
    return terminal.state === "running";
  });
  const first = randomUUID(),
    second = randomUUID(),
    third = randomUUID();
  await s.rpc("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout: {
      id: randomUUID(),
      type: "split",
      direction: "row",
      ratio: 0.65,
      children: [
        {
          id: randomUUID(),
          type: "group",
          tabs: [
            {
              id: first,
              kind: "terminal",
              title: "Mode terminal",
              subjectId: terminal.id,
            },
            { id: second, kind: "notes", title: "Mode notes" },
          ],
          active: first,
        },
        {
          id: randomUUID(),
          type: "group",
          tabs: [{ id: third, kind: "notes", title: "Second pane" }],
          active: third,
        },
      ],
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
test("full screen and focus are independent, keep nested tabs usable, preserve processes and reserve shortcuts only in focus", async ({
  page,
}) => {
  const app = page.locator(".app-shell");
  await page.locator(".xterm-helper-textarea").first().focus();
  await page.keyboard.press("Control+b");
  await until(async () => (await readFile(input, "utf8")).includes("\x02"));
  await page.keyboard.press("F11");
  await expect(app).toHaveAttribute("data-fullscreen", "true");
  await expect(app).toHaveAttribute("data-focus-mode", "false");
  await expect(page.locator(".titlebar")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Mode notes" })).toBeVisible();
  await page.keyboard.press("Shift+F11");
  await expect(app).toHaveAttribute("data-focus-mode", "true");
  await expect(app).toHaveAttribute("data-fullscreen", "true");
  await expect(page.locator(".titlebar")).toBeHidden();
  await expect(page.locator(".sidebar")).toBeHidden();
  await expect(page.locator(".workspace-heading")).toBeHidden();
  await expect(
    page.getByRole("toolbar", { name: "Focus controls" }),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: "Mode notes" })).toBeVisible();
  await page.getByRole("tab", { name: "Mode notes" }).click();
  await page.getByRole("tab", { name: "Mode terminal" }).click();
  await page.locator(".xterm-helper-textarea").first().focus();
  await page.keyboard.press("Control+b");
  await expect(page.getByRole("menubar")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Show focus menu", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Show focus menu", exact: true })
    .click();
  await expect(page.getByRole("menubar")).toBeVisible();
  await page
    .getByRole("button", { name: "Maximize current pane", exact: true })
    .click();
  await expect(page.getByTestId("pane-group")).toHaveCount(1);
  await page.locator(".xterm-helper-textarea").first().focus();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("pane-group")).toHaveCount(1);
  await page
    .getByRole("button", { name: "Restore all panes", exact: true })
    .click();
  await expect(page.getByTestId("pane-group")).toHaveCount(2);
  await page
    .getByRole("button", { name: "Exit full screen", exact: true })
    .click();
  await expect(app).toHaveAttribute("data-fullscreen", "false");
  await expect(app).toHaveAttribute("data-focus-mode", "true");
  await page
    .getByRole("button", { name: "Exit focus mode", exact: true })
    .click();
  await expect(app).toHaveAttribute("data-focus-mode", "false");
  await expect(page.locator(".sidebar")).toBeVisible();
  expect(
    (await s.rpc("snapshot")).sessions.find((v: any) => v.id === terminal.id)
      .pid,
  ).toBe(terminal.pid);
  const keys = await readFile(input, "utf8");
  expect(keys.split("\x02").length - 1).toBe(1);
  expect(keys).not.toMatch(/\x1b\[(?:23|24)(?:;\d+)?~/);
});
test("view menu and command palette expose both modes; focus works in a normal window and preserves sidebar choice", async ({
  page,
}) => {
  await page
    .getByRole("button", { name: "Toggle project sidebar", exact: true })
    .click();
  await page.getByRole("button", { name: "View", exact: true }).click();
  await page
    .getByRole("menu")
    .getByRole("button", { name: /Enter focus mode/ })
    .click();
  await expect(page.locator(".app-shell")).toHaveAttribute(
    "data-focus-mode",
    "true",
  );
  await expect(page.locator(".app-shell")).toHaveAttribute(
    "data-fullscreen",
    "false",
  );
  await page.keyboard.press("Shift+F11");
  await expect(page.locator(".sidebar")).toHaveCount(0);
  await page.keyboard.press("Control+Shift+p");
  const dialog = page.getByRole("dialog", { name: "Command palette" });
  await expect(
    dialog.getByText("Enter full screen", { exact: true }),
  ).toBeVisible();
  await dialog.getByText("Enter focus mode", { exact: true }).click();
  await expect(page.locator(".app-shell")).toHaveAttribute(
    "data-focus-mode",
    "true",
  );
  await page
    .getByRole("button", { name: "Exit focus mode", exact: true })
    .click();
});

test("full-screen errors are visible and do not falsely switch the displayed state", async ({
  page,
}) => {
  await page.evaluate(() => {
    document.documentElement.requestFullscreen = async () => {
      throw new Error("fullscreen fixture failure");
    };
  });
  await page
    .getByRole("button", { name: "Enter full screen", exact: true })
    .click();
  await expect(page.locator(".app-shell")).toHaveAttribute(
    "data-fullscreen",
    "false",
  );
  await expect(
    page.getByText(
      "Could not change full-screen mode: Error: fullscreen fixture failure",
      { exact: true },
    ),
  ).toBeVisible();
});
