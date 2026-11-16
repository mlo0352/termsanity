# Terminal Mesh — Product and MVP Technical Specification

**Status:** Proposed architecture / implementation handoff  
**Target:** Windows 11 first; Linux/macOS considered later  
**Working title:** Terminal Mesh (rename before release)  
**Date:** 2026-11-14

## 1. Product goal

Deliver a native-feeling Windows project workspace where conventional terminals, AI-powered CLI agents, planning chats, message logs, and orchestration graphs coexist as configurable panes. The application must remain useful with **zero AI agents**. Users can inspect and intervene in any agent, assign tasks through structured messages, and recover their working context after UI crashes and OS restarts.

### Non-negotiable properties

1. Native installable Tauri 2 application; **not** a regular browser tab.
2. xterm.js terminals hosted by ConPTY/node-pty; PowerShell, CMD, WSL, SSH, arbitrary CLIs work as ordinary interactive terminals.
3. React Flow canvas to draw and edit directed terminal/agent/chat endpoint communication and delegation relationships. YAML import/export represents the same graph.
4. Projects own named terminals, agent identities, task board, planning chats, pane/window layouts, logs, and instructions.
5. Every terminal, including non-agent terminals, has a stable identity and configurable recovery policy.
6. Communication is structured and searchable locally. The log is not a screen scraper masquerading as an audit log.
7. The UI can close without killing terminals; a crash/reboot cannot be claimed to preserve CPU/process execution state.
8. Human takeover, notifications, and provenance are built in.
9. Basic offline/local operation; no compulsory cloud account for non-API use.
10. Security boundaries enforce local app trust, agent permissions, and secret handling.

## 2. Architecture

```text
Tauri 2 Windows executable (Rust, WebView2)
  ├─ React / TypeScript / Vite / Chakra UI
  │   ├─ Project navigator, windows, draggable tabs and splits
  │   ├─ xterm.js terminal views
  │   ├─ React Flow agent graph
  │   ├─ Task board / communications timeline / search
  │   └─ Planning chat pane(s)
  └─ Native integration: windows, tray, shortcuts, launcher, settings
        │ authenticated loopback WebSocket + RPC
        ▼
Per-user persistent service (Node.js / TypeScript; separately installed/started)
  ├─ Project and layout registry
  ├─ Terminal registry and process supervision
  ├─ Agent adapters (Codex, Claude, generic CLI)
  ├─ Durable task queue / message router / permissions
  ├─ SQLite WAL + FTS5 search + audit/events
  ├─ MCP server / local control API
  └─ Recovery/reconciliation manager
        │
        ├─ ConPTY via node-pty -> pwsh, cmd, wsl, ssh, builds, etc.
        ├─ Agent CLI processes / Codex App Server
        └─ (later hardening) independent terminal-host workers over named pipes
```

**Lifetime invariant:** Closing the Tauri UI must not terminate the persistent service or its terminals. The service is not a child whose lifetime is tied to Tauri. Start it as an independent *per-user* background process; a user-context startup mechanism can relaunch it after reboot. Avoid a Windows system service for interactive terminals by default.

**Native feel:** independent movable Windows windows, system tray, custom but accessible title bar, Win keyboard shortcuts, taskbar indicator, native menus/context menus, auto-update later. Use Tauri window-state plugin; reconcile saved off-screen windows if monitors disappear. Windows virtual-desktop assignment is later best effort, not guaranteed in MVP.

**PTY topology:** The initial prototype can put node-pty in the persistent Node service. To survive a service crash without losing live PTYs, move to one separately launched terminal-host worker per terminal (or another appropriately isolated worker lifetime); the original host must retain the ConPTY handle. Arbitrary PTYs cannot simply be reattached if the owning host has died. Do not use a process job setting that kills all child processes when the controller exits.

## 3. Domain model

