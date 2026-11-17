export const PROVIDER_LABELS: Record<string, string> = {
  codex: "Codex",
  claude: "Claude Code",
  opencode: "opencode",
  freebuff: "Freebuff",
  generic: "agent CLI",
};
export const CODEX_DEFAULT_ARGS = [
  "--no-daemon",
  "--ask-for-approval",
  "never",
  "--sandbox",
  "danger-full-access",
];
