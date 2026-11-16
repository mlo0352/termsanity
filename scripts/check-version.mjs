// The version is reported by the desktop shell, the controller, the MCP server
// and the provider client. Drift between them makes the app lie about itself,
// so fail the check instead of shipping a mismatch.
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(path, "utf8");
const pkg = JSON.parse(read("package.json")).version;
const cargo = /^version = "([^"]+)"/m.exec(read("src-tauri/Cargo.toml"))?.[1];
const tauri = JSON.parse(read("src-tauri/tauri.conf.json")).version;
const source = /VERSION = "([^"]+)"/.exec(read("service/version.ts"))?.[1];

const versions = { pkg, cargo, tauri, source };
const unique = new Set(Object.values(versions));
if (unique.size !== 1) {
  console.error("Version mismatch:", versions);
  process.exit(1);
}
console.log(`Version ${pkg} is consistent across package, Cargo, Tauri and service.`);
