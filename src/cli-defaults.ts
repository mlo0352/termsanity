export const PROVIDER_LABELS: Record<string, string> = {
  codex: "Codex",
  claude: "Claude Code",
  opencode: "opencode",
  freebuff: "Freebuff",
  "free-pi": "Free Pi",
  generic: "agent CLI",
};
export const CODEX_DEFAULT_ARGS = [
  "--no-daemon",
  "--ask-for-approval",
  "never",
  "--sandbox",
  "danger-full-access",
];

export const CLAUDE_DEFAULT_ARGS = ["--dangerously-skip-permissions"];

export function providerDefaultArgs(
  provider: string,
  unattended = true,
): string[] {
  if (provider === "claude")
    return unattended
      ? [...CLAUDE_DEFAULT_ARGS]
      : ["--permission-mode", "default"];
  if (provider === "codex")
    return unattended
      ? [...CODEX_DEFAULT_ARGS]
      : [
          "--no-daemon",
          "--ask-for-approval",
          "on-request",
          "--sandbox",
          "workspace-write",
        ];
  if (provider === "free-pi") return ["--new"];
  return [];
}

// Arguments go straight to spawn, never through a shell. Backslashes in Windows
// paths remain literal; quotes group words and can be escaped inside a quote.
export function parseCommandArguments(input: string): string[] {
  const result: string[] = [];
  let word = "",
    quote = "",
    started = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && input[i + 1] === quote) word += input[++i];
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      started = true;
    } else if (/\s/.test(c)) {
      if (started) result.push(word);
      word = "";
      started = false;
    } else {
      word += c;
      started = true;
    }
  }
  if (quote) throw new Error("Close the quote in extra options.");
  if (started) result.push(word);
  return result;
}
