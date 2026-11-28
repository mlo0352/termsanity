// Signing runs after tests, in a separate CI step with the signing secret.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  pkg,
  source,
  stage,
  sha,
  signingEnv,
  sign,
  node,
  requiredChecks,
} from "./release-common.mjs";
import {
  authenticode,
  GITHUB_RELEASES,
  manifestFor,
} from "./release-tools.mjs";
import { verifyRelease } from "./release-verify.mjs";
const version = pkg().version,
  out = stage(version),
  commit = source(),
  env = signingEnv();
const validation = JSON.parse(readFileSync(join(out, "validation.json")));
if (
  validation.commit !== commit ||
  validation.version !== version ||
  !requiredChecks.every((n) =>
    validation.checks.some((c) => c.name === n && c.status === "passed"),
  )
)
  throw Error("This version has no complete passing build.");
for (const [name, hash] of Object.entries(validation.unsigned))
  if (sha(join(out, name)) !== hash)
    throw Error("The validated build changed before signing: " + name);
const installer = `TermSanity_${version}_x64-setup.exe`,
  portable = join(out, "TermSanity.exe");
for (const name of ["TermSanity.exe", installer]) {
  authenticode(join(out, name), env);
  sign(join(out, name), version, env);
}
copyFileSync(portable, "TermSanity.exe");
writeFileSync("TermSanity.exe.sha256", sha(portable) + "  TermSanity.exe\n");
copyFileSync("TermSanity.exe.sha256", join(out, "TermSanity.exe.sha256"));
const signature = readFileSync(join(out, installer + ".sig"), "utf8").trim();
const notes = readFileSync(`docs/releases/${version}.md`, "utf8");
if (/Describe the changes/.test(notes))
  throw Error("Write release notes before publishing.");
const manifest = manifestFor({
  version,
  notes,
  artifact: installer,
  signature,
  baseUrl: `${GITHUB_RELEASES}/download/v${version}/`,
});
writeFileSync(
  join(out, "latest.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);
mkdirSync("dist/release", { recursive: true });
for (const name of [installer, installer + ".sig", "latest.json"])
  copyFileSync(join(out, name), join("dist/release", name));
const packagingEnv = { ...process.env };
delete packagingEnv.TAURI_SIGNING_PRIVATE_KEY;
delete packagingEnv.TAURI_SIGNING_PRIVATE_KEY_PASSWORD;
delete packagingEnv.GH_TOKEN;
delete packagingEnv.GITHUB_TOKEN;
node("scripts/package-share.mjs", [], { env: packagingEnv });
const zip = `TermSanity-${version}-Windows-x64.zip`;
for (const name of [zip, zip + ".sha256"])
  copyFileSync(join("dist/share", name), join(out, name));
const names = [
  "TermSanity.exe",
  "TermSanity.exe.sha256",
  "TermSanity.exe.sig",
  installer,
  installer + ".sig",
  "latest.json",
  zip,
  zip + ".sha256",
];
writeFileSync(
  join(out, "SHA256SUMS.txt"),
  names.map((n) => sha(join(out, n)) + "  " + n).join("\n") + "\n",
);
names.push("SHA256SUMS.txt");
const receipt = {
  schema: 1,
  version,
  commit,
  tag: "v" + version,
  repository: "https://github.com/mlo0352/termsanity",
  createdAt: new Date().toISOString(),
  workflowRun: process.env.GITHUB_RUN_ID || null,
  checks: validation.checks,
  artifacts: Object.fromEntries(
    names.map((name) => [name, sha(join(out, name))]),
  ),
};
writeFileSync(
  join(out, "provenance.json"),
  JSON.stringify(receipt, null, 2) + "\n",
);
sign(join(out, "provenance.json"), version, env);
const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json"));
console.log(
  JSON.stringify(
    verifyRelease(out, version, config.plugins.updater.pubkey),
    null,
    2,
  ),
);
