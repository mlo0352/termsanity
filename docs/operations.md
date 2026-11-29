# Recovery and local operations

The UI, supervisor/controller, and terminal hosts have separate lifetimes. Closing every TermSanity window deliberately leaves its background processes running. Stop specific terminals with the square button. Service crash backoff stops after five controller failures within a minute; inspect `controller.log` before restarting the app. Terminal hosts that were healthy continue independently.

When an updated native app finds an older background controller, it asks that controller to shut down cleanly and launches the matching bundled service. Detached terminal hosts keep their process IDs and are reattached.

## Application and login startup

The Start menu launches the installed executable, which verifies and extracts its bundled runtime and starts or reconnects to the matching local service. A separate Node/npm installation, a checkout and an already-running service are unnecessary. Healthy matching services are reused. Startup calls are serialized within and across app processes; the OS releases the cross-process guard if the app exits. Startup retries the supervisor handoff without deleting its locks or terminating terminal hosts.

When login startup is enabled, its Run entry points to the installed executable with `--background --data "<workspace data>"`. This windowless path uses the same bootstrap as the GUI, so replacing the executable also updates the service used at login. An enabled old `wscript`/cached-Node entry is refreshed automatically when opening the app; a disabled preference stays disabled. Custom/test data never updates the default user's login registration. The old script/cache is retained, because surviving hosts may still use it.

Known early 0.1.0–0.1.6 services lack `update.prepare`. Bootstrap inventories their agents/tasks, requires an online backup, rechecks active work and uses their graceful shutdown RPC before starting the new service. Active or unverifiable work, backup failures and unsupported protocols block replacement with a specific error. Modern services retain their normal update-preparation checks for active tests, browsers and structured work. Terminal hosts stay independent. `startup.log` records bootstrap failures/handoffs alongside `controller.log` and `supervisor.log`.

## Data

`%LOCALAPPDATA%\TermSanity` contains:

- `workspace.sqlite`, plus SQLite's `-wal` and `-shm` companions while open.
- `service.json`: loopback discovery and the UI's local authentication credential. Treat this file as private. Credentials rotate whenever the controller restarts.
- `supervisor.json`, `supervisor.lock`, and `controller.lock`: process ownership records. Stale locks are reclaimed only when their PID is no longer alive.
- `hosts/<terminal-id>.json`: independent host discovery, credentials, process IDs, and launch metadata.
- `hosts/<terminal-id>.output.json`: atomic, bounded replay data.
- `hosts/<terminal-id>.deliveries.json`: delivery receipts. Acknowledged history is compacted; unacknowledged results are retained for reconciliation.
- Per-instance hook/MCP configuration beside managed CLI host records. Treat these records and tokens as private.
- `test-runs/<run-id>.json`: the last 20 script runs per project, with bounded saved output. Interrupted runs are marked on restart.
- `browsers/<short-id>/`: owned Chromium profiles, verified process records and artifact metadata. Screenshot JPEGs and downloaded bytes live in `shots/` and `downloads/`.
- `controller.log`, `supervisor.log`, and per-host diagnostic logs.

Keep the directory within the signed-in user's private profile. The app is single-user local software; it does not secure against malicious software already running as that same user. The database holds tasks, planning excerpts, notes, local paths, native provider session identifiers, and safe event fields. A backup can therefore contain personal or sensitive project context.

## Back up and restore

Settings → Back up database uses SQLite's online backup API, so the resulting `backup-<date>.sqlite` is consistent while terminals continue running. Copy that file to another disk if protection from disk failure is needed. A database-only backup does not include provider credentials, project working files, terminal output replay, test-run JSON, browser profiles or screenshot/download artifacts. Back those up independently. The [update guide](updates.md#manual-maintenance) describes safe local maintenance while retaining live terminal hosts.

For a manual restore, close the verified UI and use authenticated `service.shutdown` for this data directory. Do not stop terminal hosts or select Node processes with a runtime-path wildcard. Keep a copy of the entire original directory. Replace `workspace.sqlite` with the desired consistent backup, and move any obsolete `workspace.sqlite-wal` / `workspace.sqlite-shm` companions out of that directory while no controller has it open. Reopen TermSanity and review recovered sessions and interrupted tasks. Do not overwrite an open database or its WAL.

## Terminal input

Each terminal has smaller/larger text buttons, a text-size reset and a **Compact terminal** toggle. These choices belong to that terminal and persist across reconnects and app restarts. Reset uses the workspace font setting again. Compact controls and collapsed tool details leave more rows for narrow or short CLI panes.

Drop a folder or file from Explorer onto an agent to insert its quoted absolute path into the message draft without sending it. Planning chats accept paths too; ordinary terminals paste them without Enter. Native tab dragging still moves tabs between panes. A move within the same workspace retains the terminal process.

