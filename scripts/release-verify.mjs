import { readFileSync, readdirSync } from "node:fs";
import { resolve, basename } from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { verifySignature } from "./verify-signature.mjs";
import { GITHUB_RELEASES } from "./release-tools.mjs";
import { requiredChecks } from "./release-common.mjs";
export function verifyAssetInventory(actual, expected) {
  const allowed = new Set(expected);
  if (
    actual.length !== allowed.size ||
    new Set(actual).size !== actual.length ||
    actual.some((name) => !allowed.has(name))
  )
    throw Error(
      "The draft contains missing or unverified assets. It remains unpublished.",
    );
}
export function verifyRelease(folder, expected, publicKey) {
  const read = (name) => readFileSync(resolve(folder, name));
  const receipt = JSON.parse(read("provenance.json")),
    manifest = JSON.parse(read("latest.json"));
  if (
    receipt.version !== expected ||
    manifest.version !== expected ||
    !/^[a-f0-9]{40}$/.test(receipt.commit)
  )
    throw Error("Release version or source commit mismatch.");
  verifySignature(
    read("provenance.json"),
    read("provenance.json.sig").toString(),
    publicKey,
    expected,
  );
  const names = Object.keys(receipt.artifacts);
  if (
    !names.includes("latest.json") ||
    !names.includes("TermSanity.exe") ||
    !names.includes(`TermSanity-${expected}-Windows-x64.zip`)
  )
    throw Error("Release artifacts are incomplete.");
  for (const name of names) {
    if (basename(name) !== name || !/^[A-Za-z0-9_.-]+$/.test(name))
      throw Error("Unsafe release filename.");
    if (
      createHash("sha256").update(read(name)).digest("hex") !==
      receipt.artifacts[name]
    )
      throw Error("Release checksum mismatch: " + name);
  }
  const entry = manifest.platforms["windows-x86_64"];
  const url = new URL(entry.url),
    file = decodeURIComponent(url.pathname.split("/").at(-1));
  if (
    entry.url !==
      `${GITHUB_RELEASES}/download/v${expected}/${encodeURIComponent(file)}` ||
    !names.includes(file) ||
    entry.signature !==
      read(file + ".sig")
        .toString()
        .trim()
  )
    throw Error("Update manifest points outside this release.");
  verifySignature(read(file), entry.signature, publicKey, expected);
  verifySignature(
    read("TermSanity.exe"),
    read("TermSanity.exe.sig").toString(),
    publicKey,
    expected,
  );
  if (
    receipt.checks?.some((c) => c.status !== "passed") ||
    !requiredChecks.every((n) =>
      receipt.checks?.some((c) => c.name === n && c.status === "passed"),
    )
  )
    throw Error("The release has no complete passing validation record.");
  return {
    version: expected,
    commit: receipt.commit,
    artifacts: names.length + 2,
    files: [...names, "provenance.json", "provenance.json.sig"],
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json"));
  console.log(
    JSON.stringify(
      verifyRelease(
        resolve(process.argv[2] || "dist/release"),
        process.argv[3] || config.version,
        config.plugins.updater.pubkey,
      ),
      null,
      2,
    ),
  );
}
