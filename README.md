# TermSanity

A Windows terminal workspace with independently running terminals, flexible split panes, and **tabs inside each pane**. New projects start with one empty pane: choosing the first terminal or agent is part of creating the project. Every pane can hold terminals, agents, planning references, logs, notes, activity, tasks, and graph views.

## Run

Use `TermSanity-Setup.exe` (also built at `src-tauri/target/release/bundle/nsis/TermSanity_0.1.6_x64-setup.exe`), or double-click `Launch TermSanity.cmd`. The installer bundles Node and the native ConPTY bindings. Windows 11 and WebView2 are required; the installer handles a missing WebView2 runtime.

Open a project from **+** beside Projects and choose its working directory, then pick the first tool. Each project has its own durable workspace. Right-click a project for its tool menu, or to duplicate or delete it.

## Use

- **ChatPort focus:** ChatPort 0.3 can bring an open conversation to its exact project, pane and nested tab. The native conversation ID identifies the agent; detached pane windows take priority. This uses the authenticated local service and never launches another agent for a focus request. Resume reuses an existing matching CLI tab when available.
- **Layouts:** the **Layout** button offers a single pane, rows, columns, a main pane with a stack, optional 2×2 / 3×2 grids, and custom grids of up to four rows and columns. Split individual panes further for irregular arrangements. Rearranging preserves open tabs; reducing the number of panes merges them. Presets add no content or agents.
- **Saved arrangements:** Layout → name the layout → Save layout. Restoring also retains tabs opened since the save. Saved arrangements belong to the project and survive service restarts and database backups.
- **Nested tabs:** click **+** in any pane or its tab strip. Five agents inside one pane of a larger terminal layout is one supported arrangement. Drag tabs between panes. Resize dividers with the mouse or arrow keys; double-click or right-click any tab to rename it.
- **Terminals:** choose PowerShell 7, Windows PowerShell, CMD, WSL, SSH, or a custom executable with a JSON argument array. Closing a tab closes its view; the process remains available in the sidebar. The square stop button ends the process. Pane menu can open another native view of a pane.
- **Activity:** agent rows show Working, Idle, Scheduled, Needs input, or a stopped/error state. Open means a shell process exists; it does not claim that an agent is working. Codex launched inside an existing PowerShell is detected through its activity protocol and appears under Agents. Queued work is shown alongside active work.
- **Pending input:** message-composer drafts are saved locally and to SQLite. Native CLI prompt text and Tab-queued follow-ups are committed before forwarding input. Expand **Input recovery** below a CLI to inspect copies, copy text, or restore it into an idle prompt without submitting it. The Recovery center also lists saved input that needs review after a terminal ends. Submitted or ambiguous copies are never replayed automatically. Complex editor/history operations are marked for review; image attachments and external-editor contents are outside text recovery.
- **CLI agents:** add Codex, Claude Code, opencode, Freebuff, or a custom interactive CLI. Each instance has an **Auto-deliver** switch. On submits queued messages and tasks at a ready prompt, one at a time. Off gives you direct terminal input and holds the queue. The same process and conversation keep running, including the current turn. Codex launch arguments default to `--no-daemon --ask-for-approval never --sandbox danger-full-access`, as requested. Edit them under CLI launch options for another policy. Folder trust, login, and provider choices can still require direct input. Choose **Take input** for decisions.
- **Project default:** Settings → CLI agent default for this project → Automatic delivery for new CLI agents. The project stores this default; the new-agent dialog can override it. Existing instances retain their own modes. New projects default to manual.
- **Messages:** the composer below an agent terminal sends a real prompt. Enter sends, Shift+Enter adds a line, and Ctrl+Enter holds the prompt in the workspace queue. History distinguishes Queued, Submitting, Submitted, Answered, and Needs review. Expand a receipt to read the answer or explicitly retry after checking the terminal.
- **Structured Codex:** choose App Server when creating an agent. Queue work, then select Orchestrated. Command/file approvals appear in the task board and agent view. App Server takeover interrupts its turn; CLI takeover keeps its turn running. Each instance processes one delivery at a time. Separate Git worktrees are useful for parallel repository edits.
- **Planning:** save local notes or manually pasted ChatGPT excerpts, with a conversation link and provenance. Select text or use Send as task, review the instruction, and choose recipients. Consumer ChatGPT opens in your browser; conversation synchronization is not implemented.
- **Logs:** follow a UTF-8 file, pause, and filter lines. Reads are bounded to the last 128 KiB. Activity is a separate searchable structured event stream, exportable as JSONL.
- **Search:** the Search tab (also Ctrl+Shift+F) searches three histories side by side: every terminal's bounded output buffer, structured workspace activity, and chat transcripts from Codex, Claude Code, Grok, Gemini CLI, Copilot CLI, Cursor, Windsurf, Continue, Cline, opencode, Aider and Zed. Transcripts are read from folders those tools already write to. Nothing is uploaded, and each source can be switched off.
- **Build prompts:** drag files into the agent composer to insert their absolute paths, or press Alt+V to save a clipboard screenshot and insert its path. Ctrl+V remains a normal text paste. Composer drafts, including attachments, are saved in SQLite and locally, so a crash does not lose a prompt in progress.
- **Prompt queue:** **Hold** keeps a prompt in the workspace instead of sending it. Held prompts survive restarts and can be edited, copied, deleted or explicitly re-queued; interrupted submissions appear in Needs you. Recovered CLI drafts and Tab-queued follow-ups can also be edited, held in the queue, or restored into an idle prompt without submitting it.
- **Needs you:** Tools → Needs you is one modal over the workspace listing approvals, uncertain deliveries, interrupted tasks and held prompts, with inline responses and a link to the exact terminal. It can open itself when new work arrives.
- **Change summary:** review the files an agent changed with Git status, per-file additions and deletions, and a read-only diff drill-down. TermSanity never stages, commits or discards changes.
- **Notifications:** optional Windows toasts and a customizable sound (any `.wav` or `.mp3`, or the built-in chime) when an agent finishes, fails, needs approval or leaves work for review. Push, email and text switches are visible placeholders and are not delivered.
- **Appearance:** dark, light, or match Windows.
- **History password:** optionally encrypt activity, planning notes and indexed agent transcripts with a password-derived AES-256-GCM key. Terminal replay, task state and delivery receipts stay readable so recovery never depends on the password. There is no recovery key; a forgotten password leaves the archive unreadable.
- **Retention:** keep history forever (the default) or prune activity/terminal output and chat transcripts after 7–3650 days. Settings shows the measured archive and can prune immediately.
- **File menu:** new tab or agent, project, search, needs you, change summary, backup, prune, and bulk actions — stop all terminals, restart stopped shells, pause or resume all agents.
- **Connections:** drag from a source endpoint's bottom handle to a recipient's top handle. **Observe** reads recorded activity and task records. **Message** sends a prompt and records its reply. **Delegate** assigns tracked work with instructions, status, and a result. Delivery honors the recipient instance's mode. A sender can read replies to its own requests without broader Observe access. Arbitrary terminal control cannot be granted.
- **MCP:** managed Codex and Claude launches receive scoped TermSanity tools automatically. The graph enforces permissions. Custom clients can use Settings → Agent tools → Rotate & copy MCP JSON. Manual tokens and managed launch tokens are separate; hashes are stored in SQLite. The service reuses its previous port when available. If that port becomes unavailable after a restart, restart the CLI to refresh its connection.
- **Recovery:** the shield icon shows recovery policies. Eligible ordinary shells can relaunch after Windows restarts. Settings also supports Windows sign-in startup and a consistent SQLite backup.
- **Diagnostics:** the service appends to a rotating `service.log` in its data folder and records uncaught errors there, so a crash leaves a trail. Settings → Recovery & storage → Copy diagnostics puts the version, runtime, workspace counts and the log tail on the clipboard. Terminal text size is in Settings → Appearance, and Ctrl +/−/0 zoom any focused terminal.

