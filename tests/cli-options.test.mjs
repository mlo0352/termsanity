import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { toolingService } from "./tooling-helper.mjs";
const dir = resolve(".test-data", "cli-options-" + randomUUID());
await build({
  entryPoints: [
    "src/cli-defaults.ts",
    "service/cli-launch.ts",
    "service/conversation.ts",
  ],
  outdir: dir,
  bundle: true,
  platform: "node",
  format: "esm",
  outExtension: { ".js": ".mjs" },
});
const load = (file) => import(pathToFileURL(join(dir, file)).href);
const { providerDefaultArgs, parseCommandArguments } = await load(
  "src/cli-defaults.mjs",
);
const { cliLaunch } = await load("service/cli-launch.mjs");
const { exactResumeArgs } = await load("service/conversation.mjs");

test("approval choices use real provider flags; extra options need no JSON or shell", () => {
  assert.deepEqual(providerDefaultArgs("claude"), [
    "--dangerously-skip-permissions",
  ]);
  assert.deepEqual(providerDefaultArgs("claude", false), [
    "--permission-mode",
    "default",
  ]);
  assert.deepEqual(
    parseCommandArguments(
      '--model sonnet --add-dir "C:\\My Project" --name \'two words\' --empty ""',
    ),
    [
      "--model",
      "sonnet",
      "--add-dir",
      "C:\\My Project",
      "--name",
      "two words",
      "--empty",
      "",
    ],
  );
  assert.deepEqual(parseCommandArguments(""), []);
  assert.deepEqual(parseCommandArguments("$(do-nothing) ; &"), [
    "$(do-nothing)",
    ";",
    "&",
  ]);
  assert.throws(
    () => parseCommandArguments('--model "unfinished'),
    /Close the quote/,
  );
  const defaults = providerDefaultArgs("claude");
  defaults.push("changed");
  assert.deepEqual(providerDefaultArgs("claude"), [
    "--dangerously-skip-permissions",
  ]);
  assert.ok(
    !providerDefaultArgs("codex", false).includes("danger-full-access"),
  );
});

test("Claude launch and exact resume retain approvals and explicit custom options", async () => {
  const prior = process.env.USERPROFILE;
  const home = join(dir, "home");
  await mkdir(join(home, ".local/bin"), { recursive: true });
  await writeFile(
    join(home, ".local/bin/claude.exe"),
    "fixture never executed",
  );
  process.env.USERPROFILE = home;
  try {
    const launch = (cliArgs) =>
      cliLaunch({ launch: "claude", cliArgs }, join(dir, "host.json"), "epoch");
    assert.ok(
      launch(undefined).args.includes("--dangerously-skip-permissions"),
    );
    assert.ok(!launch([]).args.includes("--dangerously-skip-permissions"));
    const id = randomUUID();
    const resumed = launch(
      exactResumeArgs(
        "claude",
        [...providerDefaultArgs("claude"), "--model", "sonnet"],
        id,
      ),
    );
    assert.ok(resumed.args.includes("--dangerously-skip-permissions"));
    assert.deepEqual(resumed.args.slice(-2), ["--resume", id]);
  } finally {
    if (prior === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prior;
  }
});

test("new Claude sessions persist unattended defaults; an explicit approval choice survives", async (t) => {
  const s = await toolingService(t, "claude-options");
  const project = (await s.rpc("snapshot")).projects[0];
  for (const explicit of [
    undefined,
    [],
    ["--permission-mode", "default", "--model", "sonnet"],
  ]) {
    const session = await s.rpc("session.create", {
      projectId: project.id,
      title: "Claude options",
      cwd: project.root,
      executable: process.execPath,
      args: [],
      provider: "claude",
      adapter: "cli",
      ...(explicit ? { cliArgs: explicit } : {}),
    });
    const stored = (await s.rpc("snapshot")).sessions.find(
      (v) => v.id === session.id,
    );
    assert.deepEqual(
      stored.cliArgs,
      explicit ?? ["--dangerously-skip-permissions"],
    );
  }
});
