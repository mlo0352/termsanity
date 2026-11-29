# Validation

Releases are gated by the checks in `scripts/release-common.mjs` and the Windows workflow in `.github/workflows/release.yml`.

- Version consistency and TypeScript compilation.
- Service, filesystem recovery, installation and release-signature tests.
- Headless UI tests.
- Rust startup and runtime-integrity tests.
- Native terminal recovery, standalone background startup, active-work preflight and damaged-cache repair.
- A real downloaded-build update against an older executable, including a live terminal, canonical shortcut repair, obsolete shortcut removal, unrelated shortcut retention, backup and rollback retention.

The signed `provenance.json` attached to each release identifies the exact source commit, passing checks and artifact hashes. `npm run release:verify -- <release-folder> <version>` verifies artifact bytes, authenticated version metadata, the update manifest and pinned public identity. GitHub assets are downloaded and verified before publication.

Visible tests use a verified separate inactive desktop or GitHub-hosted Windows CI. They must not open/focus windows on the user's work desktop. Node workers and detached terminal fixtures can open consoles even when a browser is headless, so the full service and UI commands require hosted CI. Physical keyboard, mouse and shared-clipboard checks also require hosted CI. Static maintenance commands use an explicit no-window launcher. See `AGENTS.md`, `tests/gui-isolation.mjs` and `scripts/Invoke-HiddenNode.ps1`.

Test accounts, workspace data, screenshots and local operator reports are isolated under `.test-data` and excluded from releases/source. Existing workspaces and provider credentials are not test fixtures. No local VM, WSL or Docker is required. Windows environment isolation is not a claim of a clean-OS, actual BSOD/reboot or Linux test.

The **CLI checks** hosted Windows workflow exercises the installed Freebuff TUI through the real service, ConPTY, task queue and delivery receipts. A synthetic account and streamed response backend run on loopback. Its session API has a compiled origin, so that disposable CI machine temporarily maps the first-party hostnames to its local HTTPS fixture, trusts a one-day fixture certificate only in the child environment, and restores the hosts file afterward. No provider credentials or production inference are involved. A response nonce that never appears in the submitted prompt must reach the completed task; echoing the prompt cannot pass. Evidence includes submitted request bodies, receipt state and terminal output. `Initialize-CiFreebuff.ps1` and the test both reject execution outside hosted CI. Fixture certificates are never release assets.

The real Freebuff fixture runs serially after the parallel service workers because it owns the runner's temporary hosts mapping and provider binary cache. Failure evidence is retained by both CLI and release workflows.

Claude approval regressions cover new-session persistence, actual launch flags, exact-resume preservation, explicit approval choices and the Add agent UI. Its no-approval option uses the documented [`--dangerously-skip-permissions` flag](https://code.claude.com/docs/en/cli-reference); it does not sign in to a Claude account.
