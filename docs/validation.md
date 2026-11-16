# Validation on this Windows machine

Validated November 14, 2026 using Node 22.22.3, Rust 1.97.1, Tauri 2, native ConPTY, and the installed WebView2 runtime.

- TypeScript production checks and Vite build pass.
- The header imports the shared SVG used to generate native application icons. UI checks confirm that it loads and that LOCAL WORKSPACE / Service connected labels are absent. Connection editing shows descriptions for the three supported permissions; unsupported control grants are rejected by the service.
- Thirteen integration subtests pass against real Windows terminal processes: authentication/origin checks, task idempotency, scoped MCP permission enforcement, stale layout revisions, named-layout persistence and project isolation, UTF-8 and PowerShell cwd reporting, UI disconnection survival, controller termination and reattachment, isolated host failure, YAML/online backup, bounded file following, normal shell exit/relaunch, and simulated loss of OS processes.
- Four layout tests cover every preset, stable tab/session identities, custom grids, irregular splits, collapse without dropped tabs, restoration with newly opened tabs, and invalid grid sizes.
- Two cleanup regression tests verify that unused entries from the initial example are retired from active records and saved views, while explicitly created agents, previously launched agents, linked agents, assigned work, and ordinary live shells are retained. The status bar is also checked against misleading agent counts and LOCAL labels.
- The structured-provider fixture passes initialization, approval handling, a stored-thread resume on a new connection, interruption, and a provider exit before its turn-start response. The installed Codex App Server initialization also succeeds without a model turn.
- Five Playwright end-to-end tests cover a fresh one-pane project with no agents; building the optional four-pane/five-agent example explicitly; nested-tab selection/rename; reviewed planning handoff; search; tab dragging and menu movement; keyboard divider resizing; file following/filtering; graph grants; custom six-pane grids with an additional nested split; named save/restore; and persistence across reload.
- The actual release executable passes the WebView2 native test. It boots the bundled Node runtime and node-pty binding, executes a PowerShell command, opens a second native pane window, survives controller termination with working input after reconnect, and survives UI termination/reopen with the same terminal process ID.
- NSIS packaging succeeds. Initial installation completed with exit code 0; local updates preserve the live terminal hosts. The installed executable is checked with the extended native test, including a custom seven-pane arrangement and saved-layout restore, using an isolated test data directory.
- The 0.1.4 silent upgrade completed with exit code 0 after a consistent workspace backup. The installed native binary passed the CLI composer, delivered response, project-default, and same-process mode-switch checks using its bundled runtime. Installed service and hook files match the built files by SHA-256. Native validation also simulates an older discovery version and verifies that the updated app replaces its controller while retaining terminal PIDs.
- The real ConPTY delivery test covers saved project defaults and instance overrides, multiline messages, idempotency, automatic Enter submission, serialized work, manual takeover during a running turn, same-PID switching, draft protection, directed MCP permissions, requester result access, controller loss without duplicate submission, host loss requiring review, and explicit retry. Ordinary shells never receive automated prompts.
- Actual installed Codex 0.169.0 completed read-only TUI prompt turns and returned the expected answer through the completion hook. A real CLI also used its automatically configured scoped `list_agents` MCP tool, with one read-only approval through manual mode. These turns changed no project files. Claude is not installed here, so live Claude execution is not claimed as tested.
- UI validation covers the project default, a new-agent override, message submission and response display, same-process switching, and persisted modes after reload.
- Version 0.1.5 adds native text draft and Tab-queue recovery. The real Codex 0.169.0 smoke test verified its visible **Queued follow-up inputs** preview with multiline Unicode text, then preserved that exact prompt and an unsent draft through CLI host loss and controller restart. A deterministic ConPTY test covers this inside an ordinary shell, empty-editor restore without submission, and persisted composer idempotency.
- Activity checks distinguish process existence from work: Open shells, Idle/Working embedded Codex, queued Scheduled agents, and structured turns without a terminal process. UI tests verify status labels, composer reload recovery, native Tab copies, and the requested Codex argument defaults.
- New projects default to one terminal pane with zero agents. The previous example arrangement is retained as a saved layout when resetting the existing local workspace. Windows sign-in autostart remains opt-in.

Actual OS reboot/hard power loss, monitor removal, broad WSL/SSH behavior, and unattended upgrade/uninstall scenarios are not claimed as tested. See the implementation limits in the README.

![Installed TermSanity workspace](screenshots/workspace.png)

![Optional layout presets and custom grids](screenshots/layouts.png)

![CLI delivery and per-instance mode switch in the installed app](screenshots/cli-modes.png)

The installed 0.1.5 executable passed the native smoke test and version upgrade checks. The live workspace kept all three running terminal PIDs through the controller upgrade, and the installed new-agent dialog exposed the exact requested Codex flags. The final service suite has 25 passing checks; all five UI tests pass.

![Working and scheduled agent states, with native input recovery](screenshots/input-recovery.png)

![Installed Codex launch defaults](screenshots/cli-defaults-0.1.5.png)

## Search, privacy and notification work

- `npm run check` passes, including a new script that fails when the version in `package.json`, `Cargo.toml`, `tauri.conf.json` and `service/version.ts` disagree.
- Four new service tests pass (`tests/history.test.mjs`): archive encryption seal/lock/unlock/removal, transcript indexing and search from a synthetic Codex folder, ANSI-stripped terminal output search, and age-based retention. The full service suite is 29 passing checks.
- The service bundle (`runtime/service.cjs`) and the Vite production build both succeed.
- Not yet validated: Windows toast rendering and custom sound playback on a signed-in desktop, indexing against the real vendor transcript folders on this machine (only synthetic fixtures were used), and Playwright coverage of the new search, needs-you, change-summary and light-theme surfaces. The packaged executable, embedded Codex chat folders, attachment paste through the real clipboard and password setup in the installed app remain untested here.
