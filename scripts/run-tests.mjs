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
// This fixture temporarily maps first-party names to its synthetic HTTPS
// backend. It owns the hosted machine's hosts file and Freebuff binary cache,
// so it must run after every parallel worker has exited.
run(process.execPath, ["--test", "tests/freebuff-tui-smoke.mjs"]);
