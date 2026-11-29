# Agent communication

An agent has a stable routing UUID. Its native conversation ID changes when a
new chat starts. Connections attach to the agent UUID, so starting a chat does
not silently change the recipient of assigned work.

Click an agent in **Connections**, or **Team** above its terminal. The inspector
shows directional permissions, manual/automatic delivery, CLI readiness and the
last successful tool call. **Copy brief** gives that agent its identity and tool
instructions without including credentials.

* **Observe** permits reading the recipient's recorded terminal output.
* **Message** queues a real prompt; its answer is readable with `list_messages`.
* **Delegate** queues a durable task; the requester can read its result with
  `list_tasks`, including over a one-way connection.

Enable **Auto-deliver** on each receiving instance to submit prompts when its
input is empty and ready. Manual mode holds them in the queue. A reverse Message
connection allows a worker to explicitly send the requester another prompt.
Completed results are saved; they do not automatically wake an idle requester.
The orchestrator needs to poll results or arrange an explicit return message.
Tools being available does not guarantee that a model will choose to use them.
No provider identity or policy is hidden or overridden by these connections.

The MCP tools include `whoami`, `assign_task`, `assign_tasks`, `send_message`,
`list_tasks`, `list_messages` and `submit_result`. For a supervised batch, ask
the orchestrator to return:

```json
[{"agent_id":"recipient UUID","instructions":"Scoped task"}]
```

Use **Team → Paste tasks** to review recipients and instructions before queuing
the batch. Every destination needs Delegate permission. The entire batch is
validated and committed together. Repeating the same request key cannot create
duplicate tasks; changing the batch requires a new key.

## CLIs without scoped MCP configuration

Managed terminals inherit a restricted, agent-specific command bridge. In a
PowerShell shell tool:

```powershell
& $env:TERMSANITY_NODE $env:TERMSANITY_AGENT_BRIDGE whoami
& $env:TERMSANITY_NODE $env:TERMSANITY_AGENT_BRIDGE assign task.json
```

On Linux/macOS:

```sh
"$TERMSANITY_NODE" "$TERMSANITY_AGENT_BRIDGE" whoami
```

Commands: `whoami`, `tasks`, `messages`, `assign`, `batch`, `send`, `result`.
Run `help` for the exact JSON fields. Generic local and Free Pi receiving prompts
include a short bridge hint, including in a newly opened chat.
Arguments use the same snake_case fields as MCP. Pass a JSON filename or `-`
for stdin. Idempotency keys should be stable for retries. Native CLI login,
consent, advertisements and tool restrictions remain in effect. Global and
repository MCP configuration are not modified by the bridge.

Free Pi uses the published `free-pi-cli` TUI (`npm install -g free-pi-cli`).
Fresh chats use `--new`; resume uses an exact `--session UUID` and fails if that
chat is unavailable in the selected working directory. Conversation identity
is observed from native files written by that exact process, never by guessing
which machine-wide history file is newest.

## Conversation tabs

The small conversation strip belongs to one agent. **New** opens a fresh native
chat; earlier chats remain listed. Select an earlier chat to resume its exact ID.
Switch to Manual CLI and finish the current turn first. Switching saved chats
closes only that idle instance's CLI and opens the selected conversation.
Pending prompts stay bound to their original conversation and are held for
review rather than silently submitted to another chat. A provider may not create
its conversation ID until the first prompt is submitted.

Starting a chat inside a running CLI is currently supported for Codex, Claude,
Free Pi and installed JSONL profiles. Other providers retain their existing
explicit stop/resume controls until their native New behavior is verified.

## Private local adapters

Private tools are opt-in machine-local profiles, not standard providers or
release dependencies. An owner-supplied manifest can be registered using
`scripts/install-local-agent.ps1 -Manifest <path>`. The executable must already
exist and match the manifest's SHA-256. The script downloads nothing, changes
no provider credentials and restarts no process. Registration lives in
`local-agent-profiles.json` under TermSanity's data directory and is not included
in project exports. Other machines must install the same profile explicitly.

The `jsonl-chat-v1` adapter accepts NDJSON `turn`, `interrupt`, `status` and
`close` commands. It emits `ready`, `session`, `turn_start`, `assistant`,
`needs_input`, `turn_done`, `error` and `closed` events. `session_id` is the
native ID, `assistant.text` contains output, and `turn_done` carries `ok` and
`reply`. Profiles specify launch `args` and `resumeArgs`, with `{cwd}` and
`{conversation}` substitutions. No automatic prompt replay is performed.
