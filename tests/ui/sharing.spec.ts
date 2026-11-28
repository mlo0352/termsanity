import { test, expect } from "@playwright/test";
import { toolingService } from "../tooling-helper.mjs";
import { join } from "node:path";
let s: any, project: any;
const cleanup: (() => Promise<unknown>)[] = [];
test.beforeAll(async () => {
  s = await toolingService(
    { after: (fn: any) => cleanup.push(fn) },
    "ui-sharing",
  );
  project = (await s.rpc("snapshot")).projects[0];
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
test("setup shows real checks and copies an allowlisted support summary; compact dialogs remain usable", async ({
  page,
}) => {
  await page.evaluate(() => {
    (window as any).__copies = [];
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text: string) => (window as any).__copies.push(text),
      },
      configurable: true,
    });
  });
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page
    .getByRole("menu")
    .getByRole("button", { name: /Setup & checks/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Setup & checks" });
  await expect(
    dialog.getByText("Ready for terminals", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByText("Included in the app", { exact: true }),
  ).toBeVisible();
  await expect(dialog.getByText("Agent CLIs", { exact: true })).toBeVisible();
  await dialog
    .getByRole("button", { name: "Copy support summary", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__copies.length))
    .toBe(1);
  const report = await page.evaluate(() =>
    JSON.parse((window as any).__copies[0]),
  );
  expect(report.format).toBe("termsanity.support-summary");
  expect(JSON.stringify(report)).not.toContain(project.root);
  await expect(
    dialog.getByRole("button", {
      name: /Install Codex for TermSanity|Check Codex updates/,
    }),
  ).toBeEnabled();
  await page.setViewportSize({ width: 820, height: 620 });
  const box = await dialog.boundingBox();
  expect(box!.width).toBeLessThan(800);
  expect(box!.height).toBeLessThan(600);
  await dialog.getByRole("button", { name: "Recheck", exact: true }).click();
  await expect(
    dialog.getByText("Ready for terminals", { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: join(s.dir, "setup-compact.png") });
  await dialog.getByRole("button", { name: "Close Setup & checks" }).click();
  await expect(dialog).toHaveCount(0);
});
test("templates preview, require a folder, import stopped tools, and export without local data", async ({
  page,
}) => {
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page
    .getByRole("menu")
    .getByRole("button", { name: /Workspace templates/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Workspace templates" });
  await dialog
    .getByRole("button", { name: "Agent workbench", exact: true })
    .click();
  await expect(
    dialog.getByRole("img", { name: "Template layout preview" }),
  ).toBeVisible();
  await expect(dialog.getByText("2 panes · 5 tabs · 2 agents")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Create workspace", exact: true }),
  ).toBeDisabled();
  await dialog
    .getByLabel("Template working folder", { exact: true })
    .fill(s.dir);
  await dialog
    .getByLabel("Template workspace name", { exact: true })
    .fill("Shared workbench fixture");
  await page.screenshot({ path: join(s.dir, "templates-preview.png") });
  await dialog
    .getByRole("button", { name: "Create workspace", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("pane-group")).toHaveCount(2);
  const snap = await s.rpc("snapshot"),
    p = snap.projects.find((p: any) => p.name === "Shared workbench fixture");
  expect(p).toBeTruthy();
  expect(
    snap.sessions
      .filter((x: any) => x.projectId === p.id)
      .every((x: any) => x.state === "stopped"),
  ).toBe(true);
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page
    .getByRole("menu")
    .getByRole("button", { name: /Workspace templates/ })
    .click();
  await dialog.getByRole("tab", { name: "Share this workspace" }).click();
  await expect(
    dialog.getByRole("checkbox", { name: /Include tab names/ }),
  ).not.toBeChecked();
  await dialog.getByRole("button", { name: "Prepare template" }).click();
  const json = await dialog.getByLabel("Shared template JSON").inputValue();
  expect(json).not.toContain(s.dir);
  expect(json).not.toContain(p.id);
  expect(json).not.toContain("Shared workbench fixture");
  expect(JSON.parse(json).layout.type).toBe("split");
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Save template…" }).click();
  expect((await download).suggestedFilename()).toBe(
    "termsanity-workspace.json",
  );
});
test("invalid templates show an actionable error and cannot create a workspace", async ({
  page,
}) => {
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page
    .getByRole("menu")
    .getByRole("button", { name: /Workspace templates/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Workspace templates" });
  await dialog.getByText("Template JSON", { exact: true }).click();
  await dialog
    .getByLabel("Template JSON", { exact: true })
    .fill(
      '{"format":"termsanity.workspace-template","version":1,"name":"bad","layout":{"type":"group","tabs":[{"kind":"terminal","command":"bad"}],"active":0}}',
    );
  await dialog.getByRole("button", { name: "Review template" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Commands, paths and permissions cannot be imported",
  );
  await expect(
    dialog.getByRole("button", { name: "Create workspace", exact: true }),
  ).toHaveCount(0);
});
