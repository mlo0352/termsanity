import { test, expect } from "@playwright/test";
import { toolingService } from "../tooling-helper.mjs";
import { randomUUID } from "node:crypto";
let s: any, source: any, target: any, empty: any, tab: any, panes: any[];
const cleanup: (() => Promise<unknown>)[] = [];
const pane = (title: string) => {
  const tab = { id: randomUUID(), kind: "notes", title };
  return { id: randomUUID(), type: "group", tabs: [tab], active: tab.id };
};
const split = (direction: string, ratio: number, a: any, b: any) => ({
  id: randomUUID(),
  type: "split",
  direction,
  ratio,
  children: [a, b],
});
test.beforeAll(async () => {
  s = await toolingService(
    { after: (fn: any) => cleanup.push(fn) },
    "ui-move-pane",
  );
});
async function createWorkspace() {
  const root = (await s.rpc("snapshot")).projects[0].root;
  const suffix = randomUUID().slice(0, 6);
  source = await s.rpc("project.create", {
    name: "Move source " + suffix,
    root,
  });
  target = await s.rpc("project.create", {
    name: "Uneven destination " + suffix,
    root,
  });
  empty = await s.rpc("project.create", {
    name: "Empty destination " + suffix,
    root,
  });
  const from = pane("Move this note");
  tab = from.tabs[0];
  await s.rpc("layout.save", {
    projectId: source.id,
    revision: source.revision,
    layout: from,
  });
  panes = [
    pane("Main editor"),
    pane("Top log"),
    pane("Lower left"),
    pane("Lower right"),
  ];
  const second = {
    id: randomUUID(),
    kind: "notes",
    title: "Other lower-right tab",
  };
  panes[3].tabs.push(second);
  await s.rpc("layout.save", {
    projectId: target.id,
    revision: target.revision,
    layout: split(
      "row",
      0.62,
      panes[0],
      split("column", 0.3, panes[1], split("row", 0.4, panes[2], panes[3])),
    ),
  });
}
test.afterAll(async () => {
  for (const fn of cleanup) await fn();
});
test.beforeEach(async ({ page }) => {
  await createWorkspace();
  await page.route("**/__bootstrap", (r) => r.fulfill({ json: s.creds }));
  await page.goto("/?project=" + source.id);
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
});
async function openMove(page: any, title = "Move this note") {
  await page
    .getByRole("tab", { name: new RegExp("^" + title) })
    .click({ button: "right" });
  await page
    .getByRole("menu")
    .getByRole("button", { name: "Move tab…" })
    .click();
  return page.getByRole("dialog", { name: "Move tab", exact: true });
}
test("layout view mirrors uneven nested splits, stays in sync with List, remembers its view and moves into the clicked pane", async ({
  page,
}) => {
  const dialog = await openMove(page);
  await dialog.getByLabel("Project", { exact: true }).selectOption(target.id);
  const toggle = dialog.getByRole("group", {
    name: "Pane selector view",
    exact: true,
  });
  await expect(
    toggle.getByRole("button", { name: "List", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await toggle.getByRole("button", { name: "Layout", exact: true }).click();
  const map = dialog.getByRole("group", {
    name: "Destination pane layout",
    exact: true,
  });
  await expect(map.getByRole("button")).toHaveCount(4);
  const tiles = panes.map((p) => map.locator(`[data-pane-id="${p.id}"]`));
  const [a, b, c, d] = await Promise.all(tiles.map((t) => t.boundingBox()));
  expect(Math.abs(a!.y - b!.y)).toBeLessThan(2);
  expect(a!.width / (a!.width + b!.width + 5)).toBeCloseTo(0.62, 1);
  expect(b!.height / a!.height).toBeCloseTo(0.3, 1);
  expect(c!.y).toBeGreaterThan(b!.y + b!.height);
  expect(d!.x).toBeGreaterThan(c!.x + c!.width);
  expect(c!.y).toBeCloseTo(d!.y, 0);
  await tiles[3].click();
  await expect(tiles[3]).toHaveAttribute("aria-pressed", "true");
  await expect(tiles[3]).toContainText("Lower right");
  await expect(tiles[3]).toContainText("2 tabs");
  await toggle.getByRole("button", { name: "List", exact: true }).click();
  await expect(dialog.getByLabel("Pane there")).toHaveValue(panes[3].id);
  await dialog.getByLabel("Tab position", { exact: true }).selectOption("1");
  await toggle.getByRole("button", { name: "Layout", exact: true }).click();
  await expect(tiles[3]).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByLabel("Tab position", { exact: true })).toHaveValue(
    "1",
  );
  // A different project's empty pane is selectable; returning resets the target
  // instead of retaining another project's group ID or tab index.
  await dialog.getByLabel("Project", { exact: true }).selectOption(empty.id);
  await expect(map.getByRole("button")).toHaveCount(1);
  await expect(map.getByRole("button")).toContainText("Empty pane");
  await expect(map.getByRole("button")).toHaveAttribute("aria-pressed", "true");
  await dialog.getByLabel("Project", { exact: true }).selectOption(target.id);
  await expect(dialog.getByLabel("Tab position", { exact: true })).toHaveValue(
    "end",
  );
  await tiles[3].click();
  await dialog.getByRole("button", { name: "Move tab", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const dest = page
    .getByTestId("pane-group")
    .filter({ has: page.getByRole("tab", { name: /^Lower right/ }) });
  await expect(
    dest.getByRole("tab", { name: /^Move this note/ }),
  ).toBeVisible();
  const snap = await s.rpc("snapshot");
  const layout = snap.projects.find((p: any) => p.id === target.id).layout;
  expect(
    layout.children[1].children[1].children[1].tabs.map((t: any) => t.id),
  ).toEqual([...panes[3].tabs.map((t: any) => t.id), tab.id]);
  await page.reload();
  await page
    .locator(`[data-project-id="${target.id}"] .project-select`)
    .click();
  await openMove(page);
  await expect(
    page.getByRole("group", { name: "Destination pane layout", exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("group", { name: "Pane selector view", exact: true })
      .getByRole("button", { name: "Layout", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});
test("pane tiles work with the keyboard and the visual new-pane option keeps compact dialogs usable", async ({
  page,
}) => {
  const before = await s.rpc("snapshot");
  await s.rpc("tab.move", {
    from: source.id,
    to: target.id,
    tabId: tab.id,
    groupId: panes[3].id,
    fromRevision: before.projects.find((p: any) => p.id === source.id).revision,
    toRevision: before.projects.find((p: any) => p.id === target.id).revision,
  });
  await page.goto("/?project=" + target.id);
  const dialog = await openMove(page);
  await dialog
    .getByRole("group", { name: "Pane selector view", exact: true })
    .getByRole("button", { name: "Layout", exact: true })
    .click();
  const map = dialog.getByRole("group", {
    name: "Destination pane layout",
    exact: true,
  });
  const current = map.getByRole("button", { name: /current pane/ });
  await expect(current).toContainText("Current");
  const first = map.locator(`[data-pane-id="${panes[0].id}"]`);
  await first.focus();
  await page.keyboard.press("Space");
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "New pane…", exact: true }).click();
  await expect(map.locator('[aria-pressed="true"]')).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "New pane…", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await dialog.getByLabel("New pane direction").selectOption("column");
  await page.setViewportSize({ width: 600, height: 560 });
  const move = dialog.getByRole("button", { name: "Move tab", exact: true });
  await expect(move).toBeInViewport();
  const bounds = (await map.boundingBox())!;
  expect(bounds.width).toBeGreaterThan(100);
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(600);
  await move.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("pane-group")).toHaveCount(5);
  const snap = await s.rpc("snapshot");
  const layout = snap.projects.find((p: any) => p.id === target.id).layout;
  const last = layout.children[1].children[1].children[1];
  expect(last.type).toBe("split");
  expect(last.direction).toBe("column");
  expect(last.children[1].tabs.map((t: any) => t.id)).toContain(tab.id);
});
