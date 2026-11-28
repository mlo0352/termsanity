# Builds, releases and installed versions

## Downloading a new version

Run the executable downloaded from the current GitHub release. It promotes itself to one per-user managed copy, repairs the Start menu shortcut and opens that installed version. A same-version or older download opens the existing managed version without replacing its bytes. Native service bootstrap also refuses to replace a newer service with an older one.

Installation checks active service-owned work and creates a consistent workspace backup. Only verified old app windows are closed; independent terminal hosts remain alive. The previous executable is retained with an ownership receipt. Verified duplicate TermSanity shortcuts are removed, while shortcuts to other programs or custom command lines are retained. Login startup follows the stable installed executable if it was already enabled.

Cleanup considers only versioned ready runtime caches and receipt-marked binary backups. It retains the two newest copies, copies younger than seven days, and paths used by running app/runtime processes. It does not prune the database, attachments, provider conversations, project files or database backups. Unknown legacy folders remain untouched. `installation.json` records the result and any shortcut warning.

`TermSanity.exe --portable` keeps a downloaded copy separate. Workspace data still defaults to the user profile; this is not a portable data backup. Custom data used by native tests does not modify the real user's login entry or Start menu.

## Publish the next version

From the reviewed main branch, run `npm run release:version -- <next-version>` with a semantic version higher than `package.json`. Edit `docs/releases/<next-version>.md`, then review and commit the source changes. Publish with:

```powershell
npm run release:publish
```

The version command updates package/package-lock, Cargo/Cargo.lock, Tauri and service versions together. Publishing requires a clean source tree, checks the repository and tag, pushes the reviewed commit/tag, and watches the GitHub release workflow. It never force-moves a version tag or overwrites published release assets.

Builds consume the committed platform icons. When branding changes, run `npm run icons`, review the generated assets alongside `app-icon.svg`, and commit them before publishing. Icon generation is separate because macOS/Android outputs can vary across build hosts; a Windows release must not rewrite unrelated source assets.

If the terminal/computer stops while GitHub is building, reconnect and run:

```powershell
npm run release:publish -- --resume
```

The tagged commit must still match. Resume watches the existing run or retries failed jobs; it does not create another version. Fixes to tagged source require a new version/tag. A failed workflow leaves the current public latest release in place.

## Build and publication gates

The workflow uses a pinned Windows image and pinned action commits. Validation has read-only repository access and no signing secret. `release:build` runs the checks in [validation.md](validation.md), builds the standalone executable and bundles NSIS without recompiling the already-tested app.

A separate job downloads those exact validated artifacts. `release:finalize` checks their recorded hashes/source commit, optionally applies Windows publisher signing, signs the executable/installer, builds the ZIP/update manifest, and signs provenance with the existing updater key. The signing secret is scoped to this step, after tests.

`release:upload` creates or resumes a draft, uploads its verified artifact allowlist, downloads the assets again, verifies signatures/hashes/version/source, then publishes it as latest. Published assets are never clobbered. A release includes:

- Standalone executable, signature and checksum.
- ZIP with the executable, startup guidance and dependency notices.
- NSIS installer and updater signature.
- `latest.json` for Settings → About & updates.
- Checksums and signed `provenance.json` naming the exact commit and passing checks.

The artifact folder is `dist/releases/<version>`. Commands `release:build`, `release:finalize`, `release:verify` and `release:upload` expose the workflow stages. Full validation runs on GitHub-hosted Windows CI: Node workers and detached terminal fixtures may open consoles even when a browser is headless. Test commands refuse work-desktop execution. Local maintenance uses explicit no-window launch flags. Do not falsify isolation markers.

## Signing identity and GitHub configuration

The app pins its public key and HTTPS GitHub Releases endpoint in `src-tauri/tauri.conf.json`. Signatures authenticate bytes and the announced app version. The verifier also authenticates Minisign's trusted comment and signed artifact inventory.

Keep the existing private key outside Git and back it up securely. Do not generate a replacement to fix CI: installed apps trust the current identity. `npm run release:configure` signs and verifies an identity-check fixture against the pinned public key, then provisions the matching GitHub Actions secret over stdin. The private key is not printed or committed. Password-protected keys also require their existing password secret.

Updater authentication and a Windows publisher certificate are different. Optional Authenticode settings are `SIGNTOOL_CERT`, `SIGNTOOL_PASSWORD`, `SIGNTOOL_EXE` and `SIGNTOOL_TIMESTAMP_URL`. Requested signing must verify or finalization fails. No Windows publisher certificate is supplied by default; startup guidance explains this limitation.

## Manual maintenance

Prefer running the new executable or signed updater. For exceptional maintenance: back up via authenticated `backup`, record running session IDs/PIDs, ensure structured work/tests/browsers can finish safely, close only verified application windows, preserve terminal hosts, and retain the previous executable before replacement. Never kill all Node processes or erase runtime folders to force an update. Verify the new health version and original live PIDs afterward. Treat discovery tokens as private.

References: [Tauri updater](https://v2.tauri.app/plugin/updater/), [Windows installers](https://v2.tauri.app/distribute/windows-installer/), and [Minisign](https://jedisct1.github.io/minisign/).
