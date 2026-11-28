# Language tools in TermSanity

Language servers provide code-aware diagnostics and navigation. They parse source files and report things such as a type mismatch, a function's definition, its references or its type. LSP standardizes the messages between a development tool and a language server; see [Microsoft's overview](https://microsoft.github.io/language-server-protocol/). It does not run an AI model.

TermSanity's **Problems** tab displays diagnostics. The **Symbols** subtab offers document symbols, definition, references and type information. Connected agents can request these results through the project-scoped MCP tools `lsp_status`, `diagnostics`, `definition`, `references`, `hover` and `document_symbols`. A CLI must actually be connected to TermSanity's MCP tools to use them. Opening an unrelated CLI does not attach these capabilities automatically, and diagnostics are not automatically sent as prompts.

An already-running CLI keeps its launch-time MCP configuration. Existing older terminal hosts can survive many app upgrades without receiving the new launch configuration. Check for an actual tools handshake in the agent header. When ready to restart that CLI, a managed exact-conversation resume preserves its conversation identity while supplying TermSanity's tool configuration.

## What runs

| Language | Server and selection | Requirements |
| --- | --- | --- |
| TypeScript / JavaScript | The project's `node_modules/typescript/lib/tsserver.js` takes precedence, then the bundled TypeScript copy | Included Node/TypeScript are sufficient for a bare project. Project dependencies and configuration determine how much type information exists. JS type checking requires `checkJs` or `// @ts-check`. |
| Python | `pyright-langserver --stdio` found on PATH | A working Pyright installation and the appropriate Python environment/dependencies |
| Rust | `rust-analyzer` found on PATH | A working analyzer binary, Rust toolchain and project configuration |

TypeScript uses [Microsoft's own tsserver protocol](https://github.com/microsoft/TypeScript/wiki/Standalone-Server-%28tsserver%29), rather than pretending tsserver is a standard LSP executable. Python and Rust use standard LSP over their process pipes. The app normalizes their results into the same UI/tool format.

The controller owns one set of language servers per project, shared by its views and agent tools. Servers start on the first language-tools request. Restart in the Problems pane restarts that project's servers; controller exit disposes them. Terminal processes have a separate lifetime and are unaffected by restarting language tools.

## Use it

1. Choose the project with the correct working folder.
2. Add a nested tab and select **Problems**, or use **Show project problems** in the command palette.
3. Expand the language-server status. It names ready, missing and failed servers, their origin and any startup error. An installed launcher is not proof that its server started.
4. Save a source file in your editor. The app watches saved files and refreshes results; unsaved editor buffers are not synchronized.
5. In **Symbols**, enter a project-relative file path, load symbols and select one before asking for its type, definition or references. Locations can be copied or handed to an agent. In Problems, selecting an error enables copying/sending that location.

## Verification and current machine

Real TypeScript tests find `const n: number = "text"`, report the compiler's assignment error and clear it after a corrected save. They also exercise definition, references, type information, document symbols, empty saves, bundled-server fallback and rejection of paths outside the project. Standard LSP framing and pushed diagnostics have separate protocol-fixture tests. Packaged verification is recorded in [validation.md](validation.md).

On the November 20, 2026 audit host, Pyright was not on PATH. A rust-analyzer launcher existed, but `--version` failed because its Rust toolchain did not contain the analyzer binary. These languages are **not verified working on this host**. Installing a matching server/component is separate from the implemented client integration; recheck server status after changing tool installations. Neither was silently installed or globally reconfigured during this task.

## Practical limits

- The app tracks up to **120 eligible source files** at once, **512 KiB per file**, and **100 diagnostics per file**. Later saves/navigation can change the watch set. This is a bounded summary, not a guarantee of a complete repository scan. Servers may themselves load imported/configured project dependencies.
- Generated/dependency directories, declaration files and minified files are skipped. Only the supported file extensions use a server.
- Startup and initial scans are asynchronous. Saved-file changes are debounced by 250 ms; the visible Problems pane refreshes approximately every 1.2 seconds. “Reading project” is not presented as a successful whole-project check.
- Results are derived in memory and rebuilt after restart. They are not a durable diagnostic database.
- A clean Problems view does not prove that tests, builds, ESLint, security checks or other language-specific tools pass. Those remain separate tools.
- Missing dependencies, an unsuitable project TypeScript version or a broken external server can reduce results or produce a visible error. No successful Python/Rust live execution is claimed merely because protocol fixtures pass.
