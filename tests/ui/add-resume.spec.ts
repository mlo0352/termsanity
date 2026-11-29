import { test, expect } from "@playwright/test";
import { toolingService } from "../tooling-helper.mjs";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
let s: any, project: any, original: string;
const nativeId = randomUUID();
const cleanup: (() => Promise<unknown>)[] = [];
test.beforeAll(async () => {
  const home = resolve(".test-data", "ui-add-resume-home-" + randomUUID());
  original = join(home, "usbdrop");
  await mkdir(original, { recursive: true });
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  db.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,title TEXT,first_user_message TEXT,updated_at INTEGER)",
  );
  db.prepare("INSERT INTO threads VALUES(?,?,?,?,?)").run(
    nativeId,
    original,
    "Read handoff and test Android",
    "An existing chat",
    Date.now() / 1000,
  );
  db.close();
  const old = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  try {
    s = await toolingService(
      { after: (fn: any) => cleanup.push(fn) },
      "ui-add-resume",
    );
  } finally {
    if (old === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = old;
  }
});
test.afterAll(async () => {
  for (const fn of cleanup) await fn();
});
test.beforeEach(async ({ page }) => {
  project = await s.rpc("project.create", {
    name: "Add resume " + randomUUID().slice(0, 6),
    root: s.dir,
  });
  await page.route("**/__bootstrap", (r) => r.fulfill({ json: s.creds }));
  await page.goto("/?project=" + project.id);
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
});
async function openAgent(page: any) {
  await page
    .getByRole("button", { name: "New nested tab", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "Add to this pane" });
  await dialog.getByRole("button", { name: "AI agent", exact: true }).click();
  return dialog;
}
async function paste(input: any, text: string) {
  await input.evaluate((el: HTMLElement, value: string) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      }),
    );
  }, text);
}

