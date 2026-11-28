// No publishing credentials or signing keys are needed during builds/tests.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { resolve, join, dirname } from "node:path";
import { requireGuiIsolation } from "../tests/gui-isolation.mjs";
import {
  node,
  run,
  pkg,
  source,
  stage,
  sha,
  requiredChecks,
  repo,
} from "./release-common.mjs";
// Validation starts terminal processes and exercises the shared clipboard.
// Refuse before any build or subprocess when no hosted test desktop exists.
requireGuiIsolation({ physicalInput: true });
const version = pkg().version,
  commit = source(),
  out = stage(version),
  checks = [];
if (
  process.env.TERMSANITY_RELEASE_TAG &&
  process.env.TERMSANITY_RELEASE_TAG !== "v" + version
)
  throw Error("The release tag does not match the app version.");
if (process.platform !== "win32")
  throw Error("Windows release packaging requires a native Windows runner.");
mkdirSync(out, { recursive: true });
for (const name of [
  "provenance.json",
  "provenance.json.sig",
  "validation.json",
])
  if (existsSync(join(out, name))) unlinkSync(join(out, name));
const npm =
  process.env.npm_execpath ||
  join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
const check = (name, fn) => {
  const at = Date.now();
  console.log("\nChecking " + name);
  fn();
  if (source() !== commit) throw Error("The release source changed during " + name);
  checks.push({ name, status: "passed", milliseconds: Date.now() - at });
  if (process.env.GITHUB_ACTIONS === "true")
    console.log("::notice title=TermSanity validation::" + name + " passed");
};
check("version/type check", () => node(npm, ["run", "check"]));
// Exercise service/browser behavior before the costly native compilation.
// The final native build rebuilds this same committed frontend/runtime.
node(npm, ["run", "build"]);
if (source() !== commit) throw Error("The frontend build changed release source.");
check("service tests", () => node(npm, ["test"]));
check("UI tests", () => node(npm, ["run", "test:ui"]));
node(npm, ["run", "dist"]);
if (source() !== commit) throw Error("The native build changed release source.");
check("Rust tests", () =>
  run("cargo", [
    "test",
    "--manifest-path",
    "src-tauri/Cargo.toml",
    "--release",
    "--bin",
    "termsanity",
    "--jobs",
    "2",
  ]),
);
check("native terminal recovery", () =>
  node("tests/native-smoke.mjs", ["TermSanity.exe"]),
);
check("native background startup", () =>
  node("tests/native-background-startup.mjs", ["TermSanity.exe"]),
);
check("native active-work preflight", () =>
  node("tests/native-startup.mjs", ["TermSanity.exe"]),
);
check("native portable repair", () =>
  node("tests/native-sharing.mjs", ["TermSanity.exe"]),
);
let baseline = process.env.TERMSANITY_BASELINE_EXE;
if (!baseline) {
  const area = resolve(".test-data", "release-baseline");
  mkdirSync(area, { recursive: true });
  run("gh", [
    "release",
    "download",
    "v0.1.6",
    "--repo",
    repo,
    "--pattern",
    "TermSanity.exe*",
    "--dir",
    area,
    "--clobber",
  ]);
  baseline = join(area, "TermSanity.exe");
  if (
    !readFileSync(baseline + ".sha256", "utf8")
      .toLowerCase()
      .startsWith(sha(baseline))
  )
    throw Error("The published baseline checksum does not match.");
}
check("native managed installation", () =>
  node("tests/native-managed-install.mjs", [
    "TermSanity.exe",
    resolve(baseline),
  ]),
);
const config = resolve(".test-data", "release-bundle-only.json");
writeFileSync(
  config,
  JSON.stringify({ bundle: { createUpdaterArtifacts: false } }),
);
node("node_modules/@tauri-apps/cli/tauri.js", [
  "bundle",
  "--bundles",
  "nsis",
  "--config",
  config,
  "--no-sign",
  "--ci",
]);
const installer = `TermSanity_${version}_x64-setup.exe`;
// Vite clears dist during both frontend builds. Stage only after bundling.
mkdirSync(out, { recursive: true });
copyFileSync("TermSanity.exe", join(out, "TermSanity.exe"));
copyFileSync(
  join("src-tauri/target/release/bundle/nsis", installer),
  join(out, installer),
);
if (
  source() !== commit ||
  !requiredChecks.every((name) => checks.some((c) => c.name === name))
)
  throw Error("Source or checks changed during release build.");
writeFileSync(
  join(out, "validation.json"),
  JSON.stringify(
    {
      version,
      commit,
      checks,
      unsigned: {
        "TermSanity.exe": sha(join(out, "TermSanity.exe")),
        [installer]: sha(join(out, installer)),
      },
    },
    null,
    2,
  ) + "\n",
);
console.log("Validated unsigned release: " + out);