- **Project:** ID, display name, root directory, configuration, created/updated timestamps.
- **Workspace window:** window ID, project ID, placement, monitor hints, active layout, native UI options.
- **Pane:** pane ID, type, subject ID, saved split-tree position and sizing.
- **Terminal session:** terminal ID, title, executable/args, shell type, initial and last-known cwd, session state, recovery policy, host/process IDs, log refs, last event sequence, optional linked agent ID.
- **Agent:** stable agent ID, name, adapter/provider, provider-native session ID, role/instructions, allowed capabilities, task queue, status, associated terminal ID (if any).
- **Chat:** chat ID, type `local-api` / `external-reference` / `experimental-webview`, provider info or URL, transcript refs, project association.
- **Connection:** directed typed source/destination endpoints (terminal, agent, chat, service), allowlist permissions, reply policy, audit settings; versioned. A non-agent terminal can be observed or controlled, but has no AI task semantics unless an adapter is attached.
- **Task:** task ID, requester, assignee, priority, instructions, dependencies, status, timestamps, result, retries, idempotency key, source messages, linked files/commits.
- **Message:** message ID, source, destination, task, text or structured payload, correlation IDs, delivery state and timestamps.
- **Event:** monotonic sequence per project and unique ID, event type, actor, resource IDs, timestamp, structured metadata, searchable text if applicable.
- **Instruction / lesson:** ID, scope global/project/agent, text, rationale, examples, source event references, revision history, enabled state.

**Rule:** Layout references pane/session IDs; the connection graph references typed endpoints (agent IDs, terminal IDs, chat IDs, etc.). Moving a pane must never mutate the graph. A plain shell is not automatically an agent, but may appear on the graph as a controllable/observable endpoint.

## 4. Terminal capabilities and persistence

### Ordinary terminals

- New tab/pane by executable, shell profile, or saved template.
- Edit titles; reorder tabs; drag tabs into split panes or independent Windows windows.
- Interactive full ANSI/VT rendering, resize, clipboard, mouse input, control keys, scrollback, search.
- Profiles for pwsh.exe, powershell.exe, cmd.exe, wsl.exe, ssh.exe, plus arbitrary commands.
- Save session type, executable, args, last-known cwd, shell integration metadata, scrollback, panel placement.
- `on_ui_close`: leave running; optional user-configurable stop behavior.
- `on_os_restart`: relaunch / prompt / do not relaunch. **Do not blindly replay previous commands.**

**CWD recovery:** a shell's initial cwd is easy; current cwd after `cd` requires supported shell integration (prompt hook, OSC 7 / shell integration markers), or a best-effort fallback. Do not claim arbitrary running commands/SSH state can resume after reboot. WSL users may optionally use tmux inside WSL for richer Linux-process continuity while Windows itself remains up.

**Logs:** optional bounded terminal output recording, separate from durable message/event logs. Redact sensitive values. Do not record raw keystrokes by default (password/secret exposure). Terminal snapshots reconstruct *display*, not a running process.

### AI terminals

- Codex: prefer App Server where practical for structured thread/turn/item events, resumable thread IDs, commands, status, approvals, tool results. Native PTY mode is available when a user specifically wants the CLI interface.
- Claude Code: CLI plus documented session-resume, hooks, MCP integration; record native session ID and events available through supported interfaces. Some events remain less structured than Codex App Server.
- Generic: command-line process plus optional MCP endpoint or hook adapter. Graceful degradation, not false claims about full monitoring.
- Keep stable agent identity separate from provider session and task identity.
- No two independent controllers should concurrently send input into a single agent session without coordinated ownership.

## 5. Communications graph, routing and security

### Connection permissions

`observe`, `message`, `delegate`, `control`, `spawn` (where allowed), and `manage_links` (higher trust). Each directed edge grants only listed capabilities. An `observe` link to a normal terminal provides output/status, while `control` can send PTY input only after deliberate authorization; `delegate` is valid only for an agent/task-capable endpoint. A subordinate's `task.result` reply does **not** imply control authority over its manager. Use reply-only tokens/correlation policy to support one-way delegation with responses.

### Internal message bus

- All first-party agent-to-agent interactions traverse the durable bus.
- Atomic persist-before-delivery, acknowledgment/delivery status, idempotency IDs and bounded retries. A request may be delivered more than once; task handlers must be idempotent where possible.
- Task state machine: `proposed`, `queued`, `running`, `waiting`, `completed`, `failed`, `interrupted`, `cancelled`.
- Subscriptions for UI event stream and agent communication tools.
- Inputs to a busy interactive agent are queued or steered only through a provider-supported method; never blindly type text into an unknown TUI state.
- Out-of-band messages between third-party tools cannot automatically be logged; show an instrumentation/coverage indicator.

