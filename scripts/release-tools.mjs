import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
export const GITHUB_RELEASES = "https://github.com/mlo0352/termsanity/releases";
export function manifestFor({
  version,
  notes = "",
  artifact,
  signature,
  baseUrl,
  platform = "windows-x86_64",
  allowLoopback = false,
}) {
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version))
    throw new Error("Release version must be semantic");
  if (!artifact || /[\\/]/.test(artifact) || artifact === "..")
    throw new Error("Use an artifact filename");
  if (!signature?.trim()) throw new Error("An update signature is required");
  const url = new URL(
    encodeURIComponent(artifact),
    baseUrl.replace(/\/?$/, "/"),
  );
  if (
    url.protocol !== "https:" &&
    !(
      allowLoopback &&
      url.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    )
  )
    throw new Error(
      "Update artifacts require HTTPS; only explicit local tests may use loopback HTTP",
    );
  if (url.username || url.password)
    throw new Error("Update URLs cannot contain credentials");
  return {
    version,
    notes,
    pub_date: new Date().toISOString(),
    platforms: { [platform]: { url: url.href, signature: signature.trim() } },
  };
}
export function authenticode(file, env = process.env, run = spawnSync) {
  if (!env.SIGNTOOL_CERT) return false;
  const cert = env.SIGNTOOL_CERT;
  const args = [
    "sign",
    "/fd",
    "SHA256",
    "/tr",
    env.SIGNTOOL_TIMESTAMP_URL || "http://timestamp.digicert.com",
    "/td",
    "SHA256",
    ...(existsSync(cert)
      ? [
          "/f",
          cert,
          ...(env.SIGNTOOL_PASSWORD ? ["/p", env.SIGNTOOL_PASSWORD] : []),
        ]
      : ["/sha1", cert]),
    file,
  ];
  const result = run(env.SIGNTOOL_EXE || "signtool.exe", args, {
    windowsHide: true,
    stdio: "pipe",
  });
  if (result.status !== 0)
    throw new Error(
      "Authenticode signing failed. No unsigned artifact was published; check SIGNTOOL_EXE, certificate and timestamp configuration.",
    );
  const verify = run(
    env.SIGNTOOL_EXE || "signtool.exe",
    ["verify", "/pa", "/v", file],
    { windowsHide: true, stdio: "pipe" },
  );
  if (verify.status !== 0) throw new Error("Authenticode verification failed");
  return true;
}
