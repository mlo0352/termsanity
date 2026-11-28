// Builds a release folder for review/upload; does not publish to any service.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  existsSync,
} from "node:fs";
import { join, resolve, basename } from "node:path";
import {
  GITHUB_RELEASES,
  manifestFor,
  authenticode,
} from "./release-tools.mjs";
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const key =
  process.env.TAURI_SIGNING_PRIVATE_KEY ||
  process.env.TERMSANITY_SIGNING_KEY ||
  join(
    process.env.LOCALAPPDATA || process.env.HOME,
    ".termsanity-signing",
    "updater.key",
  );
if (!existsSync(key) && !process.env.TAURI_SIGNING_PRIVATE_KEY)
  throw new Error(
    "Set TAURI_SIGNING_PRIVATE_KEY or run node scripts/setup-update-key.mjs first",
  );
const env = {
  ...process.env,
  TAURI_SIGNING_PRIVATE_KEY: existsSync(key) ? readFileSync(key,"utf8").trim() : key,
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD:
    process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD || "",
  CARGO_TARGET_DIR: resolve("src-tauri/target"),
  CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || "2",
};
const run = (args) => {
  const r = spawnSync(process.execPath, args, {
    env,
    stdio: "inherit",
    windowsHide: true,
  });
  if (r.status !== 0) throw new Error("Release build/signing failed");
};
const config = resolve(".test-data", "release-build.json");
mkdirSync(".test-data", { recursive: true });
writeFileSync(
  config,
  JSON.stringify({ bundle: { createUpdaterArtifacts: true } }),
);
if (!process.argv.includes("--skip-build"))
  run([
    "node_modules/@tauri-apps/cli/tauri.js",
    "build",
    "--bundles",
    "nsis",
    "--config",
    config,
  ]);
const bundle = resolve("src-tauri/target/release/bundle/nsis");
const found = readdirSync(bundle).filter(
  (n) =>
    n.endsWith("-setup.exe") &&
    n.startsWith(
      JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"))
        .productName +
        "_" +
        pkg.version +
        "_",
    ),
);
if (found.length !== 1)
  throw new Error(
    "Expected exactly one installer matching the current version",
  );
const file = join(bundle, found[0]);
authenticode(file, env);
// Sign after Authenticode, binding the signature to the manifest version.
run([
  "node_modules/@tauri-apps/cli/tauri.js",
  "signer",
  "sign",
  "--app-version",
  pkg.version,
  file,
]);
const manifest = manifestFor({
  version: pkg.version,
  notes: process.env.TERMSANITY_RELEASE_NOTES || "",
  artifact: basename(file),
  signature: readFileSync(file + ".sig", "utf8"),
  baseUrl:
    process.env.TERMSANITY_RELEASE_BASE_URL ||
    `${GITHUB_RELEASES}/download/v${pkg.version}/`,
});
const out = resolve("dist/release");
mkdirSync(out, { recursive: true });
copyFileSync(file, join(out, basename(file)));
copyFileSync(file + ".sig", join(out, basename(file) + ".sig"));
writeFileSync(
  join(out, "latest.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);
writeFileSync("dist/latest.json", JSON.stringify(manifest, null, 2) + "\n");
console.log(
  "Signed artifacts and latest.json ready in " +
    out +
    ". Nothing was uploaded.",
);
