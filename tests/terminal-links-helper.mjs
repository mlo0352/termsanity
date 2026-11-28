import assert from "node:assert/strict";
import { until } from "./tooling-helper.mjs";
export const plain =
  "https://example.com/admin?q=hello%20world&path=%2Fteam#reports";
export const labeled = "https://example.com/hidden-target?from=codex#details";
export const wrapped =
  "https://example.com/reports/" + "abcdefghij".repeat(28) + "?download=1";

// The native test intercepts the existing OS-open command at the IPC boundary.
// Neither test opens a real browser nor overwrites the user's clipboard.
export async function installLinkSpies(page, native = false) {
  await page.evaluate((native) => {
    window.__linkOpens = [];
    window.__linkCopies = [];
    if (native) {
      const endpoint = window.__TAURI_INTERNALS__.convertFileSrc(
        "open_external",
        "ipc",
      );
      if (new URL(endpoint).hostname !== "ipc.localhost")
        throw new Error("Unexpected native IPC transport");
      const original = window.fetch;
      const intercept = function (resource, options) {
        const url =
          typeof resource === "string"
            ? resource
            : resource instanceof URL
              ? resource.href
              : resource.url;
        if (url === endpoint) {
          const args = JSON.parse(options.body);
          window.__linkOpens.push(args.url);
          return Promise.resolve(
            new Response("null", {
              headers: {
                "Content-Type": "application/json",
                "Tauri-Response": "ok",
              },
            }),
          );
        }
        return original.call(this, resource, options);
      };
      window.fetch = intercept;
      if (window.fetch !== intercept)
        throw new Error("Could not intercept native link transport");
    } else
      window.open = (url) => {
        window.__linkOpens.push(url);
        return null;
      };
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: async (text) => {
        window.__linkCopies.push(text);
      },
    });
    document.addEventListener(
      "contextmenu",
      (event) => {
        setTimeout(() => {
          window.__linkContextPrevented = event.defaultPrevented;
        }, 0);
      },
      true,
    );
  }, native);
}
export async function terminalCell(page, row, col = 1) {
  const line = page
    .locator(".terminal-surface:visible .xterm-rows > div")
    .nth(row - 1);
  await line.waitFor();
  const rect = await line.boundingBox();
  const cellWidth = await until(() =>
    page
      .locator(".terminal-surface:visible .xterm-rows > div")
      .first()
      .evaluate((row) => {
        // The renderer may split the calibration text into several spans.
        const span = row.querySelector("span");
        if (!span?.textContent?.length) return;
        return span.getBoundingClientRect().width / span.textContent.length;
      }),
  );
  assert.ok(rect && cellWidth);
  return {
    x: rect.x + (col - 0.5) * cellWidth,
    y: rect.y + rect.height / 2,
  };
}
export async function hoverLink(page, row, col = 1, expected = plain) {
  let point = await terminalCell(page, row, col);
  const blank = await terminalCell(page, 15, 2);
  await page.mouse.move(blank.x, blank.y);
  await page.mouse.move(point.x, point.y);
  await until(async () => {
    if ((await page.locator(".terminal-surface:visible").getAttribute("title"))?.includes(expected))
      return true;
    // A pending fit/ConPTY repaint invalidates both hover and cell geometry.
    // Re-enter the actual current cell instead of waiting at a stale point.
    point = await terminalCell(page, row, col);
    const blank = await terminalCell(page, 15, 2);
    await page.mouse.move(blank.x, blank.y);
    await page.mouse.move(point.x, point.y);
    return false;
  });
  return point;
}
export async function exerciseTerminalLinks(
  page,
  onLinkActions = async () => {},
) {
  await until(async () =>
    /Production\sadmin/.test(
      await page.locator(".terminal-surface:visible").textContent(),
    ),
  );
  let point = await hoverLink(page, 2);
  await page.mouse.click(point.x, point.y);
  assert.deepEqual(await page.evaluate(() => window.__linkOpens), []);
  await hoverLink(page, 2);
  await page.keyboard.down("Control");
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  // A terminal redraw may clear its hover between press and release.
  await page
    .locator(".terminal-surface:visible .xterm")
    .dispatchEvent("mouseleave");
  await page.mouse.up();
  await page.keyboard.up("Control");
  await until(
    async () => (await page.evaluate(() => window.__linkOpens)).length === 1,
    5000,
  );
  assert.deepEqual(await page.evaluate(() => window.__linkOpens), [plain]);

  await hoverLink(page, 2);
  await page.mouse.click(point.x, point.y, { button: "right" });
  const menu = page.getByRole("menu", { name: "Terminal link actions" });
  await menu.waitFor();
  const menuBox = await menu.boundingBox();
  const viewport = await page.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
  }));
  assert.ok(menuBox.x >= 8 && menuBox.x + menuBox.width <= viewport.width - 7);
  assert.ok(
    menuBox.y >= 8 && menuBox.y + menuBox.height <= viewport.height - 7,
  );
  assert.ok(
    Math.abs(menuBox.x - point.x) < 2 && Math.abs(menuBox.y - point.y) < 2,
    "An unobstructed link menu must anchor at the pointer",
  );
  await until(
    async () =>
      (await page.evaluate(() => window.__linkContextPrevented)) === true,
    5000,
  );
  assert.deepEqual(await page.evaluate(() => window.__linkOpens), [plain]);
  const open = menu.getByRole("menuitem", { name: /Open link/ });
  const copy = menu.getByRole("menuitem", { name: "Copy link address" });
  await until(() => open.evaluate((e) => document.activeElement === e));
  await page.keyboard.press("ArrowDown");
  assert.equal(await copy.evaluate((e) => document.activeElement === e), true);
  await page.keyboard.press("Enter");
  await until(
    async () => (await page.evaluate(() => window.__linkCopies)).length === 1,
  );
  assert.deepEqual(await page.evaluate(() => window.__linkCopies), [plain]);
  await menu.waitFor({ state: "hidden" });

  point = await hoverLink(page, 4, 2, labeled);
  await page.mouse.click(point.x, point.y, { button: "right" });
  await menu.waitFor();
  assert.equal(
    await menu.locator(".terminal-link-target").innerText(),
    labeled,
  );
  await copy.click();
  assert.deepEqual(await page.evaluate(() => window.__linkCopies), [
    plain,
    labeled,
  ]);
  await hoverLink(page, 4, 2, labeled);
  await page.mouse.click(point.x, point.y, { button: "right" });
  await open.click();
  await until(
    async () => (await page.evaluate(() => window.__linkOpens)).length === 2,
  );
  assert.deepEqual(await page.evaluate(() => window.__linkOpens), [
    plain,
    labeled,
  ]);

  point = await hoverLink(page, 8, 15);
  await page.mouse.click(point.x, point.y, { button: "right" });
  await menu.waitFor();
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  assert.equal(
    await page
      .locator(".terminal-surface:visible textarea")
      .evaluate((e) => document.activeElement === e),
    true,
  );
  point = await hoverLink(page, 11, 5, wrapped);
  await page.mouse.click(point.x, point.y, { button: "right" });
  await copy.click();
  assert.deepEqual(await page.evaluate(() => window.__linkCopies), [
    plain,
    labeled,
    wrapped,
  ]);
  await onLinkActions();

  // Disallowed protocols and normal terminal text retain the normal context menu.
  point = await terminalCell(page, 6, 2);
  await page.mouse.move(point.x, point.y);
  await page.keyboard.down("Control");
  await page.mouse.click(point.x, point.y);
  await page.keyboard.up("Control");
  await page.mouse.click(point.x, point.y, { button: "right" });
  assert.equal(await menu.count(), 0);
  assert.deepEqual(await page.evaluate(() => window.__linkOpens), [
    plain,
    labeled,
  ]);
  await page.keyboard.press("Escape");
  point = await terminalCell(page, 16, 3);
  await page.mouse.click(point.x, point.y, { button: "right" });
  await until(
    async () =>
      (await page.evaluate(() => window.__linkContextPrevented)) === false,
  );
  assert.equal(await menu.count(), 0);
  await page.keyboard.press("Escape");
}
