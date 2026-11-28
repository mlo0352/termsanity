import { test, expect } from "@playwright/test";
import { toolingService } from "../tooling-helper.mjs";
import {
  installLinkSpies,
  exerciseTerminalLinks,
} from "../terminal-links-helper.mjs";
import { resolve, join } from "node:path";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
let s: any, project: any, input: string;
const cleanup: (() => Promise<void>)[] = [];
test.beforeAll(async () => {
  s = await toolingService(
    { after: (fn: any) => cleanup.push(fn) },
    "ui-terminal-links",
  );
  project = (await s.rpc("snapshot")).projects[0];
  input = join(s.dir, "mouse-input.txt");
  const session = await s.rpc("session.create", {
    projectId: project.id,
    title: "Link fixture",
    executable: process.execPath,
    args: [resolve("tests/fixtures/terminal-links.cjs"), input],
    cwd: project.root,
  });
  const tab = randomUUID();
  await s.rpc("layout.save", {
    projectId: project.id,
    revision: project.revision,
    layout: {
      ...project.layout,
      tabs: [
        { id: tab, kind: "terminal", title: "Links", subjectId: session.id },
      ],
      active: tab,
    },
  });
  await s.rpc("session.start", { id: session.id });
});
test.afterAll(async () => {
  for (const fn of cleanup) await fn();
});
test("Ctrl+click and keyboard-accessible link menus use actual targets for plain, OSC 8, Unicode and wrapped links", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/__bootstrap", (r) => r.fulfill({ json: s.creds }));
  await page.goto("/?project=" + project.id);
  await expect(page.getByTestId("service-connection")).toHaveAttribute(
    "data-connected",
    "true",
  );
  await installLinkSpies(page);
  let received = "";
  await exerciseTerminalLinks(page, async () => {
    received = await readFile(input, "utf8");
  });
  // Only ordinary clicks above may reach the fixture; link-menu arrows/Enter/Escape cannot.
  expect(received).not.toContain("\x1b[B");
  expect(received).not.toContain("\r");
  // Ctrl+clicks on the supported links must not be reported as CLI mouse input (modifier 16).
  expect(received).not.toMatch(/\x1b\[<1[6-9];/);
  expect(errors).toEqual([]);
});