The status bar counts running terminals in the selected project. Connection trouble appears as **Reconnecting to terminals…**. The app has no decorative LOCAL or healthy-service badge. Updates retire unused placeholders from early builds while preserving explicitly created agents and those with launch history, tasks, or connections.

## Recovery contract

| Failure | Behavior |
| --- | --- |
| UI closes or crashes | Detached hosts and the controller continue. Reopening restores saved views and bounded output. |
| Controller crashes | The supervisor restarts it. Independent hosts keep the same ConPTY processes. The UI reauthenticates and reconnects. |
| CLI delivery was running | A surviving host continues its turn and reconciles its durable receipt. If submission is ambiguous or its host is lost, the attempt needs review and is never silently replayed. |
| App Server task was running | It becomes interrupted after controller recovery. The agent pauses; retry is explicit. |
| One host crashes | Its execution cannot be restored. Other hosts continue. Its session and active work require recovery. |
| Windows restarts or loses power | Processes cannot survive. Eligible ordinary shells relaunch in the last reported folder, with a restarted notice. Previous commands are never replayed. |

PowerShell prompt integration reports the current folder. Other programs retain the initial folder unless they emit OSC 7 markers. Replay is bounded output history rather than a full saved terminal or process state. Additional pane windows share the same pane and use single-owner input. See [operations and recovery](docs/operations.md).

