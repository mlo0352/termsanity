import { spawn } from "node:child_process";
import { join } from "node:path";
import { openSync, closeSync, unlinkSync } from "node:fs";
import {
  dataDir,
  readJSON,
  atomicJSON,
  alive,
  acquireLock,
  releaseLock,
} from "./common";
import { runHost } from "./host";
import { runCoordinator } from "./coordinator";
import { configureLogging } from "./diagnostics";
import { runApplicationInstaller } from "./installation";
const dir = dataDir();
// Scoped to this app's data folder; never change the user's PATH or global CLI.
process.env.TERMSANITY_TOOLS_ROOT = join(dir, "tools");
if (process.argv.includes("--install-app")) {
  runApplicationInstaller().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
} else if (process.argv.includes("--host")) {
  runHost(dir, process.argv[process.argv.indexOf("--host") + 1]).catch((e) => {
    console.error(e);
    process.exit(1);
  });
} else if (process.argv.includes("--supervisor")) {
  configureLogging(dir);
  const lock = join(dir, "supervisor.json");
  if (!acquireLock(dir, "supervisor")) process.exit(0);
  atomicJSON(lock, { pid: process.pid });
  let failures: number[] = [];
  function launch() {
    const log = openSync(join(dir, "controller.log"), "a");
    const child = spawn(process.execPath, [process.argv[1], "--data", dir], {
      windowsHide: true,
      stdio: ["ignore", log, log],
    });
    closeSync(log);
    child.on("exit", (code) => {
      if (code === 0) {
        releaseLock(dir, "supervisor");
        try {
          unlinkSync(lock);
        } catch {}
        process.exit(0);
      }
      failures = failures.filter((t) => Date.now() - t < 60000);
      failures.push(Date.now());
      if (failures.length >= 5) {
        console.error(
          "Controller crash loop. Automatic restarts stopped. Check controller.log.",
        );
        releaseLock(dir, "supervisor");
        try {
          unlinkSync(lock);
        } catch {}
        process.exit(1);
      }
      setTimeout(launch, Math.min(1000 * 2 ** failures.length, 15000));
    });
    child.on("error", (e) => {
      console.error(e);
      process.exit(1);
    });
  }
  launch();
} else {
  configureLogging(dir);
  if (!acquireLock(dir, "controller")) process.exit(0);
  process.on("exit", () => releaseLock(dir, "controller"));
  runCoordinator(dir).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
