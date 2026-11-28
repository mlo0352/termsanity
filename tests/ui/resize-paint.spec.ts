import { test, expect } from "@playwright/test";
import { toolingService, until } from "../tooling-helper.mjs";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { readFile } from "node:fs/promises";
let service: any, project: any, session: any, log: string;
const cleanup: (() => Promise<unknown>)[] = [];
test.beforeAll(async () => {
  service = await toolingService(
    { after: (fn: any) => cleanup.push(fn) },
    "ui-resize-paint",
  );
  project = await service.rpc("project.create", {
    name: "Repaint fixture",
    root: service.dir,
  });
  log = join(service.dir, "paint.jsonl");
  session = await service.rpc("session.create", {
    projectId: project.id,
    title: "History rebuild",
    cwd: service.dir,
    executable: process.execPath,
    args: [resolve("tests/fixtures/resize-repaint.cjs"), log],
  });
  const tab = randomUUID();
  await service.rpc("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout: {
      ...project.layout,
      tabs: [
        {
          id: tab,
          kind: "terminal",
          subjectId: session.id,
          title: session.title,
        },
      ],
      active: tab,
    },
  });
  await service.rpc("session.start", { id: session.id });
  session = await until(async () => {
    const s = (await service.rpc("snapshot")).sessions.find(
      (s: any) => s.id === session.id,
    );
    return s?.state === "running" && s.pid && s;
  });
});
test.afterAll(async () => {
  for (const fn of cleanup) await fn();
});
test.beforeEach(async ({ page }) => {
  await page.route("**/__bootstrap", (r) => r.fulfill({ json: service.creds }));
  await page.goto("/?project=" + project.id);
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
  await expect
    .poll(() => page.locator(".xterm-screen").first().innerText(), {
      timeout: 15000,
    })
    .toContain("FINAL FRAME");
  await expect(page.locator(".terminal-resize-frame")).toHaveCount(0);
});
test("a slow full-history rebuild is parsed live but never painted line by line", async ({
  page,
}) => {
  await page.evaluate(() => {
    (window as any).__paintFrames = [];
    const sample = () => {
      const frame = document.querySelector(".terminal-resize-frame");
      const visible = frame || document.querySelector(".xterm .xterm-screen");
      (window as any).__paintFrames.push({
        held: !!frame,
        text: visible?.textContent || "",
      });
      (window as any).__paintRaf = requestAnimationFrame(sample);
    };
    sample();
  });
  const before = await page.locator(".xterm .xterm-screen").innerText();
  await page.setViewportSize({ width: 1230, height: 850 });
  const frame = page.locator(".terminal-resize-frame");
  await expect(frame).toBeVisible();
  await expect
    .poll(() => page.locator(".xterm .xterm-screen").innerText())
    .toContain("REBUILD_ROW");
  await expect(frame).toHaveText(before.replace(/\s+/g, " ").trim(), {
    useInnerText: true,
  });
  await page.screenshot({ path: join(service.dir, "rebuild-held.png") });
  await expect(frame).toHaveCount(0, { timeout: 10000 });
  await expect(page.locator(".xterm .xterm-screen")).toContainText(
    "FINAL FRAME",
  );
  const frames = await page.evaluate(() => {
    cancelAnimationFrame((window as any).__paintRaf);
    return (window as any).__paintFrames;
  });
  expect(frames.filter((f: any) => f.held).length).toBeGreaterThan(10);
  expect(frames.some((f: any) => f.text.includes("REBUILD_ROW"))).toBe(false);
  const events = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((x: string) => JSON.parse(x));
  expect(events.some((e: any) => e.type === "query-reply")).toBe(true);
  expect(events.some((e: any) => e.type === "query-timeout")).toBe(false);
  const output = await service.rpc("session.output", { id: session.id });
  expect(output.data).toContain("REBUILD_ROW 0300");
  expect(output.data).toContain("REBUILD_ROW 0899");
  expect(
    (await service.rpc("snapshot")).sessions.find(
      (s: any) => s.id === session.id,
    ).pid,
  ).toBe(session.pid);
});
test("keyboard and wheel interaction reveal live output immediately during a rebuild", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1190, height: 850 });
  const frame = page.locator(".terminal-resize-frame");
  await expect(frame).toBeVisible();
  await page.locator(".xterm-helper-textarea").press("ArrowLeft");
  await expect(frame).toHaveCount(0);
  await expect
    .poll(() => page.locator(".xterm .xterm-screen").innerText(), {
      timeout: 15000,
    })
    .toContain("FINAL FRAME");
  await page.setViewportSize({ width: 1120, height: 850 });
  await expect(frame).toBeVisible();
  await page.locator(".terminal-surface").hover();
  await page.mouse.wheel(0, -100);
  await expect(frame).toHaveCount(0);
});

test("continuous output cannot leave a stale frame indefinitely, and disposal removes it", async ({
  page,
}) => {
  const start = new Date("2026-01-01T00:00:00Z");
  await page.clock.install({ time: start });
  await page.clock.pauseAt(new Date(start.getTime() + 1000));
  await page.evaluate(async () => {
    const { terminalResizePaint } =
      await import("/src/terminal-resize-paint.ts");
    const container = document.createElement("div");
    container.id = "paint-deadline-fixture";
    container.style.cssText =
      "position:absolute;width:200px;height:100px;left:10px;top:10px";
    const element = document.createElement("div");
    const screen = document.createElement("div");
    screen.className = "xterm-screen";
    screen.style.cssText = "width:200px;height:100px";
    screen.textContent = "Previous visible frame";
    element.append(screen);
    container.append(element);
    document.body.append(container);
    const term = {
      element,
      rows: 5,
      options: { theme: { background: "#121519" } },
      refresh() {},
      write(data: string, done: () => void) {
        screen.textContent = data;
        done();
      },
    };
    const paint = terminalResizePaint(term, container);
    paint.resize();
    (window as any).__deadlinePaint = paint;
    (window as any).__deadlineWriter = setInterval(
      () => paint.output("Continuous live output"),
      20,
    );
  });
  const frame = page.locator("#paint-deadline-fixture .terminal-resize-frame");
  await expect(frame).toHaveCount(1);
  await page.clock.runFor(4990);
  await expect(frame).toHaveCount(1);
  await page.clock.runFor(30);
  await expect(frame).toHaveCount(0);
  await page.evaluate(() => {
    clearInterval((window as any).__deadlineWriter);
    (window as any).__deadlinePaint.output("\x1b[?2026h");
    (window as any).__deadlinePaint.resize();
  });
  await expect(frame).toHaveCount(1);
  await page.evaluate(() => (window as any).__deadlinePaint.reset());
  await expect(frame).toHaveCount(0);
  await page.evaluate(() => {
    (window as any).__deadlinePaint.resize();
    (window as any).__deadlinePaint.output("New process output");
  });
  await page.clock.runFor(500);
  await expect(frame).toHaveCount(0);
  await page.evaluate(() => (window as any).__deadlinePaint.resize());
  await expect(frame).toHaveCount(1);
  await page.evaluate(() => (window as any).__deadlinePaint.dispose());
  await expect(frame).toHaveCount(0);
  await page.clock.runFor(6000);
  await expect(frame).toHaveCount(0);
});
