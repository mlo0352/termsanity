import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
await mkdir(".test-data", { recursive: true });
const out = resolve(".test-data/native-input-test.mjs");
await build({
  entryPoints: ["service/native-input.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: out,
});
const { NativeInput } = await import(pathToFileURL(out));

test("Shift+Enter newlines remain unsubmitted in recovered drafts across fragmented input", () => {
  for (const newline of [
    "\n",
    "\x1b[200~\n\x1b[201~",
    "\x1b[13;28;13;1;16;1_\x1b[13;28;13;0;16;1_",
  ]) {
    const input = new NativeInput(),
      sent = [];
    const push = (...args) => sent.push(args);
    input.feed("first λ 😀", push);
    for (const character of newline) input.feed(character, push);
    input.feed("second", push);
    assert.equal(input.text, "first λ 😀\nsecond");
    assert.equal(input.uncertain, false);
    assert.deepEqual(sent, []);
    const restored = new NativeInput({
      text: input.text,
      cursor: input.cursor,
    });
    restored.feed("\r", push);
    assert.deepEqual(sent, [["first λ 😀\nsecond", "submitted", false]]);
  }
});
test("native prompt backup preserves edits, Unicode, multiline paste, and Tab queues", () => {
  const input = new NativeInput(),
    sent = [];
  const push = (...args) => sent.push(args);
  input.feed("\x1b[I\x1b[O", push);
  assert.equal(input.text, "");
  assert.equal(input.uncertain, false);
  input.feed("hellp\x7fo", push);
  assert.equal(input.text, "hello");
  input.feed("\x01X\x05!\x1b[D?", push);
  assert.equal(input.text, "Xhello?!");
  input.feed("\t", push);
  assert.deepEqual(sent[0], ["Xhello?!", "queued", false]);
  input.feed("\x1b[200~first\nsecond λ 😀\x1b[20", push);
  input.feed("1~\t", push);
  assert.deepEqual(sent[1], ["first\nsecond λ 😀", "queued", false]);
  assert.equal(input.text, "");
});
test("completion keys and history navigation do not pretend to be an exact native queue", () => {
  const input = new NativeInput(),
    sent = [];
  input.feed("/res\t", (...args) => sent.push(args), false);
  assert.equal(input.text, "/res");
  assert.equal(sent.length, 0);
  assert.equal(input.uncertain, true);
  input.feed("\x1b[A\r", (...args) => sent.push(args));
  assert.equal(sent[0][2], true);
});

const activityFile = resolve(".test-data/activity-test.mjs");
await build({
  entryPoints: ["src/activity.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: activityFile,
});
const { sessionActivity } = await import(pathToFileURL(activityFile));
test("process existence is distinct from agent work, scheduled work, and structured turns", () => {
  const data = { deliveries: [], promptBackups: [], approvals: [] },
    session = { id: "s", state: "running" },
    agent = { id: "a", mode: "human_takeover", adapter: "cli" };
  assert.equal(sessionActivity(session, undefined, data).label, "Open");
  assert.equal(
    sessionActivity(
      { ...session, activity: { state: "idle", provider: "codex" } },
      undefined,
      data,
    ).label,
    "Idle",
  );
  data.deliveries.push({ agentId: "a", status: "queued" });
  assert.equal(
    sessionActivity({ ...session, state: "stopped" }, agent, data).label,
    "Scheduled",
  );
  data.deliveries[0].status = "delivered";
  assert.equal(
    sessionActivity(
      { ...session, state: "stopped" },
      { ...agent, adapter: "app-server" },
      data,
    ).label,
    "Working",
  );
});
