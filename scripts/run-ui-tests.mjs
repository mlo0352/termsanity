import { requireGuiIsolation } from "../tests/gui-isolation.mjs";
import { run } from "./release-common.mjs";
requireGuiIsolation({ physicalInput: true });
run(process.execPath, [
  "node_modules/@playwright/test/cli.js",
  "test",
  ...process.argv.slice(2),
]);
