import { test, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { mkdir, readFile, open, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
let creds: { port: number; token: string };
let supervisor: ReturnType<typeof spawn>;
let testDir: string;
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function call(method: string, params: any = {}) {
  const r = await fetch(`http://127.0.0.1:${creds.port}/rpc`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${creds.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ method, params }),
  });
  return ((await r.json()) as any).result;
}
test.beforeAll(async () => {
  const dir = resolve(".test-data", "ui-" + randomUUID());
  testDir = dir;
  await mkdir(dir, { recursive: true });
  const log = await open(join(dir, "test.log"), "a");
  supervisor = spawn(
    process.execPath,
    ["runtime/service.cjs", "--supervisor", "--data", dir],
    {
      windowsHide: true,
      env: { ...process.env, TERMSANITY_ROOT: process.cwd() },
      stdio: ["ignore", log.fd, log.fd],
    },
  );
  await log.close();
  for (let i = 0; i < 150; i++) {
    try {
      creds = JSON.parse(await readFile(join(dir, "service.json"), "utf8"));
      if (await call("snapshot")) return;
    } catch {}
    await delay(100);
  }
  throw new Error("Test service did not start");
});
test.afterAll(async () => {
  try {
    const s = await call("snapshot");
    for (const session of s.sessions)
      await call("session.stop", { id: session.id });
    await call("service.shutdown");
  } finally {
    await delay(500);
    supervisor?.kill();
  }
});
test.beforeEach(async ({ page }) => {
  await page.route("**/__bootstrap", (r) => r.fulfill({ json: creds }));
});

