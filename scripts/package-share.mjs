// Only an explicit allowlist goes into the portable sharing archive.
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  statSync,
} from "node:fs";
import { resolve, join, basename } from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
const pkg = JSON.parse(readFileSync("package.json", "utf8")),
  version = pkg.version;
const sha = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");
const portable = resolve("TermSanity.exe");
if (
  !readFileSync("TermSanity.exe.sha256", "utf8").startsWith(
    sha(portable) + "  ",
  )
)
  throw Error("Portable checksum is stale");
const manifest = JSON.parse(readFileSync("dist/release/latest.json", "utf8"));
if (manifest.version !== version)
  throw Error("Update manifest version mismatch");
const entry = manifest.platforms["windows-x86_64"],
  installer = decodeURIComponent(new URL(entry.url).pathname.split("/").at(-1)),
  signature = readFileSync(
    join("dist/release", installer + ".sig"),
    "utf8",
  ).trim();
if (
  entry.signature !== signature ||
  !Buffer.from(signature, "base64")
    .toString()
    .includes("version:" + version)
)
  throw Error("Update signature metadata mismatch");
statSync(join("dist/release", installer));
const stage = resolve("dist/share/portable-" + version),
  out = resolve(`dist/share/TermSanity-${version}-Windows-x64.zip`);
mkdirSync(stage, { recursive: true });
for (const [from, name] of [
  [portable, "TermSanity.exe"],
  ["TermSanity.exe.sha256", "TermSanity.exe.sha256"],
  ["runtime/THIRD_PARTY_NOTICES.txt", "THIRD_PARTY_NOTICES.txt"],
  ["docs/NODE-LICENSE.txt", "NODE-LICENSE.txt"],
])
  copyFileSync(from, join(stage, name));
writeFileSync(
  join(stage, "START-HERE.txt"),
  `TermSanity ${version}\n\nRun TermSanity.exe on Windows 11 with WebView2 installed.\nNo separate Node installation is required.\nA downloaded build updates one private managed installation and repairs\nthe Start menu. Use --portable to keep a standalone executable separate.\n\nStart with Tools > Setup & checks. It verifies the terminal engine,\nstorage and shells, and can install a private copy of Codex.\nAgent accounts and model access are your own. Other agent CLIs and\nproject package managers/dependencies are installed separately.\n\nFile > Workspace templates offers optional starting arrangements.\nShared templates contain tool choices and layouts, not conversations,\ncommands, account data or files. Imports ask for a working folder and\nleave tools stopped until you start them.\n\nF11 toggles full screen. Shift+F11 toggles focus mode.\nCtrl+B shows or hides the menu while focus is on. The compact\nfocus toolbar always has exit controls; nested tabs remain usable.\n\nProblems shows language diagnostics; Symbols offers code navigation.\nTypeScript/JavaScript are included. Python/Rust need working servers.\nResults follow saved files and summarize up to 120 eligible files.\n\nCtrl+C copies selected terminal text; without a selection it interrupts.\nCtrl+Shift+C always takes the copy path without interrupting.\n\nCtrl+click opens terminal links. Right-click offers Copy link address.\nShift+Enter adds a newline. Terminals keep running when the UI closes.\nChats in the agent toolbar keeps recorded conversation IDs and offers\nlocal Codex history, previews and exact resume. For an older missing-ID\ntab, choose Browse saved conversations; folder matches are suggestions.\nRecovery tools retain input copies and warn about interrupted work;\nno application can keep an OS process alive through a reboot or BSOD.\n\nWorkspace data is stored under %LOCALAPPDATA%\\TermSanity.\nThe portable executable is self-extracting, not a portable data backup.\n\nUpdates use signed artifacts from the project's GitHub Releases page.\nThis build has no Authenticode publisher certificate.\n\nSource and issues: https://github.com/mlo0352/termsanity\n`,
);
const files = [
  "TermSanity.exe",
  "TermSanity.exe.sha256",
  "THIRD_PARTY_NOTICES.txt",
  "NODE-LICENSE.txt",
  "START-HERE.txt",
].map((n) => join(stage, n));
const result = spawnSync(
  "powershell.exe",
  [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    "$ErrorActionPreference='Stop';$taskShareFiles=ConvertFrom-Json -InputObject $env:TERMSANITY_SHARE_FILES;Compress-Archive -LiteralPath ([string[]]$taskShareFiles) -DestinationPath $env:TERMSANITY_SHARE_ZIP -CompressionLevel Optimal -Force",
  ],
  {
    windowsHide: true,
    encoding: "utf8",
    env: {
      ...process.env,
      TERMSANITY_SHARE_FILES: JSON.stringify(files),
      TERMSANITY_SHARE_ZIP: out,
    },
  },
);
if (result.status !== 0)
  throw Error("Sharing archive failed: " + result.stderr);
writeFileSync(out + ".sha256", sha(out) + "  " + basename(out) + "\n");
// Checksums are corruption checks, not replacements for updater verification.
writeFileSync(
  "dist/release/SHA256SUMS.txt",
  `${sha(join("dist/release", installer))}  ${installer}\n`,
);
console.log("Share package: " + out + "\nPortable SHA-256: " + sha(portable));
