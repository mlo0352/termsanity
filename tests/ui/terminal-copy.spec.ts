import { test, expect } from "@playwright/test";
import { toolingService, until } from "../tooling-helper.mjs";
import { exerciseCopy } from "../terminal-copy-helper.mjs";
import { resolve, join } from "node:path";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
test("Ctrl+C and Ctrl+Shift+C copy terminal selections without stopping the process; plain Ctrl+C remains an interrupt", async ({
  page,
}) => {
  const cleanup: (() => Promise<unknown>)[] = [];
  const s = await toolingService(
    { after: (fn: any) => cleanup.push(fn) },
    "ui-copy",
  );
  try {
    const p = (await s.rpc("snapshot")).projects[0],
      input = join(s.dir, "input.txt");
    let session = await s.rpc("session.create", {
      projectId: p.id,
      title: "Copy terminal",
      executable: process.execPath,
      args: [resolve("tests/fixtures/copy-terminal.cjs"), input],
      cwd: p.root,
    });
    await s.rpc("session.start", { id: session.id });
    session = await until(async () => {
      const v = (await s.rpc("snapshot")).sessions.find(
        (s: any) => s.id === session.id,
      );
      return v.state === "running" && v;
    });
    const tab = randomUUID();
    await s.rpc("layout.save", {
      projectId: p.id,
      revision: p.revision,
      layout: {
        ...p.layout,
        tabs: [
          {
            id: tab,
            kind: "terminal",
            title: "Copy terminal",
            subjectId: session.id,
          },
        ],
        active: tab,
      },
    });
    await page.route("**/__bootstrap", (r) => r.fulfill({ json: s.creds }));
    await page.goto("/?project=" + p.id);
    await expect(page.getByTestId("service-connection")).toHaveAttribute(
      "data-connected",
      "true",
    );
    await exerciseCopy(page, session, s.rpc, () => readFile(input, "utf8"));
  } finally {
    for (const fn of cleanup) await fn();
  }
});
