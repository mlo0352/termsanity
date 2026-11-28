import { requireGuiIsolation } from "./gui-isolation.mjs";
requireGuiIsolation();
// Windows WebView2/ConPTY validation. Runs against isolated app data, no VM.
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { until, delay } from "./tooling-helper.mjs";
const dir = resolve(".test-data", "native-workspaces-" + randomUUID());
await mkdir(dir, { recursive: true });
const port = await new Promise((r) => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => {
    const p = server.address().port;
    server.close(() => r(p));
  });
});
let app, browser, page;
async function rpc(method, params = {}) {
  const c = JSON.parse(await readFile(join(dir, "service.json"), "utf8"));
  const r = await fetch(`http://127.0.0.1:${c.port}/rpc`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + c.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ method, params }),
  });
  const b = await r.json();
  if (!r.ok) throw new Error(b.error);
  return b.result;
}
try {
  app = spawn(resolve(process.argv[2] || "TermSanity.exe"), [], {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      TERMSANITY_DATA: dir,
      TERMSANITY_ROOT: dir,
      APPDATA: join(dir, "appdata"),
      WEBVIEW2_USER_DATA_FOLDER: join(dir, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port,
    },
  });
  await until(
    async () => (await fetch(`http://127.0.0.1:${port}/json/version`)).ok,
  );
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  page = await until(() =>
    browser
      .contexts()[0]
      ?.pages()
      .find((p) => p.url().includes("tauri.localhost")),
  );
  await page
    .locator('[data-testid="service-connection"][data-connected="true"]')
    .waitFor({ state: "attached" });
  const scratch = (await rpc("snapshot")).projects.find((p) => p.scratch);
  const root = join(dir, "project");
  await mkdir(root);
  const parent = await rpc("project.create", { name: "Native parent", root });
  const child = await rpc("project.create", {
    name: "Native child",
    root,
    parentId: parent.id,
  });
  const destinationPane = (title) => {
    const tab = { id: randomUUID(), kind: "notes", title };
    return { id: randomUUID(), type: "group", tabs: [tab], active: tab.id };
  };
  const destinationPanes = [
    destinationPane("Main notes"),
    destinationPane("Top notes"),
    destinationPane("Bottom notes"),
  ];
  await rpc("layout.save", {
    projectId: child.id,
    revision: child.revision,
    layout: {
      id: randomUUID(),
      type: "split",
      direction: "row",
      ratio: 0.64,
      children: [
        destinationPanes[0],
        {
          id: randomUUID(),
          type: "split",
          direction: "column",
          ratio: 0.4,
          children: [destinationPanes[1], destinationPanes[2]],
        },
      ],
    },
  });
  const remove = await rpc("project.create", { name: "Native remove", root });
  const session = await rpc("session.create", {
    projectId: scratch.id,
    title: "Native scratch shell",
    cwd: scratch.root,
    executable: "cmd.exe",
    args: [],
    recovery: "never",
  });
  const tab = randomUUID();
  await writeFile(join(session.cwd, "work.txt"), "native work must move");
  await rpc("layout.save", {
    projectId: scratch.id,
    revision: scratch.revision,
    layout: {
      ...scratch.layout,
      tabs: [
        {
          id: tab,
          title: session.title,
          kind: "terminal",
          subjectId: session.id,
        },
      ],
      active: tab,
    },
  });
  await rpc("session.start", { id: session.id });
  await page.getByRole("tab", { name: /Native scratch shell/ }).waitFor();
  const sidebar = page.locator(".sidebar");
  await rpc("settings.update", { theme: "dark" });
  await until(() =>
    page.evaluate(() => document.documentElement.dataset.theme === "dark"),
  );
  await sidebar
    .getByRole("button", { name: "Native parent", exact: true })
    .click();
  assert.ok(
    (await sidebar.locator(".recovery-link").boundingBox()).height <= 32,
  );
  const headerHeight =
    (await page.locator(".workspace-heading").boundingBox()).height +
    (await page.locator(".workspace-nav").boundingBox()).height;
  assert.ok(headerHeight <= 68);
  const originalPid = (await rpc("snapshot")).sessions.find(
    (s) => s.id === session.id,
  ).pid;
  await page.screenshot({ path: join(dir, "chrome-expanded.png") });
  await page
    .getByRole("button", { name: "Toggle project sidebar", exact: true })
    .click();
  await sidebar.waitFor({ state: "detached" });
  await page.reload();
  await page
    .locator('[data-testid="service-connection"][data-connected="true"]')
    .waitFor({ state: "attached" });
  assert.equal(await sidebar.count(), 0);
  assert.equal(
    (await rpc("snapshot")).sessions.find((s) => s.id === session.id).pid,
    originalPid,
  );
  await page.screenshot({ path: join(dir, "chrome-collapsed.png") });
  await page
    .getByRole("button", { name: "Toggle project sidebar", exact: true })
    .click();
  await sidebar.waitFor();
  await sidebar.getByRole("button", { name: "Collapse Native parent" }).click();
  assert.equal(
    await sidebar.getByRole("button", { name: /^Native child\b/ }).count(),
    0,
  );
  await sidebar.getByRole("button", { name: "Expand Native parent" }).click();
  const removeRow = sidebar.locator(`[data-project-id="${remove.id}"]`);
  await removeRow.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Native remove actions" });
  await menu.waitFor();
  await removeRow.click({ button: "right", position: { x: 3, y: 3 } });
  await menu.waitFor();
  const deleteAction = menu.getByRole("menuitem", {
    name: "Delete project…",
    exact: true,
  });
  assert.equal(
    await deleteAction.evaluate((el) => getComputedStyle(el).color),
    "rgb(232, 148, 150)",
  );
  await page.screenshot({ path: join(dir, "project-delete-menu.png") });
  await menu.getByRole("menuitem", { name: "Delete project…" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete project", exact: true })
    .click();
  await removeRow.waitFor({ state: "detached" });
  await sidebar
    .locator(".scratch-home")
    .getByRole("button", { name: /^Scratchpad\b/ })
    .click();
  await page
    .getByRole("tab", { name: /Native scratch shell/ })
    .click({ button: "right" });
  await page
    .getByRole("menu")
    .getByRole("button", { name: "Move tab…" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Move tab", exact: true });
  await dialog.getByLabel("Project", { exact: true }).selectOption(child.id);
  await dialog
    .getByRole("group", { name: "Pane selector view", exact: true })
    .getByRole("button", { name: "Layout", exact: true })
    .click();
  const map = dialog.getByRole("group", {
    name: "Destination pane layout",
    exact: true,
  });
  await until(async () => (await map.getByRole("button").count()) === 3);
  const selectedPane = map.locator(
    `[data-pane-id="${destinationPanes[2].id}"]`,
  );
  await selectedPane.click();
  assert.equal(await selectedPane.getAttribute("aria-pressed"), "true");
  await page.screenshot({ path: join(dir, "move-pane-picker.png") });
  await dialog.getByRole("button", { name: "Move tab", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  const snap = await rpc("snapshot"),
    moved = snap.sessions.find((s) => s.id === session.id);
  assert.equal(moved.projectId, child.id);
  assert.equal(moved.state, "running");
  assert.equal(
    await readFile(join(moved.cwd, "work.txt"), "utf8"),
    "native work must move",
  );
  assert.equal(
    await sidebar
      .locator(".project-row.active")
      .innerText()
      .then((x) => x.includes("Native child")),
    true,
  );
  assert.equal(await page.getByTestId("pane-group").count(), 3);
  assert.ok(
    snap.projects
      .find((p) => p.id === child.id)
      .layout.children[1].children[1].tabs.some(
        (t) => t.subjectId === session.id,
      ),
  );
  await page.keyboard.press("F11");
  await until(() =>
    page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke("plugin:window|is_fullscreen", {
        label: "main",
      }),
    ),
  );
  await page.keyboard.press("Shift+F11");
  await page.getByRole("toolbar", { name: "Focus controls" }).waitFor();
  assert.equal(
    await page.getByRole("tab", { name: /Native scratch shell/ }).isVisible(),
    true,
  );
  assert.equal(
    (await rpc("snapshot")).sessions.find((s) => s.id === session.id).pid,
    moved.pid,
  );
  await page
    .getByRole("toolbar", { name: "Focus controls" })
    .getByRole("button", { name: "Open Scratchpad", exact: true })
    .click();
  await until(
    async () =>
      (await page.locator(".focus-project").innerText()) === "Scratchpad",
  );
  await page
    .getByRole("button", { name: "Split pane side by side", exact: true })
    .first()
    .click();
  await until(async () => (await page.getByTestId("pane-group").count()) === 2);
  assert.equal(
    (await rpc("snapshot")).sessions.find((s) => s.id === session.id).pid,
    moved.pid,
  );
  await page.keyboard.press("Shift+F11");
  await page.keyboard.press("F11");
  await page
    .locator(".sidebar")
    .getByRole("button", { name: /^Native child\b/ })
    .click();
  await page.screenshot({ path: join(dir, "workspace.png") });
  await writeFile(
    join(dir, "verification.json"),
    JSON.stringify(
      {
        version: JSON.parse(await readFile(join(dir, "service.json"), "utf8"))
          .version,
        visualPanePicker: true,
        sidebarCollapse: true,
        sidebarChoiceAfterReload: true,
        liveShellRetainedWhenCollapsed: true,
        compactHeaderHeight: headerHeight,
        deleteUsesThemeRed: true,
        exactClickedPane: true,
        nativeSidebar: true,
        repeatedContextMenu: true,
        deletion: true,
        scratchFileMigration: true,
        liveShellRestart: true,
        nativeFullscreen: true,
        focus: true,
        scratchFullscreenSplits: true,
        parentChildNavigation: true,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS: native workspaces, migration, context menus, full screen and focus. " +
      dir,
  );
} catch (e) {
  await page?.screenshot({ path: join(dir, "failure.png") }).catch(() => {});
  console.log("Native workspace evidence: " + dir);
  throw e;
} finally {
  if (app?.exitCode === null) app.kill();
  await browser?.close().catch(() => {});
  try {
    for (const s of (await rpc("snapshot")).sessions)
      await rpc("session.stop", { id: s.id });
    await rpc("service.shutdown");
  } catch {}
  await delay(300);
}