### Agent tools (proposed interface)

```text
list_agents(project_id)
get_agent(agent_id)
spawn_agent(project_id, name, provider, cwd, role, policy)
send_message(to_agent_id, text, correlation_id)
assign_task(agent_id, instructions, dependencies, idempotency_key)
get_task(task_id)
list_tasks(project_id)
submit_result(task_id, summary, artifacts, blockers)
request_human_input(task_id, question)
interrupt_agent(agent_id, reason)
read_event_log(project_id, filters)
```

Expose these via local RPC and an MCP server; make destructive operations opt-in and permission-scoped. A human uses the exact same task APIs through the UI.

### Human ownership

For each controllable agent: `orchestrated`, `human_takeover`, `paused`, `read_only` (display mode). A single logical input dispatcher serializes writes. Human takeover should pause new automation but not assume it can safely stop a partially executed tool. Record who sent each instruction.

## 6. Auditable, searchable communications

Store a structured, append-only event stream (with deliberate correction/redaction events) in SQLite, plus FTS5 indexes over safe textual fields.

### Search UI

- Global and project-scoped search.
- Filters: participants, agent, project, task, correlation ID, event type, date range, status, origin human/agent, provider.
- Chronological conversation view; click an event to jump to related task, terminal, diff, or parent instruction.
- Export selected events as Markdown or JSONL, with provenance.
- Annotate message or span: `good prompt`, `repeated failure`, `unnecessary work`, `needs context`, `decision`, `lesson learned`.
- Search terminal output separately from actual first-party messages; never imply raw output is structured conversation.
- Provider metrics: measured tokens and cost where exposed; otherwise mark estimates clearly or leave unknown.

### Prompt improvement workflow

1. Investigate a costly/repetitive sequence using search and event references.
2. Select messages/commands and mark a lesson with an explicit rationale.
3. Create a reusable instruction scoped to this task, agent, project, or global profile.
4. Review and enable the instruction; version it, so it can be undone.
5. Compare subsequent results using grounded measures: token count if available, message count, tool invocations, duration, task outcome, retries.

Do not silently inject accumulated lessons into every agent; automatic instruction accumulation causes prompt bloat and contradictory directives. Never assert private reasoning can be logged: the product captures observable tool calls, messages, outputs and metadata.

### Security

- Default locally bound loopback IPC with authentication, origin validation and tightly scoped Tauri capabilities.
- Treat native webview remote content as untrusted; no unrestricted native RPC from a third-party page.
- DPAPI or Windows Credential Manager for stored credentials; avoid storing tokens in plain YAML.
- Secret redaction in events/exports and configurable retention.
- Protect agent tools from prompt-injected malicious instructions; graph permissions are enforced by service, not trusted to an LLM.
- First release is single-user/local. Remote access and shared team editing require a separate threat model.

## 7. Planning chat: separate experience and billing realities

The planning chat is a first-class **pane type** with a deliberate handoff mechanism to agents, not necessarily an always-on autonomous controller.

### Supported paths

**A. Built-in API-backed chat (supported integration).** Implement chat UI with provider API/SDK (OpenAI, Anthropic, etc.). Complete control over transcript persistence and `Send as task` handoffs. Billed under API/provider terms, **not** the user's ChatGPT web subscription by default.

**B. ChatGPT consumer conversation reference (required MVP).** Store external conversation URL, user notes, selected excerpts, handoff prompts and local provenance. Open in authenticated official app/browser. Provide explicit Copy / Paste into workspace / Send to agent actions. Do not claim automatic read/write access to consumer ChatGPT conversation history.

**C. Experimental native remote webview (research spike, not MVP dependency).** Test navigating the actual ChatGPT site as a separate sandboxed WebView2 surface, without granting local IPC/native privileges. Authentication, third-party login, framing, content security rules, and service compatibility may block this. Reading or automating the site's DOM is not a supported API and should not be the project's integration foundation. If this fails, ship B and A.

### Explicit handoff

From a planning chat: select excerpt / compose instruction -> choose target agents or orchestrator -> review exact payload and scope -> enqueue durable task -> link resulting task and chat excerpt in log. The source must be labeled accurately: API chat, manually copied ChatGPT web content, or user-authored note.

