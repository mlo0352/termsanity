import assert from "node:assert/strict";
import { until } from "./tooling-helper.mjs";
export async function copySpies(page) {
  await page.evaluate(() => {
    window.__terminalCopies = [];
    window.__copyDenied = false;
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: async (text) => {
        if (window.__copyDenied) throw Error("Clipboard fixture denied");
        window.__terminalCopies.push(text);
      },
    });
  });
}
export async function selectCopyLine(page) {
  const row = page
    .locator(".terminal-surface:visible .xterm-rows > div")
    .first();
  await until(async () => (await row.innerText()).includes("COPY_THIS_TEXT"));
  const bounds = await row.boundingBox(),
    char = await row.evaluate((row) => {
      const span = row.querySelector("span");
      return span.getBoundingClientRect().width / span.textContent.length;
    });
  await page.mouse.move(bounds.x + 0.25, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    bounds.x + char * 14 + 0.1,
    bounds.y + bounds.height / 2,
    { steps: 8 },
  );
  await page.mouse.up();
}
export async function exerciseCopy(page, session, rpc, inputText) {
  await page.locator(".xterm-helper-textarea").focus();
  await copySpies(page);
  await selectCopyLine(page);
  await page.keyboard.press("Control+c");
  await until(
    async () =>
      (await page.evaluate(() => window.__terminalCopies.length)) === 1,
  );
  assert.equal(
    await page.evaluate(() => window.__terminalCopies[0]),
    "COPY_THIS_TEXT",
  );
  assert.equal(
    (await rpc("snapshot")).sessions.find((s) => s.id === session.id).pid,
    session.pid,
  );
  assert.doesNotMatch(await inputText(), /\x03/);
  await page.keyboard.press("Control+Shift+c");
  await until(
    async () =>
      (await page.evaluate(() => window.__terminalCopies.length)) === 2,
  );
  assert.doesNotMatch(await inputText(), /\x03/);
  await page.evaluate(() => (window.__copyDenied = true));
  await page.keyboard.press("Control+c");
  await page
    .getByRole("status")
    .filter({ hasText: "Clipboard fixture denied" })
    .waitFor();
  assert.equal(
    (await rpc("snapshot")).sessions.find((s) => s.id === session.id).state,
    "running",
  );
  assert.doesNotMatch(await inputText(), /\x03/);
  // A plain click clears the selection; unselected Ctrl+C must still interrupt.
  const surface = await page.locator(".terminal-surface:visible").boundingBox();
  await page.mouse.click(surface.x + 20, surface.y + 70);
  await page.keyboard.press("Control+c");
  await until(
    async () =>
      (await rpc("snapshot")).sessions.find((s) => s.id === session.id)
        .state === "exited",
  );
  assert.match(await inputText(), /\x03/);
}
