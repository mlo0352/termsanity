import { test, expect } from "@playwright/test";
import { toolingService } from "../tooling-helper.mjs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
let s: any, scratch: any, parent: any, child: any, removable: any, note: string;
const cleanup: (() => Promise<unknown>)[] = [];
test.beforeAll(async () => {
  s = await toolingService(
    { after: (fn: any) => cleanup.push(fn) },
    "ui-workspaces",
  );
  scratch = (await s.rpc("snapshot")).projects.find((p: any) => p.scratch);
  const root = join(
    s.dir,
    "a-project-with-a-long-enough-folder-name-to-truncate",
  );
  await mkdir(root);
  parent = await s.rpc("project.create", { name: "Parent project", root });
  child = await s.rpc("project.create", {
    name: "Child project",
    root,
    parentId: parent.id,
  });
  removable = await s.rpc("project.create", { name: "Delete me", root });
  note = randomUUID();
  const second = randomUUID();
  await s.rpc("layout.save", {
    projectId: scratch.id,
    revision: scratch.revision,
    layout: {
      ...scratch.layout,
      tabs: [
        {
          id: note,
          subjectId: randomUUID(),
          kind: "notes",
          title: "Scratch notes",
        },
        { id: second, kind: "notes", title: "Other notes" },
      ],
      active: note,
    },
  });
});
test.afterAll(async () => {
  for (const fn of cleanup) await fn();
});
test.beforeEach(async ({ page }) => {
  await page.route("**/__bootstrap", (r) => r.fulfill({ json: s.creds }));
  await page.goto("/?project=" + scratch.id);
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
});
test("permanent Scratchpad, compact recovery/folder control, expandable children and repeatable clamped project menus with deletion", async ({
  page,
}) => {
  const sidebar = page.locator(".sidebar");
  await expect(
    sidebar
      .locator(".scratch-home")
      .getByRole("button", { name: "Scratchpad", exact: true }),
  ).toBeVisible();
  await sidebar
    .getByRole("button", { name: "Parent project", exact: true })
    .click();
  await expect(
    sidebar.getByRole("button", { name: "Project details" }),
  ).toBeVisible();
  expect(
    (await sidebar.locator(".recovery-link").boundingBox())!.height,
  ).toBeLessThan(33);
  expect(
    (await sidebar.locator(".project-folder").boundingBox())!.height,
  ).toBeLessThan(28);
  await sidebar
    .getByRole("button", { name: "Collapse Parent project" })
    .click();
  await expect(
    sidebar.getByRole("button", { name: "Child project", exact: true }),
  ).toHaveCount(0);
  await sidebar.getByRole("button", { name: "Expand Parent project" }).click();
  await expect(
    sidebar.getByRole("button", { name: "Child project", exact: true }),
  ).toBeVisible();
  const row = sidebar.locator(`[data-project-id="${removable.id}"]`);
  await row.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Delete me actions" });
  await expect(menu).toBeVisible();
  const prevented = await row.evaluate(
    (el) =>
      !el.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 15,
          clientY: innerHeight - 4,
        }),
      ),
  );
  expect(prevented).toBe(true);
  await expect(menu).toBeVisible();
  const bounds = (await menu.boundingBox())!;
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(940);
  await menu.getByRole("menuitem", { name: "Delete project…" }).click();
  const confirm = page.getByRole("dialog", { name: "Delete Delete me?" });
  await expect(confirm).toContainText("Files on disk");
  await confirm
    .getByRole("button", { name: "Delete project", exact: true })
    .click();
  await expect(row).toHaveCount(0);
  await expect(sidebar.locator(".scratch-home")).toBeVisible();
});
test("Scratchpad has normal splits, and moving an edited notes tab can target a nested project and a new pane", async ({
  page,
}) => {
  const input = page.getByRole("textbox", { name: "Project notes" }).first();
  await input.fill(
    "Scratchpad text must migrate with this tab, including the latest edit.",
  );
  await page
    .getByRole("button", { name: "Add a split pane", exact: true })
    .click();
  await expect(page.locator(".pane-group")).toHaveCount(2);
  await page
    .getByRole("tab", { name: /Scratch notes/ })
    .click({ button: "right" });
  await page
    .getByRole("menu")
    .getByRole("button", { name: "Move tab…" })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Project", { exact: true }).selectOption(child.id);
  await dialog.getByLabel("Pane there").selectOption("");
  await dialog.getByRole("button", { name: "Move tab", exact: true }).click();
  await expect(page.getByRole("tab", { name: /Scratch notes/ })).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Project notes" }).first(),
  ).toHaveValue(
    "Scratchpad text must migrate with this tab, including the latest edit.",
  );
  await expect(page.locator(".project-row.active")).toContainText(
    "Child project",
  );
  await expect(page.locator(".pane-group")).toHaveCount(2);
  await page
    .locator(".scratch-home")
    .getByRole("button", { name: "Scratchpad", exact: true })
    .click();
  await expect(page.getByRole("tab", { name: /Other notes/ })).toBeVisible();
  await expect(page.getByRole("tab", { name: /Scratch notes/ })).toHaveCount(0);
});
test("sub-project creation is available directly from the project actions", async ({
  page,
}) => {
  await page
    .getByRole("button", { name: "Actions for Parent project", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Add sub-project…" }).click();
  await expect(page.getByRole("dialog")).toContainText(
    "Sub-project of Parent project",
  );
  await page.getByLabel("Project name", { exact: true }).fill("New child");
  await page
    .getByRole("button", { name: "Create project", exact: true })
    .click();
  await expect(page.locator(".project-row.active")).toContainText("New child");
  const snap = await s.rpc("snapshot");
  expect(snap.projects.find((p: any) => p.name === "New child").parentId).toBe(
    parent.id,
  );
});
