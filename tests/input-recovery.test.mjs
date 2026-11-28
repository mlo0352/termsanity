import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
const area = resolve(".test-data", "input-recovery-" + randomUUID());
await mkdir(area, { recursive: true });
await build({
  entryPoints: ["service/cli-monitor.ts", "service/storage.ts"],
  outdir: area,
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["@xterm/headless"],
  outExtension: { ".js": ".cjs" },
});
const { CliMonitor, recoverLostInput, repairSubmittedBackups } = await import(
  pathToFileURL(join(area, "cli-monitor.cjs"))
);
const { Store } = await import(pathToFileURL(join(area, "storage.cjs")));
async function fixture(t) {
  const dir = join(area, randomUUID());
  await mkdir(dir);
  const store = new Store(dir),
    sessionId = randomUUID(),
    projectId = randomUUID();
  store.put("session", {
    id: sessionId,
    projectId,
    launch: "codex",
    state: "running",
  });
  const monitor = new CliMonitor(store, sessionId, () => {});
  monitor.replay("\x1b]7501;app=codex:state=idle\x07", 1234);
  t.after(() => {
    monitor.dispose();
    store.db.close();
  });
  return {
    store,
    monitor,
    sessionId,
    projectId,
    list: () => store.all("prompt-backup"),
    put: (kind, status, text) => {
      const b = {
        id: randomUUID(),
        projectId,
        sessionId,
        kind,
        status,
        text,
        createdAt: new Date().toISOString(),
      };
      store.put("prompt-backup", b);
      return b;
    },
  };
}
test("imperfect Enter input stays sent; provider completion settles it without reviving dismissed queues", async (t) => {
  const f = await fixture(t);
  f.monitor.capture("historical text\x1b[A\r");
  const sent = f.list()[0];
  assert.equal(sent.kind, "submitted");
  assert.equal(sent.status, "submitted");
  assert.equal(sent.textUncertain, true);
  const dismissed = f.put("queued", "dismissed", "Do not restore me");
  f.monitor.nativeEvent({ kind: "complete", active: false });
  assert.equal(f.store.get("prompt-backup", sent.id).status, "submitted");
  f.monitor.nativeEvent({ kind: "complete", active: true });
  assert.equal(f.store.get("prompt-backup", sent.id).status, "completed");
  assert.equal(f.store.get("prompt-backup", dismissed.id).status, "dismissed");
  recoverLostInput(f.store, f.sessionId);
  assert.equal(f.store.get("prompt-backup", sent.id).status, "completed");
});
test("terminal loss flags only unsent drafts and queued copies, retaining sent history and dismissal across another resume", async (t) => {
  const f = await fixture(t);
  const sent = f.put("submitted", "submitted", "Already submitted");
  const dequeued = f.put(
    "queued",
    "submitted",
    "The CLI already started this queued turn",
  );
  const queue = f.put("queued", "queued", "Waiting behind the busy turn");
  const dismissed = f.put("queued", "dismissed", "Dismissed before loss");
  f.store.put("native-draft", {
    id: f.sessionId,
    projectId: f.projectId,
    text: "Still typing",
    pid: 1234,
  });
  f.monitor.lost();
  assert.equal(f.store.get("prompt-backup", sent.id).status, "sent");
  assert.equal(f.store.get("prompt-backup", dequeued.id).status, "sent");
  assert.equal(f.store.get("prompt-backup", queue.id).status, "needs-review");
  assert.equal(f.store.get("prompt-backup", dismissed.id).status, "dismissed");
  assert.equal(f.list().filter((b) => b.kind === "draft").length, 1);
  assert.equal(f.list().find((b) => b.kind === "draft").status, "needs-review");
  f.store.put("prompt-backup", {
    ...f.store.get("prompt-backup", queue.id),
    status: "dismissed",
  });
  f.monitor.replay("\x1b]7501;app=codex:state=idle\x07", 5678);
  f.monitor.capture("A new real message\r");
  f.monitor.nativeEvent({ kind: "complete", active: true });
  assert.equal(
    f.list().find((b) => b.text === "A new real message").status,
    "completed",
  );
  assert.equal(f.store.get("prompt-backup", queue.id).status, "dismissed");
  assert.equal(f.store.get("prompt-backup", sent.id).status, "sent");
});
test("legacy repair is idempotent, retains IDs/text, and leaves real queued/draft/dismissed copies alone", async (t) => {
  const f = await fixture(t);
  const sent = f.put("submitted", "needs-review", "Legitimately sent λ 😀");
  const queued = f.put("queued", "needs-review", "Actually lost");
  const draft = f.put("draft", "needs-review", "Unsent");
  const dismissed = f.put("submitted", "dismissed", "Already dismissed");
  repairSubmittedBackups(f.store);
  const once = f.list();
  repairSubmittedBackups(f.store);
  assert.deepEqual(f.list(), once);
  assert.equal(f.store.get("prompt-backup", sent.id).text, sent.text);
  assert.equal(f.store.get("prompt-backup", sent.id).status, "sent");
  for (const b of [queued, draft, dismissed])
    assert.deepEqual(f.store.get("prompt-backup", b.id), b);
});
test("a manual Enter turn does not consume a separate Tab-queued backup", async (t) => {
  const f = await fixture(t);
  const queued = f.put("queued", "queued", "Still waiting");
  f.monitor.capture("Direct message\r");
  f.monitor.feed("\x1b]7501;app=codex:state=working\x07");
  assert.equal(f.store.get("prompt-backup", queued.id).status, "queued");
});