test("nested tabs, splits, handoffs, search, and layout restore", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
  await expect(page.getByTestId("pane-group")).toHaveCount(1);
  await expect(page.locator(".brand-mark")).toHaveJSProperty("complete", true);
  await expect(page.locator(".brand-mark")).toHaveJSProperty(
    "naturalWidth",
    256,
  );
  expect((await call("snapshot")).agents).toHaveLength(0);
  await expect(page.locator(".statusbar")).toContainText("0 running terminals");
  await expect(page.locator(".statusbar")).not.toContainText(
    /agents|LOCAL|OFFLINE|ConPTY/,
  );
  await expect(page.locator(".titlebar")).not.toContainText(
    /LOCAL|Service connected/,
  );
  await page.getByRole("button", { name: "Layout", exact: true }).click();
  await page.getByRole("button", { name: "2 × 2 grid", exact: true }).click();
  await expect(page.getByTestId("pane-group")).toHaveCount(4);
  await page
    .getByTestId("pane-group")
    .nth(1)
    .getByRole("button", { name: "Planning chat", exact: true })
    .click();
  await page
    .getByTestId("pane-group")
    .nth(2)
    .getByRole("button", { name: "Log viewer", exact: true })
    .click();
  for (const name of [
    "Architect",
    "Builder",
    "Reviewer",
    "Tests",
    "Explorer",
  ]) {
    const target = page.getByTestId("pane-group").nth(3);
    if (name === "Architect")
      await target
        .getByRole("button", { name: "AI agent", exact: true })
        .click();
    else await target.getByRole("button", { name: "New nested tab" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Tab name", { exact: true }).fill(name);
    await dialog
      .getByLabel("Interface", { exact: true })
      .selectOption("app-server");
    await dialog
      .getByRole("button", { name: "Add agent", exact: true })
      .click();
  }
  const agents = page
    .getByTestId("pane-group")
    .filter({ has: page.getByText("AI agents", { exact: true }) });
  await expect(agents.getByRole("tab")).toHaveCount(5);
  await agents.getByRole("tab", { name: /Reviewer/ }).click();
  await expect(agents.getByRole("tab", { name: /Reviewer/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await agents.getByRole("tab", { name: /Reviewer/ }).dblclick();
  await page.getByRole("dialog").getByRole("textbox").fill("Code review");
  await page.getByRole("button", { name: "Save title" }).click();
  await expect(agents.getByRole("tab", { name: /Code review/ })).toBeVisible();
  const plan = page.getByRole("textbox", { name: "Planning note" });
  await plan.fill(
    "ui-acceptance-marker: check that nested tabs remain inside a single pane.",
  );
  await page.getByRole("button", { name: "Save note", exact: true }).click();
  await expect(
    page.getByText(
      "ui-acceptance-marker: check that nested tabs remain inside a single pane.",
      { exact: true },
    ),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Send as task", exact: true })
    .last()
    .click();
  await page
    .getByRole("dialog")
    .getByLabel("Architect", { exact: false })
    .check();
  await page.getByRole("button", { name: "Queue 1 task" }).click();
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Tasks", exact: true })
    .click();
  await expect(
    page.getByText(
      "ui-acceptance-marker: check that nested tabs remain inside a single pane.",
      { exact: true },
    ),
  ).toBeVisible();
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Search activity" })
    .click();
  await page
    .getByRole("textbox", { name: "Search activity", exact: true })
    .fill("ui-acceptance-marker");
  await expect(page.locator(".event-row")).toHaveCount(2);
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Workspace", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Split pane side by side" })
    .last()
    .click();
  await expect(page.getByTestId("pane-group")).toHaveCount(5);
  await page.waitForTimeout(400);
  await page.reload();
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
  await expect(page.getByTestId("pane-group")).toHaveCount(5);
  await expect(page.getByRole("tab", { name: /Code review/ })).toBeVisible();
  await page.screenshot({ path: "test-results/workspace.png" });
  expect(errors).toEqual([]);
});
test("drag tabs, resize splits, follow a file, and edit the graph", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
  const logs = page.getByTestId("pane-group").filter({
    has: page.getByRole("tab", { name: "Log viewer", exact: false }),
  });
  const review = page.getByRole("tab", { name: /Code review/ });
  await review.dragTo(logs.locator(".pane-header"));
  await expect(logs.getByRole("tab", { name: /Code review/ })).toBeVisible();
  await logs.getByRole("tab", { name: /Log viewer/ }).click();
  const file = join(testDir, "sample.log");
  await writeFile(file, "INFO first line\nERROR example-failure\n");
  await logs.getByRole("textbox", { name: "Log file path" }).fill(file);
  await logs.getByRole("button", { name: "Open", exact: true }).click();
  await expect(logs.locator(".log-output")).toContainText("example-failure");
  await writeFile(file, "WARN appended-line\n", { flag: "a" });
  await expect(logs.locator(".log-output")).toContainText("appended-line");
  await logs.getByRole("textbox", { name: "Filter log lines" }).fill("ERROR");
  await expect(logs.locator(".log-output>div")).toHaveCount(1);
  const divider = page.getByRole("separator").first();
  await divider.focus();
  await divider.press("ArrowDown");
  await page.waitForTimeout(200);
  // The default project now starts empty, so give its pane a shell: the graph
  // should show both agent endpoints and plain terminal endpoints.
  await page
    .getByTestId("pane-group")
    .first()
    .getByRole("button", { name: "New nested tab" })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Add tab", exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Connections" })
    .click();
  await expect(page.locator(".react-flow__node")).toHaveCount(6);
  const architect = page
    .locator(".react-flow__node")
    .filter({ hasText: "Architect" });
  const builder = page
    .locator(".react-flow__node")
    .filter({ hasText: "Builder" });
  const sourceHandle = architect.locator(".react-flow__handle.source");
  const targetHandle = builder.locator(".react-flow__handle.target");
  // React Flow supports click-to-connect. Reacquire each handle through its
  // locator instead of releasing a drag at a potentially stale coordinate.
  await sourceHandle.click();
  await targetHandle.click();
  await expect(
    page.getByRole("button", { name: "Grant connection" }),
  ).toBeVisible();
  const permissions = page.getByRole("region", {
    name: "Connection permissions",
  });
  await expect(
    permissions.getByRole("checkbox", { name: "Observe", exact: true }),
  ).toBeChecked();
  await expect(
    permissions.getByRole("checkbox", { name: "Message", exact: true }),
  ).toBeChecked();
  await expect(
    permissions.getByRole("checkbox", { name: "Delegate", exact: true }),
  ).toBeEnabled();
  await expect(
    permissions.getByRole("checkbox", { name: /Control/i }),
  ).toHaveCount(0);
  await expect(permissions).toContainText(
    "Send a prompt and receive its reply",
  );
  await page.getByRole("button", { name: "Grant connection" }).click();
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  await page.keyboard.press("Control+Shift+P");
  await page.getByRole("textbox", { name: "Search commands" }).fill("Recovery");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Recovery center" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Recovery center" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Done", exact: true }).click();
});
test("minimal new projects, irregular layouts, custom grids and named restore", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
  await page.getByRole("button", { name: "New project", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Project name", exact: true })
    .fill("Layout laboratory");
  await page
    .getByRole("button", { name: "Create project", exact: true })
    .click();
  // A new project is empty, so creating it asks for the first tool.
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Add tab", exact: true })
    .click();
  await expect(page.locator(".workspace-heading h1")).toHaveText(
    "Layout laboratory",
  );
  await expect(page.getByTestId("pane-group")).toHaveCount(1);
  const data = await call("snapshot");
  const project = data.projects.find(
    (p: any) => p.name === "Layout laboratory",
  );
  expect(
    data.agents.filter((a: any) => a.projectId === project.id),
  ).toHaveLength(0);
  await page.getByRole("button", { name: "Layout", exact: true }).click();
  await page.getByRole("button", { name: "Main + stack", exact: true }).click();
  await expect(page.getByTestId("pane-group")).toHaveCount(3);
  await page
    .getByTestId("pane-group")
    .nth(1)
    .getByRole("button", { name: "Notes", exact: true })
    .click();
  await page
    .getByTestId("pane-group")
    .nth(2)
    .getByRole("button", { name: "Planning chat", exact: true })
    .click();
  // Dragging replaced the Pane menu's "Move active tab to" entries. The tab's
  // accessible name also carries its activity label and close button.
  await page
    .getByRole("tab", { name: /^PowerShell/ })
    .dragTo(page.getByTestId("pane-group").nth(1).locator(".pane-header"));
  await expect(
    page.getByTestId("pane-group").nth(1).getByRole("tab"),
  ).toHaveCount(2);
  await page.getByRole("button", { name: "Layout", exact: true }).click();
  await page.getByRole("textbox", { name: "Layout name" }).fill("Focus set");
  await page.getByRole("button", { name: "Save layout", exact: true }).click();
  await expect(page.locator(".saved-layout-list")).toContainText("Focus set");
  await page.getByRole("spinbutton", { name: "Grid rows" }).fill("2");
  await page.getByRole("spinbutton", { name: "Grid columns" }).fill("3");
  await page.getByRole("button", { name: "Apply grid", exact: true }).click();
  await expect(page.getByTestId("pane-group")).toHaveCount(6);
  await page
    .getByRole("button", { name: "Split pane top and bottom", exact: true })
    .last()
    .click();
  await expect(page.getByTestId("pane-group")).toHaveCount(7);
  await page.getByRole("button", { name: "Layout", exact: true }).click();
  await page.getByRole("button", { name: "Single pane", exact: true }).click();
  await expect(page.getByTestId("pane-group")).toHaveCount(1);
  await expect(page.getByRole("tab")).toHaveCount(3);
  await page
    .getByRole("button", { name: "New nested tab", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Activity log", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Add tab", exact: true })
    .click();
  await expect(page.getByRole("tab")).toHaveCount(4);
  await page.getByRole("button", { name: "Layout", exact: true }).click();
  await page
    .locator(".saved-layout-list>div")
    .filter({ hasText: "Focus set" })
    .getByRole("button", { name: "Restore", exact: true })
    .click();
  await expect(page.getByTestId("pane-group")).toHaveCount(3);
  await expect(page.getByRole("tab")).toHaveCount(4);
  await page.reload();
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
  await expect(page.getByTestId("pane-group")).toHaveCount(3);
  await expect(page.getByRole("tab")).toHaveCount(4);
});

test("project CLI default, instance override, actual message delivery, and same-process mode switching", async ({
  page,
}) => {
  const project = await call("project.create", {
    name: "CLI modes",
    root: process.cwd(),
  });
  await page.addInitScript(
    (id) => localStorage.setItem("termsanity.project", id),
    project.id,
  );
  await page.goto("/");
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page
    .getByRole("checkbox", {
      name: "Automatic CLI delivery by default",
      exact: true,
    })
    .check();
  await expect
    .poll(
      async () =>
        (await call("snapshot")).projects.find((p: any) => p.id === project.id)
          .cliAutomationDefault,
    )
    .toBe(true);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page
    .getByRole("button", { name: "New nested tab", exact: true })
    .click();
  let dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "AI agent", exact: true }).click();
  await expect(
    dialog.getByRole("checkbox", {
      name: "Automatic CLI delivery",
      exact: false,
    }),
  ).toBeChecked();
  await dialog.getByLabel("Tab name", { exact: true }).fill("Receiving CLI");
  await dialog.getByLabel("Provider", { exact: true }).selectOption("generic");
  await dialog
    .getByLabel("Executable path", { exact: true })
    .fill(process.execPath);
  await dialog
    .getByLabel("Arguments (JSON array)", { exact: true })
    .fill(
      JSON.stringify([
        resolve("tests/fixtures/interactive-agent.cjs"),
        join(testDir, "ui-submissions.jsonl"),
        "700",
      ]),
    );
  await dialog
    .getByRole("checkbox", { name: "Automatic CLI delivery", exact: false })
    .uncheck();
  await dialog.getByRole("button", { name: "Add agent", exact: true }).click();
  const toggle = page.getByRole("switch", {
    name: "Automatic CLI delivery",
    exact: true,
  });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(page.locator(".agent-ownership .cli-state")).toHaveText("Idle");
  const before = (await call("snapshot")).sessions.find(
    (s: any) => s.title === "Receiving CLI",
  );
  await page
    .getByRole("textbox", { name: "Message to agent", exact: true })
    .fill("Draft before reload");
  await expect(page.locator(".draft-save-state")).toHaveText("Draft saved");
  await page.reload();
  await expect(
    page.getByRole("textbox", { name: "Message to agent", exact: true }),
  ).toHaveValue("Draft before reload");
  await page
    .getByRole("textbox", { name: "Message to agent", exact: true })
    .fill("Message from the UI");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.locator(".delivery-list>summary")).toContainText(
    "1 queued",
  );
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(page.locator(".delivery-list>summary")).toContainText(
    "Answered",
  );
  await page.locator(".delivery-list>summary").click();
  await page.getByText("Agent response", { exact: true }).click();
  await expect(page.locator(".delivery-item")).toContainText("ACK:");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  expect(
    (await call("snapshot")).sessions.find((s: any) => s.id === before.id).pid,
  ).toBe(before.pid);
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(
    page.getByRole("checkbox", {
      name: "Automatic CLI delivery by default",
      exact: true,
    }),
  ).toBeChecked();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.screenshot({ path: "test-results/cli-modes.png" });
});

