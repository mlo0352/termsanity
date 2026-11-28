import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import versions from "../shared/version.cjs";
export function setVersion(root, next) {
  if (!versions.validVersion(next) || next.includes("+"))
    throw Error("Use a semantic version, such as 0.2.15.");
  const read = (name) => readFileSync(resolve(root, name), "utf8");
  const old = JSON.parse(read("package.json")).version;
  if (versions.compareVersions(next, old) <= 0)
    throw Error("The release version must increase.");
  const edits = new Map();
  for (const name of [
    "package.json",
    "package-lock.json",
    "src-tauri/tauri.conf.json",
  ]) {
    const value = JSON.parse(read(name));
    value.version = next;
    if (name === "package-lock.json") value.packages[""].version = next;
    edits.set(name, JSON.stringify(value, null, 2) + "\n");
  }
  edits.set(
    "service/version.ts",
    read("service/version.ts").replace(
      /VERSION = "[^"]+"/,
      `VERSION = "${next}"`,
    ),
  );
  edits.set(
    "src-tauri/Cargo.toml",
    read("src-tauri/Cargo.toml").replace(
      /^version = "[^"]+"/m,
      `version = "${next}"`,
    ),
  );
  const lock = read("src-tauri/Cargo.lock");
  const cargo = lock.replace(
    /(name = "termsanity"\r?\nversion = ")[^"]+("\r?\n)/,
    `$1${next}$2`,
  );
  if (lock === cargo)
    throw Error("The app version was not found in Cargo.lock.");
  edits.set("src-tauri/Cargo.lock", cargo);
  for (const [name, value] of edits) {
    const crlf = read(name).includes("\r\n");
    writeFileSync(
      resolve(root, name),
      value.replace(/\r?\n/g, crlf ? "\r\n" : "\n"),
    );
  }
  const notes = resolve(root, `docs/releases/${next}.md`);
  if (!existsSync(notes))
    writeFileSync(
      notes,
      `# TermSanity ${next}\n\nDescribe the changes and relevant validation before publishing.\n`,
    );
  return next;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  console.log(
    "Version set to " + setVersion(process.cwd(), process.argv[2] || ""),
  );
}
