import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
const folder = join(
  process.env.LOCALAPPDATA || process.env.XDG_DATA_HOME || process.env.HOME,
  ".termsanity-signing",
);
const privateKey =
  process.env.TERMSANITY_SIGNING_KEY || join(folder, "updater.key");
mkdirSync(folder, { recursive: true, mode: 0o700 });
if (!existsSync(privateKey)) {
  const r = spawnSync(
    process.execPath,
    [
      "node_modules/@tauri-apps/cli/tauri.js",
      "signer",
      "generate",
      "--ci",
      "--write-keys",
      privateKey,
    ],
    {
      windowsHide: true,
      stdio: "pipe",
      env: {
        ...process.env,
        TAURI_SIGNING_PRIVATE_KEY_PASSWORD:
          process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD || "",
      },
    },
  );
  // The generator prints private material, so never forward its output.
  if (r.status !== 0)
    throw new Error(
      "Could not generate the update signing key. No key output was printed.",
    );
}
const publicKey = readFileSync(privateKey + ".pub", "utf8").trim();
const configFile = resolve("src-tauri/tauri.conf.json");
const config = JSON.parse(readFileSync(configFile, "utf8"));
const old = config.plugins?.updater?.pubkey;
if (old && old !== publicKey)
  throw new Error(
    "The existing pinned key differs. Key rotation must be planned; the pinned identity was retained.",
  );
config.plugins = {
  ...config.plugins,
  updater: {
    ...config.plugins?.updater,
    pubkey: publicKey,
    endpoints: [
      "https://github.com/mlo0352/termsanity/releases/latest/download/latest.json",
    ],
    requireSignedVersion: true,
    windows: { installMode: "passive" },
  },
};
writeFileSync(configFile, JSON.stringify(config, null, 2) + "\n");
console.log(
  "Update public key pinned to the existing GitHub Releases channel.",
);
console.log("Private key retained outside this repository: " + privateKey);
console.log(
  "Back up this key securely; losing it prevents signing updates for existing installations.",
);