test("Claude opens with no-approval defaults and plain optional extra options", async ({
  page,
}) => {
  for (const ask of [false, true]) {
    const dialog = await openAgent(page);
    await dialog.getByLabel("Provider", { exact: true }).selectOption("claude");
    await expect(dialog.getByLabel("Approvals", { exact: true })).toHaveValue(
      "unattended",
    );
    await expect(
      dialog.getByText("Extra options", { exact: true }),
    ).not.toBeVisible();
    if (ask)
      await dialog.getByLabel("Approvals", { exact: true }).selectOption("ask");
    await dialog.getByText("Advanced", { exact: true }).click();
    await expect(
      dialog.getByLabel("Extra options", { exact: true }),
    ).toHaveValue("");
    await dialog
      .getByLabel("Extra options", { exact: true })
      .fill('--model sonnet --add-dir "C:\\My Project"');
    const start = dialog.getByRole("checkbox", { name: "Start after adding" });
    await expect(start).toBeEnabled();
    await start.uncheck();
    await dialog
      .getByLabel("Tab name", { exact: true })
      .fill(ask ? "Claude asks" : "Claude unattended");
    await dialog
      .getByRole("button", { name: "Add planned agent", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    const saved = (await s.rpc("snapshot")).sessions.find(
      (v: any) =>
        v.projectId === project.id &&
        v.title === (ask ? "Claude asks" : "Claude unattended"),
    );
    expect(saved.cliArgs).toEqual([
      ...(ask
        ? ["--permission-mode", "default"]
        : ["--dangerously-skip-permissions"]),
      "--model",
      "sonnet",
      "--add-dir",
      "C:\\My Project",
    ]);
    expect(saved.state).toBe("stopped");
  }
});
test("one compact field accepts the complete CLI output, fills local chat details, and saves a planned exact resume across reload", async ({
  page,
}) => {
  const dialog = await openAgent(page);
  await expect(
    dialog.getByRole("textbox", { name: "Chat to resume" }),
  ).toHaveCount(0);
  await dialog.getByRole("checkbox", { name: "Resume existing chat" }).check();
  const input = dialog.getByRole("textbox", { name: "Chat to resume" });
  await paste(
    input,
    `PS C:\\work> codex --no-daemon --ask-for-approval never --sandbox danger-full-access\nToken usage: total=627,167\nTo continue this session, run:\n  codex resume ${nativeId}\nOr run codex resume and select Read handoff and test Android.\nPS C:\\work>`,
  );
  await expect(input).toHaveValue(nativeId);
  await expect(dialog.getByLabel("Tab name", { exact: true })).toHaveValue(
    "Read handoff and test Android",
  );
  await expect(
    dialog.getByRole("textbox", { name: /^Working directory/ }),
  ).toHaveValue(original);
  await dialog.getByRole("checkbox", { name: "Start after adding" }).uncheck();
  await dialog
    .getByRole("button", { name: "Add planned agent", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  const saved = (await s.rpc("snapshot")).sessions.find(
    (x: any) => x.projectId === project.id,
  );
  expect(saved.conversation.nativeId).toBe(nativeId);
  expect(saved.state).toBe("stopped");
  expect(saved.pid).toBeUndefined();
  await page.reload();
  await expect(page.locator(".conversation-identity:visible")).toContainText(
    nativeId,
  );
  await expect(
    page.getByRole("button", {
      name: "Resume Codex conversation",
      exact: true,
    }),
  ).toBeEnabled();
});
test("invalid input cannot create an agent; manual names and folders survive lookup and immediate resume passes the exact intent", async ({
  page,
}) => {
  let attempted: any;
  await page.route(`http://127.0.0.1:${s.creds.port}/rpc`, async (route) => {
    const body = route.request().postDataJSON();
    if (body.method === "session.launchAgent") {
      attempted = body.params;
      await route.fulfill({
        status: 503,
        json: { error: "Resume launch fixture: CLI unavailable" },
      });
    } else await route.continue();
  });
  const dialog = await openAgent(page);
  await dialog.getByLabel("Tab name", { exact: true }).fill("My resumed agent");
  const chosenFolder = join(s.dir, "chosen-folder");
  await mkdir(chosenFolder, { recursive: true });
  await dialog
    .getByRole("textbox", { name: /^Working directory/ })
    .fill(chosenFolder);
  await dialog.getByRole("checkbox", { name: "Resume existing chat" }).check();
  const input = dialog.getByRole("textbox", { name: "Chat to resume" });
  await paste(input, "codex resume --last");
  await expect(
    dialog.getByRole("button", { name: "Add agent", exact: true }),
  ).toBeDisabled();
  await expect(dialog.locator(".resume-input-error")).toContainText("chat ID");
  expect(
    (await s.rpc("snapshot")).sessions.filter(
      (x: any) => x.projectId === project.id,
    ),
  ).toHaveLength(0);
  await paste(input, `codex resume ${nativeId}`);
  await expect(dialog.locator("#add-resume-hint")).toContainText(
    "Read handoff",
  );
  await expect(dialog.getByLabel("Tab name", { exact: true })).toHaveValue(
    "My resumed agent",
  );
  await expect(
    dialog.getByRole("textbox", { name: /^Working directory/ }),
  ).toHaveValue(chosenFolder);
  await dialog.getByRole("button", { name: "Add agent", exact: true }).click();
  await expect.poll(() => attempted?.intent).toBe("resume");
  const saved = (await s.rpc("snapshot")).sessions.find(
    (x: any) => x.id === attempted.id,
  );
  expect(saved.conversation.nativeId).toBe(nativeId);
  expect(saved.cwd).toBe(chosenFolder);
  await expect(page.locator(".conversation-identity:visible")).toContainText(
    nativeId,
  );
});
test("resume lines identify the provider and switching to an unsupported provider clears the optional resume", async ({
  page,
}) => {
  const dialog = await openAgent(page);
  await expect(
    dialog.getByRole("checkbox", { name: "Start after adding" }),
  ).toBeEnabled();
  await dialog.getByRole("checkbox", { name: "Start after adding" }).uncheck();
  await dialog.getByRole("checkbox", { name: "Resume existing chat" }).check();
  await paste(
    dialog.getByRole("textbox", { name: "Chat to resume" }),
    `claude --resume ${nativeId}`,
  );
  await expect(dialog.getByLabel("Provider", { exact: true })).toHaveValue(
    "claude",
  );
  await expect(
    dialog.getByRole("textbox", { name: "Chat to resume" }),
  ).toHaveValue(nativeId);
  await dialog.getByLabel("Provider", { exact: true }).selectOption("freebuff");
  await expect(
    dialog.getByRole("checkbox", { name: "Resume existing chat" }),
  ).toHaveCount(0);
  await dialog
    .getByRole("button", { name: "Add planned agent", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  const snap = await s.rpc("snapshot");
  expect(
    snap.agents.find((a: any) => a.projectId === project.id).nativeSessionId,
  ).toBeUndefined();
});

test("adding immediately after paste waits for local chat details instead of saving the default folder", async ({
  page,
}) => {
  const dialog = await openAgent(page);
  await expect(
    dialog.getByRole("checkbox", { name: "Start after adding" }),
  ).toBeEnabled();
  await dialog.getByRole("checkbox", { name: "Start after adding" }).uncheck();
  await dialog.getByRole("checkbox", { name: "Resume existing chat" }).check();
  let release: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  await page.route(`http://127.0.0.1:${s.creds.port}/rpc`, async (route) => {
    if (route.request().postDataJSON().method === "session.resolveResume")
      await gate;
    await route.continue();
  });
  await paste(
    dialog.getByRole("textbox", { name: "Chat to resume" }),
    `codex resume ${nativeId}`,
  );
  await dialog
    .getByRole("button", { name: "Add planned agent", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "Creating…", exact: true }),
  ).toBeVisible();
  release!();
  await expect(dialog).toHaveCount(0);
  const saved = (await s.rpc("snapshot")).sessions.find(
    (x: any) => x.projectId === project.id,
  );
  expect(saved.cwd).toBe(original);
  expect(saved.title).toBe("Read handoff and test Android");
  expect(saved.conversation.nativeId).toBe(nativeId);
});
