import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";

async function bundle(entry, name) {
  await mkdir(".test-data", { recursive: true });
  const file = resolve(".test-data", name);
  await build({
    entryPoints: [entry],
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    outfile: file,
    external: ["node-pty"],
  });
  return import(pathToFileURL(file).href + `?v=${Date.now()}-${name}`);
}

async function workspace() {
  const dir = await mkdtemp(join(tmpdir(), "termsanity-history-"));
  const { Store } = await bundle("service/storage.ts", "storage.mjs");
  const { Vault } = await bundle("service/vault.ts", "vault.mjs");
  const store = new Store(dir);
  const vault = new Vault(store);
  store.vault = vault;
  store.put("project", {
    id: "11111111-1111-4111-8111-111111111111",
    projectId: "11111111-1111-4111-8111-111111111111",
    name: "Test",
    root: dir,
    notes: "",
    revision: 1,
    layout: {
      id: "22222222-2222-4222-8222-222222222222",
      type: "group",
      tabs: [],
      active: "",
    },
  });
  return { dir, store, vault };
}

test("history encryption seals archived rows and survives lock, unlock and removal", async () => {
  const { dir, store, vault } = await workspace();
  const project = "11111111-1111-4111-8111-111111111111";
  try {
    store.event(project, "task.completed", "private-marker finished", "human");
    assert.equal(store.events()[0].text, "private-marker finished");

    const status = vault.setup("correct horse battery", store);
    assert.deepEqual(status, { configured: true, unlocked: true });
    const raw = store.db.prepare("SELECT text FROM events").get();
    assert.match(String(raw.text), /^enc:v1:/);
    assert.equal(store.events()[0].text, "private-marker finished");

    vault.lock();
    assert.equal(store.events()[0].text, "[history locked]");
    assert.throws(() => vault.open(String(raw.text)), /locked/i);
    assert.throws(() => vault.unlock("wrong password"), /does not unlock/);

    vault.unlock("correct horse battery");
    assert.equal(store.events()[0].text, "private-marker finished");

    vault.remove("correct horse battery");
    assert.deepEqual(vault.status(), { configured: false, unlocked: false });
    const plain = store.db.prepare("SELECT text FROM events").get();
    assert.equal(plain.text, "private-marker finished");
  } finally {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("agent transcripts are indexed from vendor folders and searchable", async () => {
  const { dir, store, vault } = await workspace();
  const { indexChats, searchChats } = await bundle(
    "service/chat-history.ts",
    "chats.mjs",
  );
  const home = join(dir, "home");
  const sessions = join(home, ".codex", "sessions", "2026", "01");
  await mkdir(sessions, { recursive: true });
  await writeFile(
    join(sessions, "rollout.jsonl"),
    [
      JSON.stringify({
        type: "message",
        role: "user",
        content: "Please audit the invoice-queue worker before shipping it.",
      }),
      JSON.stringify({
        type: "message",
        role: "assistant",
        content: "The worker retries twice, then parks the job for review.",
      }),
    ].join("\n"),
  );
  try {
    const result = indexChats(store, vault, {
      home,
      appData: join(home, "AppData", "Roaming"),
      localData: join(home, "AppData", "Local"),
      only: "codex",
    });
    assert.equal(result.documents, 1);

    const found = searchChats(store, vault, "invoice-queue");
    assert.ok(found.hits.length >= 1);
    assert.equal(found.hits[0].source, "codex");
    assert.match(found.hits[0].snippet, /invoice-queue/);

    const miss = searchChats(store, vault, "definitely-not-present");
    assert.equal(miss.hits.length, 0);

    vault.setup("another long password", store);
    vault.lock();
    assert.equal(searchChats(store, vault, "invoice-queue").hits.length, 0);
    vault.unlock("another long password");
    assert.ok(searchChats(store, vault, "invoice-queue").hits.length >= 1);
  } finally {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("terminal output search reads live buffers and strips escape sequences", async () => {
  const { dir, store } = await workspace();
  const { searchOutput, stripAnsi } = await bundle(
    "service/terminal-search.ts",
    "terminal.mjs",
  );
  try {
    assert.equal(stripAnsi("\u001b[31mred\u001b[0m"), "red");
    const buffers = new Map([
      [
        "33333333-3333-4333-8333-333333333333",
        {
          data: "building\n\u001b[31mERROR\u001b[0m boom-marker exploded\nnext line",
          seq: 4,
        },
      ],
    ]);
    const result = searchOutput(
      dir,
      [
        {
          id: "33333333-3333-4333-8333-333333333333",
          projectId: "11111111-1111-4111-8111-111111111111",
          title: "Build shell",
        },
      ],
      buffers,
      "boom-marker",
    );
    assert.equal(result.hits.length, 1);
    assert.equal(result.hits[0].line, 2);
    assert.equal(result.hits[0].live, true);
    assert.equal(result.hits[0].before, "building");
    assert.match(result.hits[0].text, /ERROR boom-marker exploded/);
  } finally {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("retention only removes history older than the configured age", async () => {
  const { dir, store } = await workspace();
  const { prune } = await bundle("service/retention.ts", "retention.mjs");
  const project = "11111111-1111-4111-8111-111111111111";
  try {
    store.event(project, "task.completed", "recent-marker", "human");
    store.db
      .prepare(
        "INSERT INTO events(id,project_id,type,actor,target,task_id,text,at) VALUES(?,?,?,?,?,?,?,?)",
      )
      .run(
        "44444444-4444-4444-8444-444444444444",
        project,
        "task.completed",
        "human",
        null,
        null,
        "ancient-marker",
        new Date(Date.now() - 90 * 86400000).toISOString(),
      );
    const result = prune(
      store,
      { retention: { days: 30, chatDays: 0 } },
      dir,
    );
    assert.equal(result.deletedEvents, 1);
    const remaining = store.events().map((e) => e.text);
    assert.deepEqual(remaining, ["recent-marker"]);

    const keep = prune(store, { retention: { days: 0, chatDays: 0 } }, dir);
    assert.equal(keep.deletedEvents, 0);
    assert.equal(store.events().length, 1);
  } finally {
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
