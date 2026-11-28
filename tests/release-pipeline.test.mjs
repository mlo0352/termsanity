import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, createHash } from "node:crypto";
import { verifySignature } from "../scripts/verify-signature.mjs";
import { requiredChecks } from "../scripts/release-common.mjs";
import { verifyAssetInventory } from "../scripts/release-verify.mjs";
import { readFileSync } from "node:fs";
import YAML from "yaml";
function fixture(version = "0.2.14") {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key = publicKey.export({ format: "der", type: "spki" }).subarray(-32),
    id = Buffer.alloc(8, 7),
    bytes = Buffer.from("the actual release artifact");
  const signature = sign(
      null,
      createHash("blake2b512").update(bytes).digest(),
      privateKey,
    ),
    trusted = "timestamp:123\tfile:TermSanity.exe\tversion:" + version;
  const global = sign(
    null,
    Buffer.concat([signature, Buffer.from(trusted)]),
    privateKey,
  );
  const wrap = (s) => Buffer.from(s).toString("base64");
  return {
    bytes,
    publicKey: wrap(
      "untrusted comment: public key\n" +
        Buffer.concat([Buffer.from("Ed"), id, key]).toString("base64") +
        "\n",
    ),
    signature: wrap(
      "untrusted comment: signature\n" +
        Buffer.concat([Buffer.from("ED"), id, signature]).toString("base64") +
        "\ntrusted comment: " +
        trusted +
        "\n" +
        global.toString("base64") +
        "\n",
    ),
  };
}
test("draft publication rejects extra private assets and missing verified files", () => {
  const files = ["TermSanity.exe", "TermSanity.exe.sig"];
  assert.doesNotThrow(() => verifyAssetInventory([...files].reverse(), files));
  assert.throws(
    () => verifyAssetInventory([...files, "workspace.sqlite"], files),
    /unverified assets/,
  );
  assert.throws(
    () => verifyAssetInventory([files[0]], files),
    /unverified assets/,
  );
  assert.throws(
    () => verifyAssetInventory([files[0], files[0]], files),
    /unverified assets/,
  );
});
test("release verification authenticates bytes, trusted version and pinned key", () => {
  const f = fixture();
  assert.equal(
    verifySignature(f.bytes, f.signature, f.publicKey, "0.2.14"),
    true,
  );
  assert.throws(
    () =>
      verifySignature(
        Buffer.from("tampered"),
        f.signature,
        f.publicKey,
        "0.2.14",
      ),
    /altered/,
  );
  assert.throws(
    () => verifySignature(f.bytes, f.signature, f.publicKey, "0.2.15"),
    /version/,
  );
  assert.throws(
    () => verifySignature(f.bytes, f.signature, fixture().publicKey, "0.2.14"),
    /altered/,
  );
  const changedComment = Buffer.from(
    Buffer.from(f.signature, "base64")
      .toString()
      .replace("version:0.2.14", "version:0.2.15"),
  ).toString("base64");
  assert.throws(
    () => verifySignature(f.bytes, changedComment, f.publicKey, "0.2.15"),
    /altered/,
  );
});
test("release workflow separates unprivileged validation from signing and publishing", () => {
  const workflow = YAML.parse(
    readFileSync(".github/workflows/release.yml", "utf8"),
  );
  assert.equal(workflow.permissions.contents, "read");
  assert.equal(workflow.jobs.publish.needs, "validate");
  const build = workflow.jobs.validate.steps.find(
    (s) => s.run === "npm run release:build",
  );
  assert(!JSON.stringify(build).includes("TAURI_SIGNING_PRIVATE_KEY"));
  assert(
    workflow.jobs.publish.steps.some(
      (s) =>
        s.run === "npm run release:finalize" && s.env.TAURI_SIGNING_PRIVATE_KEY,
    ),
  );
  assert(
    workflow.jobs.publish.steps.some((s) => s.run === "npm run release:upload"),
  );
  assert(requiredChecks.includes("native managed installation"));
});
