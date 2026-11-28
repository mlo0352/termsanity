import { test, expect } from "@playwright/test";
import { toolingService, until, delay } from "../tooling-helper.mjs";
import {
  codexRepaintFixture,
  samplePaint,
  finishPaintSample,
} from "../codex-repaint-fixture.mjs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";

test("real inline Codex history rebuild paints atomically and keeps its exact process/chat", async ({
  page,
}) => {
  test.setTimeout(60000);
  const dir = resolve(".test-data", "ui-real-repaint-" + randomUUID());
  await mkdir(dir, { recursive: true });
  const fixture = await codexRepaintFixture(dir);
  const cleanup: (() => Promise<unknown>)[] = [];
  let socket: WebSocket | undefined;
  try {
    const s = await toolingService(
      { after: (fn: any) => cleanup.push(fn) },
      "real-repaint",
      dir,
      { CODEX_HOME: fixture.home },
    );
    const project = await s.rpc("project.create", {
      name: "Real Codex repaint",
      root: fixture.cwd,
    });
    const session = await s.rpc("session.create", {
      projectId: project.id,
      title: "Local Codex",
      executable: "powershell.exe",
      args: [],
      cwd: fixture.cwd,
      provider: "codex",
      adapter: "cli",
      cliAutomation: false,
      cliArgs: [
        "--no-daemon",
        "--ask-for-approval",
        "never",
        "--sandbox",
        "read-only",
        "--model",
        "local",
      ],
    });
    const tab = randomUUID();
    await s.rpc("layout.save", {
      projectId: project.id,
      revision: project.revision,
      layout: {
        ...project.layout,
        tabs: [
          {
            id: tab,
            kind: "agent",
            title: "Local Codex",
            subjectId: session.id,
          },
        ],
        active: tab,
      },
    });
    await s.rpc("session.launchAgent", { id: session.id });
    await until(
      async () =>
        (await s.rpc("snapshot")).sessions.find((v: any) => v.id === session.id)
          ?.activity?.state === "idle",
      30000,
    );
    const config = JSON.parse(
      await readFile(join(dir, "hosts", session.id + ".json"), "utf8"),
    );
    socket = new WebSocket(`ws://127.0.0.1:${config.port}`, {
      headers: { Authorization: "Bearer " + config.token },
    });
    await new Promise((r) => socket!.once("open", r));
    socket.send(
      JSON.stringify({
        type: "input",
        data: "Give the controlled test reply. Do not use tools.",
      }),
    );
    // Wait for the native editor to process the paste before pressing Enter.
    await until(
      async () =>
        (await s.rpc("snapshot")).sessions.find((v: any) => v.id === session.id)
          ?.cli?.state === "draft",
    );
    socket.send(JSON.stringify({ type: "input", data: "\r" }));
    await until(
      async () =>
        (await s.rpc("session.output", { id: session.id })).data.includes(
          "FINAL RESIZE FIXTURE LINE",
        ),
      30000,
    );
    await until(
      async () =>
        (await s.rpc("snapshot")).sessions.find((v: any) => v.id === session.id)
          ?.activity?.state === "idle",
    );
    await page.route("**/__bootstrap", (r) => r.fulfill({ json: s.creds }));
    await page.goto("/?project=" + project.id);
    await expect(page.getByTestId("service-connection")).toHaveAttribute(
      "data-connected",
      "true",
    );
    await expect(page.locator(".xterm .xterm-screen")).toContainText(
      "FINAL RESIZE FIXTURE LINE",
    );
    await expect(page.locator(".terminal-resize-frame")).toHaveCount(0);
    const before = (await s.rpc("snapshot")).sessions.find(
      (v: any) => v.id === session.id,
    );
    await samplePaint(page, fixture.count);
    await page.setViewportSize({ width: 1180, height: 850 });
    await expect(page.locator(".terminal-resize-frame")).toBeVisible();
    await expect(page.locator(".terminal-resize-frame")).toHaveCount(0, {
      timeout: 10000,
    });
    await expect(page.locator(".xterm .xterm-screen")).toContainText(
      "FINAL RESIZE FIXTURE LINE",
    );
    const samples = await finishPaintSample(page);
    expect(samples.some((v: any) => v.held)).toBe(true);
    expect(samples.some((v: any) => v.earlyHistory)).toBe(false);
    const after = (await s.rpc("snapshot")).sessions.find(
      (v: any) => v.id === session.id,
    );
    expect(after.pid).toBe(before.pid);
    expect(after.conversation.nativeId).toBe(before.conversation.nativeId);
    expect(fixture.requests()).toBe(1);
    await writeFile(
      join(dir, "verification.json"),
      JSON.stringify(
        {
          realCodex: true,
          inlineMode: true,
          localMockOnly: true,
          modelRequests: fixture.requests(),
          noIntermediateHistoryFrames: true,
          samePid: true,
          sameConversation: true,
          samples: samples.length,
        },
        null,
        2,
      ),
    );
  } finally {
    socket?.close();
    for (const fn of cleanup) await fn();
    await fixture.close();
  }
});
