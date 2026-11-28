import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve, join } from "node:path";
export const repo = "mlo0352/termsanity";
export const requiredChecks = [
  "version/type check",
  "service tests",
  "UI tests",
  "Rust tests",
  "native terminal recovery",
  "native background startup",
  "native active-work preflight",
  "native portable repair",
  "native managed installation",
];
export const pkg = () => JSON.parse(readFileSync("package.json"));
export const sha = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
export function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    windowsHide: true,
    encoding: "utf8",
    stdio: "inherit",
    ...options,
  });
  if (result.error || result.status !== 0)
    throw Error(
      `${command} failed (${result.status ?? result.error?.message}).`,
    );
  return result.stdout?.trim();
}
export const node = (file, args = [], options) =>
  run(process.execPath, [file, ...args], options);
export const capture = (command, args) =>
  run(command, args, { stdio: ["ignore", "pipe", "pipe"] });
export function source() {
  const dirty = capture("git", [
    "status",
    "--porcelain",
    "--untracked-files=normal",
  ]);
  if (dirty)
    throw Error(
      "Commit the reviewed source before building a release. A release must match its source commit. Changed paths:\n" + dirty,
    );
  return capture("git", ["rev-parse", "HEAD"]);
}
export function stage(version = pkg().version) {
  return resolve("dist", "releases", version);
}
export function signingEnv() {
  const candidate =
    process.env.TAURI_SIGNING_PRIVATE_KEY ||
    process.env.TERMSANITY_SIGNING_KEY ||
    join(
      process.env.LOCALAPPDATA || process.env.HOME,
      ".termsanity-signing",
      "updater.key",
    );
  if (!existsSync(candidate) && !process.env.TAURI_SIGNING_PRIVATE_KEY)
    throw Error(
      "The existing updater signing key is required. Do not generate a replacement.",
    );
  return {
    ...process.env,
    TAURI_SIGNING_PRIVATE_KEY: existsSync(candidate)
      ? readFileSync(candidate, "utf8").trim()
      : candidate,
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD:
      process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD || "",
  };
}
export function sign(file, version, env) {
  node(
    "node_modules/@tauri-apps/cli/tauri.js",
    ["signer", "sign", "--app-version", version, file],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
}
