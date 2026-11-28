import { requireGuiIsolation } from "../tests/gui-isolation.mjs";
import { run } from "./release-common.mjs";
// Node test workers and detached terminal fixtures can create console windows.
// The full suite therefore belongs on hosted CI even when browsers are headless.
requireGuiIsolation({ physicalInput: true });
run(process.execPath, [
  "--test",
  "--test-concurrency=4",
  "tests/*.test.mjs",
  ...process.argv.slice(2),
]);