## Development

Requires Node 22.13+ (tested with 22.22.3), Rust, Visual Studio C++ build tools, and WebView2.

```powershell
npm ci
npm run desktop          # native app + Vite + independent service
npm run dev              # browser development harness
npm run dist             # production NSIS installer
```

```powershell
npm run check
npm run build
npm test                 # real ConPTY, routing, and recovery tests
npm run dev:ui           # leave running for the browser tests
npm run test:ui
node tests/native-smoke.mjs
```

`TERMSANITY_DATA` selects an isolated data directory; `TERMSANITY_ROOT` sets the initial project's root. Tests use `.test-data`. `tests/real-cli-smoke.mjs` is an opt-in read-only model turn through the installed Codex CLI and requires a trusted test folder and signed-in account; `tests/real-cli-launch.mjs <opencode|freebuff>` drives either TUI through the service the same way. See [validation](docs/validation.md).

`app-icon.svg` is the shared source for the frontend mark, Windows taskbar/window icon, tray, and installer. Production builds regenerate the native PNG/ICO assets from this SVG.

## Implementation and limits

The React/TypeScript UI uses xterm.js and React Flow. Tauri launches a detached per-user Node supervisor. Each ConPTY host runs independently. SQLite uses WAL, FULL synchronization, integrity checks, append-only events, FTS search, atomic queue/idempotency writes, and layout revision checks.

Data defaults to `%LOCALAPPDATA%\TermSanity`. Pasted screenshots are copied to `attachments/` in that folder because the webview does not always reveal a clipboard file's original path. Loopback RPC and WebSockets require authentication and validate browser origins. Terminal replay is limited to 512 KiB per session. Chat indexing reads at most 400 files per source per pass, and encrypted transcript search decrypts a bounded recent window and reports when it truncates. Recognized token patterns are redacted, but arbitrary sensitive output may remain. Provider login credentials stay with the installed CLIs. TermSanity keeps private scoped communication tokens in host records and token hashes in SQLite. The app saves logical prompt text, including unsubmitted CLI drafts and Tab-queued follow-ups, to provide input recovery. It does not keep a raw keystroke log. These saved texts are part of private workspace data and database backups.

Actual Codex CLI model turns and scoped MCP calls have been exercised on this machine. Claude launch hooks use its documented interface; Claude is not installed here, so live validation remains outstanding. opencode and Freebuff are launched as interactive CLIs and detected from their boxed prompt; they receive no hooks or managed MCP tools, so automatic delivery completes when they return to a ready prompt. A visible provider error fails the delivery, and a turn that stays silent is marked for review after five minutes (`TERMSANITY_CLI_WATCHDOG_MS` tunes this). Custom CLIs require a recognizable input prompt, bracketed paste, and either a completion hook or a visible busy-to-ready transition. Compatibility depends on the CLI. Provider activity reports drive Codex status; unsupported CLIs fall back to their prompt display. Unknown activity stays Unknown. The configured CLI arguments control approval and sandbox behavior.

The [original specification](docs/product-spec.md) includes later features. Real OS power loss, unattended upgrades, broad WSL/SSH reconnection, and uninstall/reinstall continuity need broader testing. API-backed planning chat, task dependencies, lessons/versioned instructions, restoring additional windows automatically, and off-machine notification delivery (push, email, text) are not implemented.

Implementation references: [Tauri sidecars](https://v2.tauri.app/learn/sidecar-nodejs/), [node-pty](https://github.com/microsoft/node-pty), [React Flow](https://reactflow.dev/learn/concepts/adding-interactivity), [Codex App Server](https://learn.chatgpt.com/docs/app-server), [Node SQLite](https://nodejs.org/api/sqlite.html), [Codex notifications](https://learn.chatgpt.com/docs/config-file/config-advanced), [Claude hooks](https://code.claude.com/docs/en/hooks), and [Codex MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli).