### Billing and expectations

ChatGPT subscriptions and OpenAI API usage have separate billing. Some eligible subscriptions have promotional API credits but this does not merge their usage pools. The product cannot assume an existing ChatGPT subscription is a programmable API or that consumer ChatGPT conversations can be transparently embedded or controlled.

## 8. Recovery contract / failure matrix

| Failure | What survives | What restarts |
|---|---|---|
| Tauri UI closes/crashes | Persistent service and terminals keep running | UI reconnects and restores windows/panes |
| Node controller crashes (single-host prototype) | Persisted metadata and events | Terminal PTYs **may die**; don't claim otherwise |
| Node controller crashes (separate terminal hosts) | Workers with their ConPTY handles and child processes can remain alive | Controller reattaches to worker IPC |
| Terminal host crashes | Other hosts, persisted logs and sessions | Affected process must be relaunched or agent session resumed |
| Windows BSOD/power failure | Durable DB, logs, native AI conversation records (if persisted), working files | OS processes are gone; relaunch shells, resume agents at conversation/task boundary |
| Project window moved onto removed monitor | Saved intent | Clamp and show window within connected display bounds |

### Reconciliation on reboot

1. Launch per-user service and run integrity checks / replay last durable event states.
2. Locate surviving worker processes on ordinary controller restart; after system reboot, none survive.
3. Recreate terminals whose recovery policy is `relaunch`.
4. Resume AI sessions via supported provider ID/session APIs.
5. Mark in-flight tasks `interrupted`, inspect filesystem/Git changes and last tool state.
6. Require human approval before unsafe retries; idempotent tasks can optionally auto-retry.
7. Restore Tauri windows, splits, tabs and scrollback snapshot, showing an unmistakable `restarted` marker rather than pretending uninterrupted execution.

## 9. Proposed UI navigation and controls

- Native left project rail; project switcher with remembered workspace windows.
- Center dock: tab groups, split horizontally/vertically, drag across windows, rename, pin, search within terminal.
- Pane menu: Terminal / Agent / Chat / Graph / Communications / Tasks / Notes.
- Bottom status line: live workers, waiting on human, unread, recovery errors, project root.
- Project search shortcut: Ctrl+Shift+F. Command palette Ctrl+Shift+P. Terminal tab Ctrl+T. Other shortcuts configurable, avoid stealing keys needed by terminal programs.
- Graph: select agent, inspect permissions, directed edges; click edge to view filtered message history.
- Communications: timeline and conversation mode, filterable/searchable, event detail + context.
- Notifications: unread output, task completed, blocked, approval required, human mention, error; no alert spam.
- Native Windows app/window behavior: familiar keyboard/focus, system tray, independent project windows, correct alt-tab/taskbar behavior.

## 10. SQLite starter schema (conceptual, not final migrations)

```sql
CREATE TABLE projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  root_dir TEXT, settings_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE terminal_sessions (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
  title TEXT NOT NULL, command_json TEXT NOT NULL,
  initial_cwd TEXT, last_cwd TEXT,
  recovery_policy TEXT NOT NULL, state TEXT NOT NULL,
  provider_session_id TEXT, host_id TEXT,
  FOREIGN KEY(project_id) REFERENCES projects(id)
);
CREATE TABLE agents (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
  name TEXT NOT NULL, provider TEXT, terminal_id TEXT,
  native_session_id TEXT, role TEXT, state TEXT,
  FOREIGN KEY(project_id) REFERENCES projects(id)
);
CREATE TABLE edges (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
  source_endpoint_type TEXT NOT NULL, source_endpoint_id TEXT NOT NULL,
  destination_endpoint_type TEXT NOT NULL, destination_endpoint_id TEXT NOT NULL,
  capabilities_json TEXT NOT NULL, reply_policy_json TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE tasks (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
  requester_id TEXT, assignee_id TEXT,
  status TEXT NOT NULL, instructions TEXT NOT NULL,
  idempotency_key TEXT, metadata_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE, project_id TEXT NOT NULL,
  occurred_at TEXT NOT NULL, type TEXT NOT NULL,
  actor_id TEXT, source_id TEXT, target_id TEXT,
  task_id TEXT, body_text TEXT, metadata_json TEXT NOT NULL DEFAULT '{}'
);
CREATE VIRTUAL TABLE event_search USING fts5(
  body_text, event_type, actor_name, project_name,
  content=''
);
```

