import { requireGuiIsolation } from "./gui-isolation.mjs";
requireGuiIsolation();
// Native WebView2 conversation recovery. Own app data and provider DB only.
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { until, delay } from "./tooling-helper.mjs";
const dir = resolve(".test-data", "native-conversations-" + randomUUID());
const home = join(dir, "codex"),
  cwd = join(dir, "project");
await mkdir(home, { recursive: true });
await mkdir(cwd);
const wanted = randomUUID(),
  other = randomUUID();
const native = new DatabaseSync(join(home, "state_5.sqlite"));
native.exec(
  "CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,title TEXT,first_user_message TEXT,updated_at INTEGER)",
);
native
  .prepare("INSERT INTO threads VALUES(?,?,?,?,?)")
  .run(
    wanted,
    cwd,
    "Recover the interrupted conversation",
    "Native recovery preview from the exact chat",
    Date.now() / 1000,
  );
native
  .prepare("INSERT INTO threads VALUES(?,?,?,?,?)")
  .run(
    other,
    cwd,
    "Another chat in this folder",
    "A matching folder is not an identity",
    Date.now() / 1000 + 1,
  );
native.close();
const history = new DatabaseSync(join(home, "thread_history_1.sqlite"));
history.exec(
  "CREATE TABLE thread_items(thread_id TEXT,item_type TEXT,item_json TEXT,rollout_ordinal INTEGER)",
);
history.prepare("INSERT INTO thread_items VALUES(?,?,?,?)").run(
  wanted,
  "agentMessage",
  JSON.stringify({
    text: "Native preview: check these unfinished changes before continuing.",
  }),
  1,
);
history.close();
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
  const res = await fetch(`http://127.0.0.1:${c.port}/rpc`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + c.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ method, params }),
  });
  const b = await res.json();
  if (!res.ok) throw new Error(b.error);
  return b.result;
}
try {
  app = spawn(resolve(process.argv[2] || "TermSanity.exe"), [], {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      CODEX_HOME: home,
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
  const project = await rpc("project.create", {
    name: "Recovery validation",
    root: cwd,
  });
  const session = await rpc("session.create", {
    projectId: project.id,
    title: "Interrupted Codex",
    provider: "codex",
    cwd,
    executable: "cmd.exe",
    args: [],
  });
  const state = new DatabaseSync(join(dir, "workspace.sqlite"));
  const row = JSON.parse(
    state
      .prepare("SELECT json FROM resources WHERE kind='session' AND id=?")
      .get(session.id).json,
  );
  state
    .prepare("UPDATE resources SET json=? WHERE kind='session' AND id=?")
    .run(
      JSON.stringify({
        ...row,
        launch: "codex",
        state: "interrupted",
        everLaunched: true,
      }),
      session.id,
    );
  state.close();
  const tab = randomUUID();
  await rpc("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout: {
      ...project.layout,
      tabs: [
        { id: tab, title: session.title, kind: "agent", subjectId: session.id },
      ],
      active: tab,
    },
  });
  await page
    .locator(".sidebar")
    .getByRole("button", { name: /^Recovery validation\b/ })
    .click();
  // Wait for the initial recovery lookup to finish inserting its explanation
  // before clicking a button whose position changes when that text appears.
  await until(async () =>
    (await page.locator(".identity-note:visible").innerText()).includes(
      "This terminal did not capture",
    ),
  );
  await page
    .getByRole("button", { name: "Browse saved conversations", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Conversation history" });
  await until(
    async () =>
      (await dialog
        .getByRole("listbox", { name: "Saved conversations" })
        .getByRole("option")
        .count()) === 2,
  );
  assert.equal(
    (await rpc("snapshot")).agents.find((a) => a.id === session.agentId)
      .nativeSessionId,
    undefined,
  );
  await dialog
    .getByRole("option", { name: /Recover the interrupted conversation/ })
    .click();
  await until(async () =>
    (await dialog.locator(".conversation-preview").innerText()).includes(
      "check these unfinished changes",
    ),
  );
  await page.evaluate(() => {
    window.__copies = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text) => window.__copies.push(text) },
    });
  });
  await dialog
    .getByRole("button", { name: "Copy selected conversation ID" })
    .click();
  assert.deepEqual(await page.evaluate(() => window.__copies), [wanted]);
  const bounds = await dialog.boundingBox();
  const viewport = await page.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
  }));
  assert.ok(
    bounds.x >= 0 &&
      bounds.y >= 0 &&
      bounds.x + bounds.width <= viewport.width + 1 &&
      bounds.y + bounds.height <= viewport.height + 1,
    "Picker must fit the native window",
  );
  await page.screenshot({ path: join(dir, "conversation-picker.png") });
  await dialog
    .getByRole("button", { name: "Use this conversation", exact: true })
    .click();
  await until(
    async () =>
      (await rpc("snapshot")).agents.find((a) => a.id === session.agentId)
        .nativeSessionId === wanted,
  );
  await page.reload();
  await page
    .getByRole("button", { name: "Conversation history", exact: true })
    .click();
  await dialog
    .getByRole("option", { name: /Recover the interrupted conversation/ })
    .waitFor();
  assert.equal(
    (await rpc("session.conversations", { id: session.id })).current,
    wanted,
  );
  const snap = await rpc("snapshot");
  assert.ok(
    !snap.sessions.some((s) => s.state === "running"),
    "Browsing must not launch a CLI",
  );
  await dialog
    .getByRole("button", { name: "Close Conversation history", exact: true })
    .click();
  await page
    .getByRole("button", { name: "New nested tab", exact: true })
    .first()
    .click();
  const add = page.getByRole("dialog", { name: "Add to this pane" });
  await add.getByRole("button", { name: "AI agent", exact: true }).click();
  await add.getByRole("checkbox", { name: "Resume existing chat" }).check();
  const resumeField = add.getByRole("textbox", { name: "Chat to resume" });
  await resumeField.fill(`codex resume ${wanted}`);
  await until(async () => (await resumeField.inputValue()) === wanted);
  await until(
    async () =>
      (await add.getByLabel("Tab name", { exact: true }).inputValue()) ===
      "Recover the interrupted conversation",
  );
  await add.getByRole("checkbox", { name: "Start after adding" }).uncheck();
  await page.screenshot({ path: join(dir, "add-agent-resume.png") });
  await add
    .getByRole("button", { name: "Add planned agent", exact: true })
    .click();
  await add.waitFor({ state: "detached" });
  const created = (await rpc("snapshot")).sessions.find(
    (s) => s.id !== session.id && s.agentId,
  );
  assert.equal(created.conversation.nativeId, wanted);
  assert.equal(created.state, "stopped");
  assert.equal(created.pid, undefined);
  await writeFile(
    join(dir, "verification.json"),
    JSON.stringify(
      {
        version: JSON.parse(await readFile(join(dir, "service.json"), "utf8"))
          .version,
        nativePicker: true,
        exactSelection: true,
        noFolderGuessing: true,
        messagePreview: true,
        copyId: true,
        persistsAfterReload: true,
        noCliLaunched: true,
        isolatedProviderHistory: true,
        addAgentWithResume: true,
        fullLineNormalized: true,
        localChatDetails: true,
        plannedResumeStored: true,
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS: native conversation picker, preview, ID copy and durable exact selection. " +
      dir,
  );
} catch (e) {
  await page?.screenshot({ path: join(dir, "failure.png") }).catch(() => {});
  console.log("Native conversation evidence: " + dir);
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
