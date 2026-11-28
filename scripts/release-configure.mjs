// Provision the existing identity over stdin. Never print a private key.
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { run, repo, pkg, signingEnv, sign } from "./release-common.mjs";
import { verifySignature } from "./verify-signature.mjs";
const env = signingEnv(),
  area = resolve(".test-data", "key-check-" + randomUUID());
mkdirSync(area, { recursive: true });
const file = join(area, "identity-check.txt");
writeFileSync(file, "TermSanity release identity check");
sign(file, pkg().version, env);
const key = JSON.parse(readFileSync("src-tauri/tauri.conf.json")).plugins
  .updater.pubkey;
verifySignature(
  readFileSync(file),
  readFileSync(file + ".sig", "utf8"),
  key,
  pkg().version,
);
run("gh", ["secret", "set", "TAURI_SIGNING_PRIVATE_KEY", "--repo", repo], {
  input: env.TAURI_SIGNING_PRIVATE_KEY,
  stdio: ["pipe", "pipe", "pipe"],
});
if (env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD)
  run(
    "gh",
    ["secret", "set", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD", "--repo", repo],
    {
      input: env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
console.log(
  "Configured the existing verified updater signing identity for " +
    repo +
    ". No private key was written to source or printed.",
);