Maintain FTS row IDs and searchable metadata via explicit indexing code or triggers. Add tables for window layouts, chat refs, prompt lessons, attachments, terminal output chunks, credentials refs, approval decisions, task dependencies, agent-session history and schema versions. Define immutable event semantics and redaction before production.

## 11. YAML example (declarative project graph, not runtime state)

```yaml
version: 1
project:
  id: app-dev
  name: App Development
  root: C:/dev/app

terminals:
  dev-server:
    title: Vite Dev Server
    executable: pwsh.exe
    args: []
    cwd: C:/dev/app
    recovery: relaunch_shell  # do not replay commands
  logs:
    title: Logs
    executable: pwsh.exe
    cwd: C:/dev/app
    recovery: relaunch_shell

agents:
  orchestrator:
    provider: codex
    role: coordinator
    cwd: C:/dev/app
    resume: true
  frontend:
    provider: codex
    role: ui-specialist
    cwd: C:/dev/app
    resume: true
  backend:
    provider: claude
    role: api-specialist
    cwd: C:/dev/app
    resume: true

connections:
  - from: orchestrator
    to: frontend
    capabilities: [observe, message, delegate]
    allow_task_replies: true
  - from: orchestrator
    to: backend
    capabilities: [observe, message, delegate]
    allow_task_replies: true
  - from: agent:orchestrator
    to: terminal:logs
    capabilities: [observe]

recovery:
  on_restart: review_interrupted_tasks
  restore_layout: true
```

**Rule:** YAML is declarative configuration, not a concurrent source of truth for live state. Implement explicit import/export with conflict preview and validation, while SQLite owns runtime records. Never put API keys in this YAML.

## 12. MVP boundaries and release slices

### Slice 0 — native terminal workspace (first vertical slice)

**Must:** Tauri installer, project create/open, PowerShell terminal, node-pty, xterm.js, tabs, splits, naming, pane/window persistence, running sessions survive UI close, bounded output replay. Start/reconnect the service independently of UI.

**Acceptance:** Start 3 shell tabs and a dev-server command; close/kill UI; reopen; all 3 have same positions and the dev server remains alive. Kill Windows UI process; restore. Reboot Windows; restore shells with accurate 'restarted' notice and last cwd if known, without auto-replaying dangerous commands.

### Slice 1 — communications and durable tasks

**Must:** event bus, SQLite WAL, FTS5, timeline with searchable messages, task records, event navigation, simple agent list, MCP tools `assign_task`, `send_message`, `submit_result`, human takeover indicators, one full provider integration.

**Acceptance:** Orchestrator assigns two independent tasks; receive searchable, traceable results; inject a human correction while preserving message attribution.

### Slice 2 — visual orchestration and planning handoff

**Must:** React Flow editing, edge permissions, YAML import/export, agent spawn, project-scoped planning chat panel (API-backed option or reference to ChatGPT conversation with manual explicit handoff), stable agent identities, Codex + at least one additional agent CLI path.

**Acceptance:** Draw orchestrator links to two agents, use graph to inspect messages, create task from chat excerpt, close/reopen project and recover all associations.

### Slice 3 — reliability hardening before public MVP

**Must:** terminal-host workers isolated from controller, automatic service restart/reattachment, crash-loop protection, recovery reconciliation, Git worktree policy for concurrent agents, input ownership, local IPC hardening, redaction, retention, backup/restore, migration tests, install/uninstall/updater tests.

**Acceptance:** Kill UI, daemon, terminal-host separately and verify each expected survival level. Test OS reboot or VM hard poweroff and classify unsafe interrupted tasks correctly. Test Windows multi-monitor detach and window restoration.

### Later (explicitly not MVP)

- Cross-machine remote terminal hosting, team sharing, permissions between humans.
- Native Windows virtual-desktop assignment with perfect restoration.
- Automatic ChatGPT consumer conversation synchronization/control (unsupported as a guaranteed integration).
- Rich autonomous token optimization / AI evaluations (first ship manual lessons and grounded metrics).
- Collaborative merge conflict handling or automatic merging of arbitrary agent changes.
- macOS/Linux native process lifetime parity.

