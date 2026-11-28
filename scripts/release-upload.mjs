import { readFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { pkg, source, stage, run, capture, repo } from "./release-common.mjs";
import { verifyRelease, verifyAssetInventory } from "./release-verify.mjs";
const version = pkg().version,
  tag = "v" + version,
  commit = source(),
  folder = stage(version);
const publicKey = JSON.parse(readFileSync("src-tauri/tauri.conf.json")).plugins
  .updater.pubkey;
const verified = verifyRelease(folder, version, publicKey);
if (verified.commit !== commit)
  throw Error("Release artifacts do not match this source commit.");
if (
  process.env.TERMSANITY_RELEASE_TAG &&
  process.env.TERMSANITY_RELEASE_TAG !== tag
)
  throw Error("The release tag does not match the app version.");
const target = capture("git", ["rev-list", "-n", "1", tag]);
if (target !== commit)
  throw Error("The release tag does not identify this build.");
let existing;
try {
  existing = JSON.parse(
    capture("gh", [
      "release",
      "view",
      tag,
      "--repo",
      repo,
      "--json",
      "isDraft,url",
    ]),
  );
} catch {}
if (existing && !existing.isDraft)
  throw Error(
    "Published releases are immutable. Bump the version instead of replacing assets.",
  );
if (!existing)
  run("gh", [
    "release",
    "create",
    tag,
    "--repo",
    repo,
    "--verify-tag",
    "--draft",
    "--title",
    "TermSanity " + version,
    "--notes-file",
    `docs/releases/${version}.md`,
  ]);
run("gh", [
  "release",
  "upload",
  tag,
  "--repo",
  repo,
  "--clobber",
  ...verified.files.map((name) => join(folder, name)),
]);
const assets = JSON.parse(
  capture("gh", ["release", "view", tag, "--repo", repo, "--json", "assets"]),
).assets;
verifyAssetInventory(
  assets.map((asset) => asset.name),
  verified.files,
);
const downloaded = resolve(
  ".test-data",
  "verify-github-" + version + "-" + randomUUID(),
);
mkdirSync(downloaded, { recursive: true });
run("gh", ["release", "download", tag, "--repo", repo, "--dir", downloaded]);
const remote = verifyRelease(downloaded, version, publicKey);
if (remote.commit !== commit)
  throw Error(
    "Uploaded release source does not match. The release remains a draft.",
  );
run("gh", [
  "release",
  "edit",
  tag,
  "--repo",
  repo,
  "--draft=false",
  "--latest",
]);
console.log(
  "Published and verified: https://github.com/" + repo + "/releases/tag/" + tag,
);
