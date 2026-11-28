// Ship actual dependency license/notice files, including native runtime crates.
// Generated content contains package identities and license texts, never local paths.
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
const entries = [];
function add(name, version, license, root, repository) {
  const texts = [];
  for (const directory of [root, join(root, "licenses")]) {
    if (!existsSync(directory)) continue;
    for (const file of readdirSync(directory, { withFileTypes: true }).sort(
      (a, b) => a.name.localeCompare(b.name),
    )) {
      if (
        !file.isFile() ||
        !(
          /^(?:licen[cs]e|copying|notice)(?:$|[._-])/i.test(file.name) ||
          directory.endsWith("licenses")
        )
      )
        continue;
      const text = readFileSync(join(directory, file.name), "utf8");
      if (text.length <= 300000) texts.push(`${file.name}\n${text.trim()}`);
    }
  }
  entries.push(
    `${name} ${version}\nLicense: ${license || "See package license"}${repository ? "\nSource: " + repository : ""}\n${texts.join("\n\n")}`,
  );
}
const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
for (const [path, pkg] of Object.entries(lock.packages)) {
  if (!path || pkg.dev || !existsSync(join(path, "package.json"))) continue;
  const installed = JSON.parse(
    readFileSync(join(path, "package.json"), "utf8"),
  );
  add(
    installed.name,
    installed.version,
    installed.license,
    resolve(path),
    typeof installed.repository === "string"
      ? installed.repository
      : installed.repository?.url,
  );
}
const metadata = spawnSync(
  "cargo",
  [
    "metadata",
    "--manifest-path",
    "src-tauri/Cargo.toml",
    "--locked",
    "--format-version",
    "1",
  ],
  { encoding: "utf8", windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
);
if (metadata.status !== 0)
  throw new Error(
    "Could not collect native dependency notices: " + metadata.stderr,
  );
for (const pkg of JSON.parse(metadata.stdout).packages) {
  if (pkg.name === "termsanity") continue;
  add(
    pkg.name,
    pkg.version,
    pkg.license,
    dirname(pkg.manifest_path),
    pkg.repository,
  );
}
entries.sort((a, b) => a.localeCompare(b));
const header =
  "TermSanity third-party notices\n\nThis application includes the dependencies below. Their license texts remain the property of their respective authors.\nNode.js and its bundled dependencies: see NODE-LICENSE.txt beside this file.\nOptional agent CLIs retain their own licenses in their app-managed installation folders.\n\n";
writeFileSync(
  "runtime/THIRD_PARTY_NOTICES.txt",
  header + entries.join("\n\n" + "=".repeat(72) + "\n\n") + "\n",
);
console.log(`Bundled notices for ${entries.length} dependency packages.`);
