import { createHash, createPublicKey, verify } from "node:crypto";
const text = (value) =>
  value.trim().startsWith("untrusted comment:")
    ? value.trim()
    : Buffer.from(value.trim(), "base64").toString("utf8").trim();
// Minisign's ED prehash format, including its authenticated trusted comment.
// Layout follows minisign-verify (also used by Tauri's updater).
export function verifySignature(bytes, signature, publicKey, version) {
  const pub = text(publicKey).split(/\r?\n/),
    sig = text(signature).split(/\r?\n/);
  if (
    pub.length !== 2 ||
    sig.length !== 4 ||
    !sig[2].startsWith("trusted comment: ")
  )
    throw Error("Invalid update signature encoding.");
  const key = Buffer.from(pub[1], "base64"),
    raw = Buffer.from(sig[1], "base64"),
    global = Buffer.from(sig[3], "base64");
  if (
    key.length !== 42 ||
    raw.length !== 74 ||
    global.length !== 64 ||
    raw.subarray(0, 2).toString() !== "ED" ||
    !raw.subarray(2, 10).equals(key.subarray(2, 10))
  )
    throw Error("Invalid update signing key or algorithm.");
  const pk = createPublicKey({
    key: Buffer.concat([
      Buffer.from("302a300506032b6570032100", "hex"),
      key.subarray(10),
    ]),
    format: "der",
    type: "spki",
  });
  const comment = sig[2].slice(17);
  if (
    !verify(
      null,
      createHash("blake2b512").update(bytes).digest(),
      pk,
      raw.subarray(10),
    ) ||
    !verify(
      null,
      Buffer.concat([raw.subarray(10), Buffer.from(comment)]),
      pk,
      global,
    )
  )
    throw Error("The artifact or signature was altered.");
  if (!comment.split("\t").includes("version:" + version))
    throw Error("The signed version does not match the release.");
  return true;
}
