import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { execFileSync } from "node:child_process";
test("logging rotates during a running process, caps lines and re-redacts older log tails", async () => {
  const dir = resolve(".test-data", "log-rotation-" + randomUUID());
  await mkdir(dir, { recursive: true });
  const script = join(dir, "fixture.mjs");
  await build({
    stdin: {
      contents: `import {configureLogging,logLine,readLogTail} from './service/diagnostics.ts';import {writeFileSync} from 'node:fs';import {join} from 'node:path';const root=process.argv[2];configureLogging(root);const file=join(root,'service.log');for(let i=0;i<3;i++){writeFileSync(file,'x'.repeat(4*1024*1024));logLine('error','Authorization: Bearer PRIVATE_BEARER','y'.repeat(10000));}writeFileSync(file,'old Authorization: Bearer OLD_SECRET\\n',{flag:'a'});console.log(JSON.stringify({tail:readLogTail(root)}));`,
      resolveDir: process.cwd(),
    },
    outfile: script,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const result = JSON.parse(
    execFileSync(process.execPath, [script, dir], {
      encoding: "utf8",
      windowsHide: true,
    }),
  );
  assert.doesNotMatch(result.tail, /PRIVATE_BEARER|OLD_SECRET/);
  assert.match(result.tail, /REDACTED/);
  assert.ok((await stat(join(dir, "service.log"))).size < 4600);
  assert.equal((await stat(join(dir, "service.log.1"))).size, 4 * 1024 * 1024);
  assert.ok(
    (await readFile(join(dir, "service.log"), "utf8")).split("\n")[0].length <=
      4000,
  );
});
