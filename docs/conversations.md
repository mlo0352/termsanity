# Conversation tracking and recovery

Each managed agent tab has a current native conversation ID and a durable ledger of IDs observed in that terminal. A terminal process and a provider conversation are separate identities: `/new` can change the chat while the process keeps running. Use **Chats** in the terminal toolbar to see those earlier conversations and copy their full IDs.

When adding an agent, turn on **Resume existing chat** and paste an ID, resume command or the copied terminal output. Recognized commands select Codex, Claude, OpenCode or Freebuff automatically. Local history supplies available titles and folders when those fields have not been edited. The app extracts only the ID; it does not execute pasted text or copy launch flags. **Start after adding** resumes immediately, or leave it off to save a planned agent with the exact ID. Codex App Server saves the thread and stays paused until work is assigned. An invalid ID remains an error rather than starting a fresh chat. Native unfinished-turn warnings are retained.

Managed Codex launches put `session-id` first in the CLI's own status line. TermSanity reads a complete UUID only from the footer below the live composer; transcript UUIDs and truncated IDs are ignored. Lifecycle/turn hooks supply a second identity channel. This captures startup and `/new` before the first prompt when the full footer is visible. User CLI arguments can override the status line; hooks remain the fallback. Extremely narrow terminals or future CLI UI changes can delay capture until a hook runs.

Hooks flush identity metadata to `<data>/hosts/<terminal-id>.json.conversations.jsonl` before contacting the host. The host records footer transitions in the same journal; the controller indexes all valid IDs into SQLite. No prompt text, reply text or credentials are written to this identity journal. It tolerates a torn final record, deduplicates repeated identity events and checks the host generation before changing the current pointer. Older generations remain in history. A storage failure shows a warning and retries while the CLI continues running. This reduces crash exposure; it does not promise recovery of an event that never reached the terminal or hook, or protection against a drive that loses flushed writes.

**Chats** provides three views for Codex:

- **Recorded in this terminal** contains IDs actually observed here or explicitly chosen.
- **Codex chats in this folder** lists native history candidates in the tab's working folder.
- **All Codex chats on this machine** searches the active Codex home (`CODEX_HOME`, otherwise the user's `.codex` directory).

Search title, first message or ID, preview recent user/agent messages from supported native history, and copy the exact ID. Older histories can show only their first message; missing native records still retain the recorded ID. Native databases are opened read-only. Folder and date matches never automatically identify a conversation.

Browsing leaves a running CLI untouched. Stop the agent before selecting another chat for that tab. **Use this conversation** saves the exact choice; **Resume here** saves it and launches the provider's exact resume command. The tab's current working folder is retained unless **Use conversation's original working folder** is checked. The selected folder must exist. Existing interruption warnings stay visible until reviewed; prompts are not replayed automatically.

When `/new` changes the current conversation, automatic delivery pauses. Prompts already bound to the earlier conversation stay held. Resume that chat to use them there, or explicitly review and requeue/retry them for the new chat. Late old-thread completions and sub-agent hooks are retained as observations without changing the active root conversation.

Tabs launched before identity tracking can have no saved ID, particularly after a crash without an exit footer. **Browse saved conversations** replaces the need to locate and paste an ID manually. Choose by title and preview; a shared working folder does not identify a particular chat. Native previews are available for Codex and Freebuff; other adapters retain IDs supplied by their integrations.

## Freebuff recovery

An interrupted Freebuff tab offers **Choose a saved Freebuff chat**. Pick by title and preview, then **Resume here**. Freebuff stores chats under `FREEBUFF_CONFIG_DIR` (normally `~/.config/manicode`), in `projects/<working-folder-name>/chats/<chat-id>`. The picker reads that folder's saved transcript and agent checkpoint without changing either. Chats still open in a provider process are marked and cannot be resumed over; incomplete checkpoints remain visible with an explanation.

TermSanity launches `--continue <exact-id>`, never an unspecified recent chat. Both the controller and the launch adapter validate that exact checkpoint, because Freebuff itself can fall back to a recent chat when an ID is missing. A missing or damaged checkpoint therefore stops the launch. A different working-folder name uses a different Freebuff history bucket; keep the correct folder when recovering a chat.

The scoped Node launcher records only the actual Freebuff child PID, process generation and start time. The host matches those to Freebuff's structured local logs and journals the native chat ID, including changes made with `/new`. An explicit loaded-chat event supplies its actual ID even when it was logged in a temporary startup folder. Folder recency and other Freebuff instances' logs cannot change the identity. Automatic delivery stays held on a resumed CLI until the requested ID is confirmed. No provider account or global configuration is rewritten. Freebuff controls any remaining server-side session time; restoring the local conversation does not grant or extend it.
