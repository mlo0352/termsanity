import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { once } from "node:events";
import { toolingService, until } from "./tooling-helper.mjs";
test(
  "test history survives a controller crash and its verified shell is reaped without reporting a pass",
  { timeout: 45000 },
  async (t) => {
    const s = await toolingService(t, "runner-recovery"),
      root = join(s.dir, "project");
    await mkdir(root);
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({
        private: true,
        scripts: {
          slow: 'node -e "console.log(12345);setInterval(()=>{},1000)"',
        },
      }),
    );
    const p = await s.rpc("project.create", { name: "Recovery test", root }),
      run = await s.rpc("test.run", { projectId: p.id, script: "slow" });
    await until(async () =>
      (await s.rpc("test.get", { id: run.id })).output.includes("12345"),
    );
    const dead = once(s.child, "exit");
    s.child.kill();
    await dead;
    const resumed = await toolingService(t, "runner-recovery", s.dir);
    const restored = await resumed.rpc("test.get", { id: run.id });
    assert.equal(restored.state, "error");
    assert.match(restored.error, /restarted/);
    assert.match(restored.output, /12345/);
    await until(() => {
      try {
        process.kill(run.pid, 0);
        return false;
      } catch {
        return true;
      }
    });
    await resumed.rpc("test.clear", { projectId: p.id });
    assert.equal(
      (await resumed.rpc("test.history", { projectId: p.id })).runs.length,
      0,
    );
  },
);
