import { test, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { toolingService, until } from "../tooling-helper.mjs";
let s: any,
  project: any,
  root: string,
  testTab: string,
  problemsTab: string,
  browserTab: string,
  browser: any,
  server: any;
const cleanup: (() => Promise<unknown>)[] = [];
let freezeBrowserFrames = false;
let routedFrames = 0;
test.setTimeout(90000);
test.beforeAll(async () => {
  s = await toolingService(
    { after: (fn: any) => cleanup.push(fn) },
    "ui-tooling",
  );
  root = join(s.dir, "project");
  await mkdir(root);
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      private: true,
      scripts: {
        pass: "node pass.cjs",
        fail: "node fail.cjs",
        slow: "node slow.cjs",
      },
    }),
  );
  await writeFile(
    join(root, "pass.cjs"),
    "console.log('stream began');setTimeout(()=>console.log('suite passed café 日本語'),500)",
  );
  await writeFile(
    join(root, "fail.cjs"),
    "console.log('fixture failure');process.exit(3)",
  );
  await writeFile(
    join(root, "slow.cjs"),
    "setInterval(()=>console.log('still working'),400)",
  );
  await writeFile(join(root, "a.ts"), "const n: number = 'bad';\n");
  await writeFile(
    join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { strict: true, target: "es2020" },
      include: ["*.ts"],
    }),
  );
  await writeFile(
    join(root, "symbols.ts"),
    "export function greet(name: string) { return 'Hello '+name; }\n",
  );
  project = await s.rpc("project.create", { name: "Tooling fixture", root });
  server = createServer((req: any, res: any) => {
    if (req.url === "/download") {
      res
        .writeHead(200, {
          "Content-Type": "text/plain",
          "Content-Disposition": 'attachment; filename="ui-fixture.txt"',
        })
        .end("UI download");
      return;
    }
    res.setHeader("Content-Type", "text/html");
    res.end(
      '<title>UI browser fixture</title><h1>Browser fixture</h1><input id="note" aria-label="Note" oninput="document.getElementById(&quot;echo&quot;).textContent=this.value"><p id="echo"></p><a id="download" href="/download">Download fixture</a>',
    );
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(() => new Promise((r) => server.close(r)));
  browser = await s.rpc("browser.create", {
    projectId: project.id,
    url: `http://127.0.0.1:${server.address().port}`,
  });
  await until(
    async () =>
      (await s.rpc("snapshot")).browsers.find((b: any) => b.id === browser.id)
        ?.state === "running",
  );
  testTab = randomUUID();
  problemsTab = randomUUID();
  browserTab = randomUUID();
  const layout = {
    ...project.layout,
    tabs: [
      { id: testTab, kind: "test", title: "Tests tooling" },
      { id: problemsTab, kind: "diagnostics", title: "Problems tooling" },
      {
        id: browserTab,
        kind: "browser",
        title: "Browser tooling",
        subjectId: browser.id,
      },
    ],
    active: testTab,
  };
  await s.rpc("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout,
  });
});
test.afterAll(async () => {
  for (const fn of cleanup) await fn();
});
test.beforeEach(async ({ page }) => {
  freezeBrowserFrames = false;
  routedFrames = 0;
  await page.routeWebSocket(`ws://127.0.0.1:${s.creds.port}/`, (client) => {
    const server = client.connectToServer();
    server.onMessage((message) => {
      if (JSON.parse(String(message)).type === "browser.frame") {
        routedFrames++;
        if (freezeBrowserFrames) return;
      }
      client.send(message);
    });
  });
  await page.route("**/__bootstrap", (r) => r.fulfill({ json: s.creds }));
  await page.goto("/?project=" + project.id);
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
});
test("Tests pane streams, filters, shows real exit codes, hands off failures, clears history and runs on project open", async ({
  page,
}) => {
  await page.getByRole("tab", { name: /Tests tooling/ }).click();
  await page.getByLabel("Test script", { exact: true }).selectOption("pass");
  await page
    .getByRole("button", { name: "Run test script", exact: true })
    .click();
  await expect(page.getByLabel("Test output", { exact: true })).toContainText(
    "stream began",
  );
  await expect(page.locator(".test-state").first()).toContainText("passed");
  await expect(page.locator(".test-state").first()).toContainText("exit 0");
  await expect(page.getByLabel("Test output", { exact: true })).toContainText(
    "café 日本語",
  );
  await page.getByLabel("Filter test output").fill("missing");
  await expect(
    page.getByLabel("Test output", { exact: true }),
  ).not.toContainText("suite passed");
  await page.getByLabel("Filter test output").fill("");
  await page.getByLabel("Test script", { exact: true }).selectOption("fail");
  await page
    .getByRole("button", { name: "Run test script", exact: true })
    .click();
  await expect(page.locator(".test-state").first()).toContainText("exit 3");
  await page.getByRole("button", { name: "Send failure", exact: true }).click();
  await expect(page.getByRole("dialog").locator("textarea")).toHaveValue(
    /fixture failure/,
  );
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "Clear history", exact: true })
    .click();
  await expect(page.locator(".test-history button")).toHaveCount(0);
  await page.getByLabel("Test script", { exact: true }).selectOption("pass");
  await page.getByLabel("Run smoke script on project open").check();
  await expect
    .poll(
      async () =>
        (await s.rpc("snapshot")).projects.find((p: any) => p.id === project.id)
          .testRunOnOpen,
    )
    .toBe(true);
  await page.reload();
  await expect(page.locator(".test-state").first()).toContainText("passed");
  await page.getByLabel("Run smoke script on project open").uncheck();
  await page.getByLabel("Test script", { exact: true }).selectOption("slow");
  await page
    .getByRole("button", { name: "Run test script", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Stop test run", exact: true })
    .click();
  await expect(page.locator(".test-state").first()).toContainText("stopped");
});
test("Problems and Symbols panes track saves, filter, copy, navigate and retain layout identities", async ({
  page,
}) => {
  await page.getByRole("tab", { name: /Problems tooling/ }).click();
  await expect(page.locator(".diag-file")).toContainText("a.ts", {
    timeout: 15000,
  });
  await expect(page.locator(".diagnostics-pane")).toContainText("ts(2322)");
  const filter = page.locator(".diagnostics-pane .log-tools input");
  await filter.fill("not a matching diagnostic");
  await expect(page.locator(".diagnostics-pane")).toContainText(
    "No matching problems",
  );
  await filter.fill("");
  await writeFile(join(root, "a.ts"), "");
  await expect(page.locator(".diag-file")).toHaveCount(0, { timeout: 15000 });
  await page.getByRole("tab", { name: "Symbols", exact: true }).click();
  await page.getByLabel("Symbol file path").fill("symbols.ts");
  await page.getByRole("button", { name: "Load symbols", exact: true }).click();
  await page.locator(".symbol-row").filter({ hasText: "greet" }).click();
  await page.getByRole("button", { name: "Hover", exact: true }).click();
  await expect(page.locator(".symbol-hover")).toContainText("name: string");
  await page.getByRole("button", { name: "Definition", exact: true }).click();
  await expect(page.locator(".symbol-locations")).toContainText(
    "symbols.ts:1:17",
  );
  await page.reload();
  expect(
    (await s.rpc("snapshot")).projects
      .find((p: any) => p.id === project.id)
      .layout.tabs.map((t: any) => t.id),
  ).toEqual([testTab, problemsTab, browserTab]);
});
test("Browser pane captures, previews and deletes screenshots, displays downloads, pastes text, and acknowledges tool connections", async ({
  page,
}) => {
  await page.getByRole("tab", { name: /Browser tooling/ }).click();
  const canvas = page.locator(".browser-pane canvas");
  const alpha = () =>
    canvas.evaluate(
      (c: HTMLCanvasElement) =>
        c.getContext("2d")!.getImageData(0, 0, 1, 1).data[3],
    );
  await expect.poll(alpha).toBe(255);
  expect(routedFrames).toBeGreaterThan(0);
  const originalHeight = await canvas.evaluate(
    (c: HTMLCanvasElement) => c.height,
  );
  // A quiet or stalled page may not send another frame after the tray expands.
  // Resize must preserve the last picture even with incoming frames withheld.
  freezeBrowserFrames = true;
  await page
    .getByRole("button", { name: "Capture browser screenshot", exact: true })
    .click();
  await expect(page.locator(".browser-shots img")).toHaveCount(1);
  await expect
    .poll(() => canvas.evaluate((c: HTMLCanvasElement) => c.height))
    .not.toBe(originalHeight);
  expect(await alpha()).toBe(255);
  freezeBrowserFrames = false;
  await page
    .getByRole("button", { name: "Open screenshot", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Browser screenshot" }).locator("img"),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Close screenshot", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Delete screenshot", exact: true })
    .click();
  await expect(page.locator(".browser-shots img")).toHaveCount(0);
  await s.rpc("browser.control", { browserId: browser.id, click: "#download" });
  await expect(page.locator(".browser-download")).toContainText(
    "ui-fixture.txt",
  );
  await expect(page.locator(".browser-download")).toContainText("completed");
  await s.rpc("browser.control", { browserId: browser.id, click: "#note" });
  await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", "pasted from pane");
    const canvas = document.querySelector(".browser-pane canvas");
    if (!canvas) throw new Error("No browser canvas");
    const key = new KeyboardEvent("keydown", {
      key: "v",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    canvas.dispatchEvent(key);
    if (key.defaultPrevented)
      throw new Error("Ctrl+V must allow the paste event");
    canvas.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: transfer,
      }),
    );
  });
  await expect
    .poll(
      async () => (await s.rpc("browser.read", { browserId: browser.id })).text,
    )
    .toContain("pasted from pane");
  const session = await s.rpc("session.create", {
      projectId: project.id,
      title: "Tool acknowledgement",
      provider: "opencode",
      executable: process.execPath,
      args: [],
      cwd: root,
    }),
    token = (await s.rpc("agent.token", { id: session.agentId })).token;
  await page.getByLabel("Linked agent").selectOption(session.agentId);
  await s.mcp(token, "", {}, "tools/list");
  await expect(page.locator(".browser-status")).toContainText(
    "tools connected",
  );
  await page.screenshot({ path: ".test-data/tooling-ui.png" });
});
