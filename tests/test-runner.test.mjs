import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await mkdir(".test-data", { recursive: true });
const file = resolve(".test-data/runner-test.mjs");
await build({
  entryPoints: ["service/runner.ts"],
  platform: "node",
  format: "esm",
  bundle: true,
  outfile: file,
});
const { TestRunner, testScripts, packageManager } = await import(
  pathToFileURL(file)
);

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "termsanity-runner-"));
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify(
      {
        name: "fixture",
        version: "1.0.0",
        private: true,
        scripts: {
          pass: "node -e \"console.log('suite ok')\"",
          fail: "node -e \"console.error('boom'); process.exit(3)\"",
          slow: "node -e \"setTimeout(() => {}, 30000)\"",
          spam: "node -e \"for (let i = 0; i < 50000; i++) console.log('line ' + i)\"",
          "test:unit": "node -e \"console.log('unit ok')\"",
          "bad name;whoami": "node -e \"console.log('never')\"",
        },
      },
      null,
      2,
    ),
  );
  return dir;
}

async function waitFor(runner, id, predicate) {
  let last;
  for (let i = 0; i < 400; i++) {
    last = runner.get(id);
    if (predicate(last)) return last;
    await sleep(100);
  }
  throw new Error("the run never settled: " + JSON.stringify(last));
}

test("only scripts the project declares are offered", async (t) => {
  const dir = await fixture();
  t.after(() => rm(dir, { recursive: true, force: true }));
  // A name carrying shell syntax is not a script this pane will ever run.
  assert.deepEqual(
    testScripts(dir).map((s) => s.name),
    ["pass", "fail", "slow", "spam", "test:unit"],
  );
  assert.equal(testScripts(dir)[0].command, "npm run pass");
  assert.equal(packageManager(dir), "npm");
  assert.deepEqual(testScripts(join(dir, "missing")), []);
});

test("a run reports its exit code and the tail of a huge output", async (t) => {
  const dir = await fixture();
  const runner = new TestRunner();
  t.after(async () => {
    runner.dispose();
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });

  const started = runner.start("project-a", dir, "pass");
  assert.equal(started.state, "running");
  assert.equal(started.command, "npm run pass");
  const done = await waitFor(runner, started.id, (r) => r.state !== "running");
  assert.equal(done.state, "passed", done.output);
  assert.equal(done.exitCode, 0);
  assert.match(done.output, /suite ok/);
  assert.ok(done.finishedAt, "the run records when it finished");
  // Runs are scoped to their project.
  assert.equal(runner.list("project-a").length, 1);
  assert.equal(runner.list("project-b").length, 0);
  assert.equal(runner.list("project-a")[0].output, "", "a list carries no output");

  const failed = runner.start("project-a", dir, "fail");
  const broke = await waitFor(runner, failed.id, (r) => r.state !== "running");
  assert.equal(broke.state, "failed");
  assert.equal(broke.exitCode, 3);
  assert.match(broke.output, /boom/);

  const noisy = runner.start("project-a", dir, "spam");
  const capped = await waitFor(runner, noisy.id, (r) => r.state !== "running");
  assert.equal(capped.truncated, true, "a run that prints without end is capped");
  assert.match(capped.output, /^\[earlier output was dropped/);
  assert.match(capped.output, /line 49999/);
});

test("an unknown script is refused and a run can be stopped", async (t) => {
  const dir = await fixture();
  const runner = new TestRunner();
  t.after(async () => {
    runner.dispose();
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  assert.throws(() => runner.start("p", dir, "nope"), /no "nope" script/i);
  assert.throws(
    () => runner.start("p", dir, "bad name;whoami"),
    /no "bad name;whoami" script/i,
    "shell syntax is not a script name",
  );
  assert.equal(runner.get("missing"), undefined);

  const slow = runner.start("p", dir, "slow");
  assert.throws(
    () => runner.start("p", dir, "pass"),
    /already going/i,
    "one run per project, so a second cannot fight for the terminal",
  );
  runner.stop(slow.id);
  const stopped = await waitFor(runner, slow.id, (r) => r.state === "stopped");
  assert.equal(stopped.state, "stopped");

  // Stopping frees the project for the next run.
  const next = runner.start("p", dir, "pass");
  const done = await waitFor(runner, next.id, (r) => r.state !== "running");
  assert.equal(done.state, "passed");
});

async function service(dir) {
  const child = spawn(
    process.execPath,
    [resolve("runtime/service.cjs"), "--data", dir],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 120; i++) {
    await sleep(250);
    try {
      const credentials = JSON.parse(
        readFileSync(join(dir, "service.json"), "utf8"),
      );
      if (credentials.port) return { child, credentials, log: () => log };
    } catch {}
  }
  child.kill();
  throw new Error("The service did not start. " + log);
}

test("the pane runs a project script through the service", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "termsanity-runner-service-"));
  const root = join(dir, "project");
  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "runner-fixture",
      version: "1.0.0",
      private: true,
      scripts: {
        pass: "node -e \"console.log('suite ok')\"",
        "test:unit": "node -e \"console.log('unit ok')\"",
      },
    }),
  );
  const { child, credentials } = await service(dir);
  t.after(async () => {
    child.kill();
    await sleep(500);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  const rpc = async (method, params = {}) => {
    const response = await fetch(`http://127.0.0.1:${credentials.port}/rpc`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credentials.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ method, params }),
      signal: AbortSignal.timeout(20000),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "request failed");
    return body.result;
  };

  const project = await rpc("project.create", { name: "Runner", root });
  const planned = await rpc("test.list", { projectId: project.id });
  assert.deepEqual(
    planned.scripts.map((s) => s.name),
    ["pass", "test:unit"],
  );
  assert.equal(planned.runs.length, 0);

  const started = await rpc("test.run", { projectId: project.id, script: "pass" });
  let run = started;
  for (let i = 0; i < 100 && run.state === "running"; i++) {
    await sleep(200);
    run = await rpc("test.get", { id: started.id });
  }
  assert.equal(run.state, "passed", run.output);
  assert.match(run.output, /suite ok/);

  const listed = await rpc("test.list", { projectId: project.id });
  assert.equal(listed.runs.length, 1);
  assert.equal(listed.runs[0].state, "passed");
  assert.equal(listed.runs[0].output, "", "the list does not ship output");

  // Who ran what is part of the record, not just a private pane.
  const audited = await rpc("events.search", {
    projectId: project.id,
    type: "test.run",
  });
  assert.ok(
    audited.some((e) => /pass started/.test(e.text)),
    "a run reaches the event log",
  );

  await assert.rejects(
    () => rpc("test.run", { projectId: project.id, script: "missing" }),
    /no "missing" script/i,
  );
});
