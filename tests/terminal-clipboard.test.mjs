import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
const file = resolve(".test-data", "clipboard-" + randomUUID() + ".mjs");
await build({
  entryPoints: ["src/terminal-clipboard.ts"],
  outfile: file,
  bundle: true,
  platform: "node",
  format: "esm",
});
const { terminalClipboardHandler } = await import(pathToFileURL(file));
test("selected Ctrl+C copies once and blocks keyup even after selection clears; unselected Ctrl+C interrupts; clipboard failures never become interrupts", async () => {
  let selected = "selected terminal text";
  const copied = [],
    notices = [];
  let prevented = 0;
  const key = terminalClipboardHandler(
    () => selected,
    async (text) => {
      copied.push(text);
    },
    (message) => notices.push(message),
  );
  const event = (patch = {}) => ({
    code: "KeyC",
    type: "keydown",
    ctrlKey: true,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    isComposing: false,
    repeat: false,
    preventDefault: () => prevented++,
    ...patch,
  });
  assert.equal(key(event()), false);
  selected = "";
  assert.equal(key(event({ type: "keyup", ctrlKey: false })), false);
  await Promise.resolve();
  assert.deepEqual(copied, ["selected terminal text"]);
  assert.equal(key(event()), true);
  assert.equal(prevented, 2);
  assert.equal(key(event({ shiftKey: true })), false);
  assert.equal(copied.length, 1);
  assert.match(notices[0], /Select terminal text/);
  key(event({ type: "keyup" }));
  const failure = terminalClipboardHandler(
    () => "safe selection",
    async () => {
      throw Error("clipboard denied");
    },
    (s) => notices.push(s),
  );
  assert.equal(failure(event()), false);
  await new Promise((r) => setTimeout(r, 0));
  assert.match(notices.at(-1), /clipboard denied/);
  const syncFailure = terminalClipboardHandler(
    () => "safe selection",
    () => {
      throw Error("clipboard unavailable");
    },
    (s) => notices.push(s),
  );
  assert.equal(syncFailure(event()), false);
  await new Promise((r) => setTimeout(r, 0));
  assert.match(notices.at(-1), /clipboard unavailable/);
});
