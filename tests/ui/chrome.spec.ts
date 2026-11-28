import { test, expect } from "@playwright/test";
import { toolingService, until } from "../tooling-helper.mjs";
import { randomUUID } from "node:crypto";
let s: any, project: any, session: any;
const cleanup: (() => Promise<unknown>)[] = [];
test.beforeAll(async () => {
  s = await toolingService(
    { after: (fn: any) => cleanup.push(fn) },
    "ui-chrome",
  );
  project = await s.rpc("project.create", {
    name: "Compact workspace with a long project name",
    root: s.dir,
  });
  session = await s.rpc("session.create", {
    projectId: project.id,
    title: "Chrome terminal",
    cwd: s.dir,
    executable: process.execPath,
    args: [
      "-e",
      "process.stdout.write('A live terminal\\n');setInterval(()=>{},1000)",
    ],
  });
  await s.rpc("session.start", { id: session.id });
  session = await until(async () => {
    const x = (await s.rpc("snapshot")).sessions.find(
      (x: any) => x.id === session.id,
    );
    return x?.state === "running" && x.pid && x;
  });
  const tab = randomUUID(),
    note = randomUUID();
  await s.rpc("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout: {
      ...project.layout,
      tabs: [
        {
          id: tab,
          kind: "terminal",
          title: "Chrome terminal",
          subjectId: session.id,
        },
        { id: note, kind: "notes", title: "Chrome notes" },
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
test("one sidebar toggle remembers the choice, reopens from header/menu/palette and preserves live work through focus mode", async ({
  page,
}) => {
  const sidebar = page.locator(".sidebar"),
    toggle = page.getByRole("button", {
      name: "Toggle project sidebar",
      exact: true,
    });
  const oldWidth = (await page.locator("main").boundingBox())!.width;
  await toggle.click();
  await expect(sidebar).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toHaveAttribute("title", "Show project sidebar");
  await expect(toggle).toBeFocused();
  await expect(
    page.getByRole("navigation", { name: "Main navigation" }),
  ).toBeVisible();
  expect(
    (await page.locator("main").boundingBox())!.width - oldWidth,
  ).toBeGreaterThan(170);
  await page.reload();
  await expect(
    page.getByRole("tab", { name: /^Chrome terminal/ }),
  ).toBeVisible();
  await expect(sidebar).toHaveCount(0);
  await page.getByRole("button", { name: "View", exact: true }).click();
  await page
    .getByRole("menu")
    .getByRole("button", { name: "Show project sidebar", exact: true })
    .click();
  await expect(sidebar).toBeVisible();
  await toggle.click();
  await page.keyboard.press("Control+Shift+p");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette
    .getByRole("textbox", { name: "Search commands" })
    .fill("Show project sidebar");
  await palette
    .getByRole("button", { name: "Show project sidebar", exact: true })
    .click();
  await expect(sidebar).toBeVisible();
  await page.keyboard.press("Shift+F11");
  await expect(sidebar).toBeHidden();
  await page.keyboard.press("Shift+F11");
  await expect(sidebar).toBeVisible();
  await toggle.click();
  await page.keyboard.press("Shift+F11");
  await page.keyboard.press("Shift+F11");
  await expect(sidebar).toHaveCount(0);
  await expect(page.getByRole("tab", { name: /^Chrome notes/ })).toBeVisible();
  expect(
    (await s.rpc("snapshot")).sessions.find((x: any) => x.id === session.id)
      .pid,
  ).toBe(session.pid);
});
test("compact header uses less vertical space and keeps actions reachable at narrow widths", async ({
  page,
}) => {
  const heading = page.locator(".workspace-heading"),
    nav = page.locator(".workspace-nav");
  expect(
    (await heading.boundingBox())!.height + (await nav.boundingBox())!.height,
  ).toBeLessThanOrEqual(68);
  await page.setViewportSize({ width: 820, height: 620 });
  const bounds = (await heading.boundingBox())!;
  for (const button of await heading.getByRole("button").all()) {
    await expect(button).toBeInViewport();
    const rect = (await button.boundingBox())!;
    expect(rect.x).toBeGreaterThanOrEqual(bounds.x);
    expect(rect.x + rect.width).toBeLessThanOrEqual(820);
  }
  await expect(heading.getByRole("heading")).toHaveAttribute(
    "title",
    project.name,
  );
  await heading.getByRole("button", { name: "Layout", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "Arrange workspace" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Close layout dialog", exact: true })
    .click();
  await heading.getByRole("button", { name: "YAML", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "Workspace YAML" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await heading.getByRole("button", { name: /^New tab/ }).click();
  await expect(
    page.getByRole("dialog", { name: "Add to this pane" }),
  ).toBeVisible();
  expect(
    (await s.rpc("snapshot")).sessions.find((x: any) => x.id === session.id)
      .pid,
  ).toBe(session.pid);
});

test("project deletion uses the theme's red for text, icon, hover and confirmation", async ({
  page,
}) => {
  await s.rpc("settings.update", { theme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page
    .locator(`[data-project-id="${project.id}"]`)
    .click({ button: "right" });
  const menu = page.getByRole("menu", { name: project.name + " actions" });
  const remove = menu.getByRole("menuitem", {
    name: "Delete project…",
    exact: true,
  });
  await expect(remove).toHaveCSS("color", "rgb(232, 148, 150)");
  await expect(remove.locator("svg")).toHaveCSS("color", "rgb(232, 148, 150)");
  await remove.hover();
  await expect(remove).toHaveCSS("color", "rgb(232, 148, 150)");
  await s.rpc("settings.update", { theme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(remove).toHaveCSS("color", "rgb(184, 74, 85)");
  await expect(remove.locator("svg")).toHaveCSS("color", "rgb(184, 74, 85)");
  await remove.click();
  const confirm = page.getByRole("dialog", { name: `Delete ${project.name}?` });
  await expect(
    confirm.getByRole("button", { name: "Delete project", exact: true }),
  ).toHaveCSS("color", "rgb(184, 74, 85)");
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(
    (await s.rpc("snapshot")).sessions.find((x: any) => x.id === session.id)
      .pid,
  ).toBe(session.pid);
});