test("embedded CLI activity, native Tab protection, and scheduled agent labels", async ({
  page,
}) => {
  const project = await call("project.create", {
    name: "Pending input",
    root: process.cwd(),
  });
  const session = await call("session.create", {
    projectId: project.id,
    title: "Shell with Codex",
    executable: process.execPath,
    args: [
      resolve("tests/fixtures/pending-cli.cjs"),
      join(testDir, "ui-pending.jsonl"),
    ],
    cwd: project.root,
  });
  const tab = {
    id: randomUUID(),
    kind: "terminal",
    title: session.title,
    subjectId: session.id,
  };
  await call("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout: { ...project.layout, tabs: [tab], active: tab.id },
  });
  await call("session.start", { id: session.id });
  await page.addInitScript(
    (id) => localStorage.setItem("termsanity.project", id),
    project.id,
  );
  await page.goto("/");
  const sidebar = page.locator(".session-list");
  await expect(
    sidebar.getByRole("button", { name: /Codex · Shell with Codex Idle/ }),
  ).toBeVisible();
  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("Start working");
  await page.keyboard.press("Enter");
  await expect(
    sidebar.getByRole("button", { name: /Codex · Shell with Codex Working/ }),
  ).toBeVisible();
  await page.keyboard.type("Follow-up saved with Tab");
  await page.keyboard.press("Tab");
  await expect(page.locator(".input-recovery>summary")).toContainText(
    "1 queued",
  );
  await page.locator(".input-recovery>summary").click();
  await expect(page.locator(".input-recovery")).toContainText(
    "Follow-up saved with Tab",
  );
  await page.reload();
  await expect(page.locator(".input-recovery>summary")).toContainText(
    "1 queued",
  );
  const planned = await call("session.create", {
    projectId: project.id,
    title: "Planned worker",
    provider: "codex",
    executable: "powershell.exe",
    args: [],
    cwd: project.root,
  });
  await call("task.create", {
    projectId: project.id,
    assigneeId: planned.agentId,
    instructions: "Scheduled work waiting for launch",
    idempotencyKey: randomUUID(),
  });
  await expect(
    sidebar.getByRole("button", { name: /Planned worker Scheduled/ }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "New nested tab", exact: true })
    .click();
  let dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "AI agent", exact: true }).click();
  await dialog.getByText("CLI launch options", { exact: true }).click();
  await expect(dialog.getByLabel("CLI arguments", { exact: true })).toHaveValue(
    JSON.stringify([
      "--no-daemon",
      "--ask-for-approval",
      "never",
      "--sandbox",
      "danger-full-access",
    ]),
  );
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.screenshot({ path: "test-results/input-recovery.png" });
});
test("ChatPort focus selects the exact project, pane and nested tab without launching another agent", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
  const nativeId = randomUUID(),
    project = await call("project.create", {
      name: "ChatPort focus fixture",
      root: process.cwd(),
    });
  const session = await call("session.create", {
    projectId: project.id,
    title: "Exact chat target",
    provider: "codex",
    adapter: "cli",
    executable: "powershell.exe",
    args: [],
    cliArgs: ["resume", nativeId],
    cwd: project.root,
  });
  const group = project.layout;
  const tabId = randomUUID();
  group.tabs.push({
    id: tabId,
    kind: "agent",
    title: session.title,
    subjectId: session.id,
  });
  group.active = group.tabs[0].id;
  await call("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout: group,
  });
  await call("ui.register", { id: "main", pid: process.pid, handle: 0 });
  const before = (await call("snapshot")).sessions.length;
  expect(
    (await call("ui.focus", { nativeId: randomUUID(), provider: "codex" }))
      .found,
  ).toBe(false);
  const focused = await call("ui.focus", {
    nativeId,
    provider: "codex",
    includeStopped: true,
  });
  expect(focused.found).toBe(true);
  expect(focused.tabId).toBe(tabId);
  expect(focused.groupId).toBe(group.id);
  await expect(
    page.getByRole("tab", { name: /Exact chat target/ }),
  ).toHaveAttribute("aria-selected", "true");
  expect((await call("snapshot")).sessions.length).toBe(before);
  expect(
    (await call("snapshot")).sessions.find((s: any) => s.id === session.id)
      .state,
  ).toBe("stopped");
  await call("ui.register", {
    id: "pane-" + group.id,
    paneId: group.id,
    pid: process.pid,
    handle: 42,
  });
  expect(
    (
      await call("ui.focus", {
        nativeId,
        provider: "codex",
        includeStopped: true,
      })
    ).handle,
  ).toBe(42);
});
test("terminal zoom, keyboard tab switching, keyboard menus and diagnostics", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const project = await call("project.create", {
    name: "Keyboard lab",
    root: process.cwd(),
  });
  await page.addInitScript(
    (id) => localStorage.setItem("termsanity.project", id),
    project.id,
  );
  await page.goto("/");
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
  await page
    .getByRole("button", { name: "New nested tab", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Add tab", exact: true })
    .click();
  const shell = page.getByRole("tab", { name: /^PowerShell/ });
  await expect(shell).toBeVisible();
  await page
    .getByRole("button", { name: "New nested tab", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Notes", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Add tab", exact: true })
    .click();
  const notes = page.getByRole("tab", { name: /^Notes/ });
  await expect(notes).toBeVisible();
  // Ctrl+Tab cycles inside the focused pane without reaching the shell.
  await shell.click();
  await page.keyboard.press("Control+Tab");
  await expect(notes).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+Shift+Tab");
  await expect(shell).toHaveAttribute("aria-selected", "true");
  // Zoom is a setting, so it must survive the round trip to the service.
  const fontSize = async () =>
    (await call("snapshot")).settings.terminal.fontSize;
  await page.locator(".xterm").first().click();
  await page.keyboard.press("Control+Equal");
  await expect.poll(fontSize).toBe(13);
  await page.keyboard.press("Control+Minus");
  await expect.poll(fontSize).toBe(12.5);
  await page.keyboard.press("Control+Minus");
  await expect.poll(fontSize).toBe(12);
  await page.keyboard.press("Control+0");
  await expect.poll(fontSize).toBe(12.5);
  // F2 and Shift+F10 reach the same actions as double-click and right-click.
  await shell.press("F2");
  await page.getByRole("dialog").getByRole("textbox").fill("Shell");
  await page.getByRole("button", { name: "Save title" }).click();
  const renamed = page.getByRole("tab", { name: /^Shell/ });
  await expect(renamed).toBeVisible();
  await renamed.press("Shift+F10");
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("button").first()).toBeFocused();
  await menu.press("ArrowDown");
  await expect(menu.getByRole("button").nth(1)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  // The light palette has to reach the emulator, not just the app chrome.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("radio", { name: "Light", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.querySelector(".xterm");
        if (!root) return "";
        return [root, ...root.querySelectorAll("*")]
          .map((n) => getComputedStyle(n).backgroundColor)
          .join(" ");
      }),
    )
    .toContain("rgb(251, 252, 253)");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("radio", { name: "Dark", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  // Copy diagnostics is the support path: real report, real clipboard.
  await page
    .getByRole("button", { name: "Copy diagnostics", exact: true })
    .click();
  await expect(page.locator(".toast")).toContainText("Diagnostics copied");
  const report = await page.evaluate(() => navigator.clipboard.readText());
  expect(report).toContain("TermSanity diagnostics");
  expect(report).toMatch(/^version: \d+\.\d+\.\d+$/m);
  expect(report).toContain("--- recent log ---");
  await page.getByRole("button", { name: "Done", exact: true }).click();
});