The controller grants one UI WebSocket ownership of a terminal's input. A second window can observe it but cannot type while the first owns it. Use **Take input here** to transfer ownership deliberately; this is recorded in the event log. Switching tabs releases ownership; closing a UI connection releases all of its claims. Managed CLI instances have an **Auto-deliver** switch. When enabled, the host verifies that the actual CLI is at its empty input prompt, pastes a queued prompt with bracketed paste, and submits Enter. This path never targets a regular shell. Switching off holds new deliveries and returns manual input without restarting or interrupting the CLI. A visible draft, approval menu, login screen, or unrecognized prompt holds the queue. The project default applies to newly created instances only.

For App Server instances, takeover or pause requests a turn interruption. CLI takeover keeps the turn running. Each CLI host persists delivery receipts before pasting and before submitting, and captures Codex/Claude completion hooks independently of the controller. A controller restart reconciles receipts from surviving CLI hosts. Host loss or an ambiguous submission produces **Needs review**; **Retry after reviewing terminal** creates a new explicit attempt. App Server work still becomes interrupted on controller loss and requires deliberate retry.

## Pending input recovery

The controller commits logical CLI draft changes and native Tab/Enter prompt copies to SQLite before forwarding input to ConPTY. This also works for Codex detected inside an ordinary shell. It saves text rather than raw keystrokes and does not capture provider approval/login answers. Message composers retain a local recovery copy immediately and sync a durable draft to the service. Their stable submission ID prevents a lost acknowledgement from creating a second message.

**Saved input** below a CLI shows unsent drafts and native queued prompts. **Restore draft** requires an idle recognized CLI with an empty editor and pastes without Enter. After host loss, only drafts and queued prompts not confirmed submitted become **Unsent input needs review**. Enter-submitted messages, including imperfect text captures, remain in a separate collapsed **Sent history** section; they do not need dismissal. Provider completion marks submitted copies finished. An interrupted agent's conversation warning still applies independently: a prompt can have been sent while its turn never finished. Existing wrongly flagged submitted copies move to sent history without losing IDs or text; dismissed copies stay dismissed.

Check provider history before resending a queued copy: the native process may have consumed it before confirmation reached TermSanity. Complex history/editor operations may produce an imperfect text copy, not an exact editor snapshot. Text input is limited to 48,000 characters; image attachments and external-editor buffers are outside this path. Input that disappeared before this protection was enabled cannot be reconstructed unless another existing log or provider store retained it.

## Terminal resize painting

Inline Codex deliberately clears and re-emits its retained transcript after a width resize (and some height changes). TermSanity uses inline mode to retain ordinary terminal scrollback. Debouncing resize requests alone cannot hide that rebuild. Source reference: [Codex 0.172 resize reflow](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/tui/src/app/resize_reflow.rs).

TermSanity 0.2.10 holds a transient copy of the last visible viewport while the live xterm instance parses the redraw. It reveals the completed render after synchronized output ends and the stream settles; delayed or fragmented screen clears after a resize are also covered. A resize-start event covers a view whose local dimensions did not change when a different window controlled the PTY. No raw output is discarded, no history subscription is restarted, and terminal queries still receive timely responses. This removes the visible line-by-line repaint; it does not eliminate Codex's internal transcript reflow or its CPU cost.

The transient frame is never written to disk or exported. Keyboard, pointer, touch or wheel interaction reveals live output immediately. A five-second safety limit prevents indefinitely concealing a broken/continuously streaming program, and process replay resets synchronization state. Existing process/chat identity, saved input and input ownership remain unchanged.

## Native provider behavior

Codex App Server uses initialize / initialized, thread start or resume, turn start and interrupt, structured command and message events, and command/file approval requests. Its native thread ID is durable. Unsupported server-initiated interactive requests are rejected with a clear protocol error; use the full CLI for interfaces that this MVP does not implement. No private reasoning is captured.

Codex and Claude CLI tabs run the CLI directly in ConPTY, without falling back into a shell when it exits. New agents default to **Run without asking**: Claude uses `--dangerously-skip-permissions`, and Codex uses `--no-daemon --ask-for-approval never --sandbox danger-full-access`. **Ask before changes** enables provider approvals. The saved options survive exact resume; explicit custom options are preserved. Login and folder trust are still handled by the provider. Per-launch completion hooks and scoped MCP settings are supplied without editing global provider configuration. Native session IDs come from provider hooks. The new-agent dialog has a separate Resume existing chat field for an ID or complete resume line. Advanced extra options and custom terminal arguments accept ordinary quoted words, without JSON. Switching delivery modes preserves the same process and session. Provider usage and cost are unknown unless exposed through a supported adapter; the app does not invent metrics.

## Validation scope

Automated recovery tests kill real processes on Windows. The test for loss of OS processes terminates the independent hosts and controller; it is a simulation, not a physical reboot or hard poweroff. Those destructive hardware/OS scenarios, multi-monitor removal, WSL/SSH session behavior, remain manual acceptance work. Actual Codex CLI turns and a scoped MCP read have passed; live Claude execution is unverified on this machine.

The native smoke test drives the actual release executable through WebView2's temporary local debugging endpoint. It starts the bundled Node runtime and ConPTY binding, types into PowerShell, kills the native UI, reopens it, and checks that the service and shell retain identical process IDs. Remote debugging is enabled only by the test environment, not by the app or installer.
