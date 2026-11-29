import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import vm from "node:vm";
import { hidePtyHelper } from "../scripts/hide-pty-helper.mjs";

test("packaged node-pty process probe suppresses console windows and still returns its process list", async () => {
  const path = new URL(
    "../node_modules/node-pty/lib/windowsPtyAgent.js",
    import.meta.url,
  );
  const actual = hidePtyHelper(await readFile(path, "utf8"));
  const realRequire = createRequire(path);
  const module = { exports: {} };
  let forkOptions;
  vm.runInNewContext(
    actual,
    {
      exports: module.exports,
      module,
      __dirname: new URL(".", path).pathname,
      require: (name) =>
        name === "child_process"
          ? {
              fork: (file, args, options) => {
                assert.ok(file.endsWith("conpty_console_list_agent"));
                assert.deepEqual(Array.from(args), ["1234"]);
                forkOptions = options;
                return {
                  on: (event, listener) => {
                    assert.equal(event, "message");
                    queueMicrotask(() =>
                      listener({ consoleProcessList: [1234, 5678] }),
                    );
                  },
                };
              },
            }
          : realRequire(name),
      setTimeout,
      clearTimeout,
      process,
      Buffer,
      console,
    },
    { filename: path.pathname },
  );
  const probe = Object.create(module.exports.WindowsPtyAgent.prototype);
  probe._innerPid = 1234;
  assert.deepEqual(await probe._getConsoleProcessList(), [1234, 5678]);
  assert.equal(forkOptions.windowsHide, true);
  assert.throws(() => hidePtyHelper(actual), /review/);
});