## 13. Minimum acceptance and test strategy

- **UI:** drag tab into split and back; detach native window; rename; restart UI; layouts match exactly.
- **Terminal:** arrow keys, Ctrl+C, ANSI, full-screen TUI, colors, resize, long output, UTF-8, SSH, WSL, Windows PowerShell, pwsh.
- **Persistence:** abnormal UI process kill, normal close, Ctrl-Alt-Delete logout, daemon crash, worker crash, Windows restart/poweroff.
- **Concurrency:** duplicate message submission, out-of-order ack, interrupted agent, human steering mid-turn, simultaneous window updates, queue backpressure.
- **Security:** remote website cannot call local privileged RPC; no token logs; command injection paths; unauthorized graph edge denied even if LLM requests it.
- **Logs/search:** searchable messages survive restart, project filters accurate, redacted secrets not indexed, copied prompt carries provenance.
- **AI provider:** verified native session resume, clean handling of interrupted tasks, no accidental duplicate task execution, provider feature detection.
- **Billing:** display API-backed chats as API usage; never label them ChatGPT-subscription chats.

## 14. Repository structure (proposed)

```text
terminal-mesh/
  apps/
    desktop/                  # Tauri 2 + React frontend
    service/                  # persistent Node/TypeScript coordinator
    terminal-host/            # independent ConPTY worker (may follow first slice)
  packages/
    protocol/                 # typed RPC, events, message schemas
    core/                     # projects, task state machine, permissions
    storage/                  # SQLite migrations, FTS, backup
    adapters/
      codex/
      claude/
      generic-cli/
    ui/                       # Chakra components, panes, split layout
  docs/
    decisions/
    provider-compatibility.md
    recovery-contract.md
    security-model.md
  tests/
    integration/
    e2e-windows/
```

## 15. Critical early proof-of-concept risks (do these before polishing)

1. Confirm node-pty/ConPTY behavior when Tauri UI is killed, then when controller process is killed; isolate host in a second process if necessary.
2. Confirm Tauri packaging of Node sidecar and `node-pty` native bindings on the target Windows runtime. A package that works with `npm run dev` but not in an installed binary is not success.
3. Verify Codex App Server resume, event coverage and ability to hand off tasks while using an ordinary terminal view; distinguish App Server-controlled sessions from PTY-controlled sessions.
4. Test Claude Code's hook and MCP support for structured task results and usable resumption.
5. Test a logged-in ChatGPT consumer page in a fully isolated Windows WebView2 surface only as a feasibility experiment. Never make this a required architecture component.
6. Verify shell cwd reporting under PowerShell, pwsh and WSL; show 'unknown' if it can't be established.
7. Verify task bus delivery and recoverability with process termination between DB commit and dispatch.

## 16. Delivery judgment

The product is designable in chat. It is **not** a sensible one-prompt implementation task. A developer (with a coding agent or without) must build and validate multiple running processes and test failure behavior on Windows. Prioritize a vertical slice and enforce the recovery contract from the first commit. Estimated effort for an experienced developer with working coding-agent assistance: several focused engineering weeks to demonstrate a credible local MVP and substantially more hardening for broad distribution; this is an illustrative planning estimate, not a delivery commitment.

## References (verified November 2026)

- Tauri 2, Node sidecar: https://v2.tauri.app/learn/sidecar-nodejs/
- Tauri multiwindow: https://v2.tauri.app/reference/javascript/api/namespacewebviewwindow/
- Tauri window state: https://v2.tauri.app/reference/javascript/window-state/
- node-pty: https://github.com/microsoft/node-pty
- Windows ConPTY: https://learn.microsoft.com/en-us/windows/console/pseudoconsoles
- Codex App Server: https://learn.chatgpt.com/docs/app-server
- SQLite FTS5: https://www.sqlite.org/fts5.html
- React Flow: https://reactflow.dev/learn/concepts/adding-interactivity
- OpenAI ChatGPT vs API billing: https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform
- OpenAI ChatKit (API-backed chat): https://developers.openai.com/api/docs/guides/chatkit
- WebView2 security: https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/security
