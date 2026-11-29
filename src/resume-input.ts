const uuid = "[a-f\\d]{8}-(?:[a-f\\d]{4}-){3}[a-f\\d]{12}";
const uuidPattern = new RegExp("^" + uuid + "$", "i");
export const resumeProviders = [
  "codex",
  "claude",
  "opencode",
  "freebuff",
  "free-pi",
];
export function validConversationId(
  provider: string,
  id: unknown,
): id is string {
  return (
    typeof id === "string" &&
    (provider === "codex" || provider === "claude" || provider === "free-pi"
      ? uuidPattern.test(id)
      : provider === "freebuff"
        ? /^[a-z\d][\w.-]{0,159}$/i.test(id)
        : /^[\w-]{1,160}$/.test(id))
  );
}
export type ResumeInput = {
  nativeId?: string;
  provider?: string;
  error?: string;
};
/** Extract an identity, never executable text or pasted launch flags. */
export function parseResumeInput(provider: string, input: string): ResumeInput {
  if (!resumeProviders.includes(provider))
    return { error: "Resume is not available for this agent." };
  if (input.length > 32000) return { error: "Paste just the resume line." };
  const text = input.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").trim();
  if (!text) return {};
  const bare = text.replace(/^(["'])(.*)\1$/, "$2");
  const normalize = (id: string) =>
    uuidPattern.test(id) ? id.toLowerCase() : id;
  if (
    validConversationId(provider, bare) &&
    (provider !== "opencode" ||
      /^ses_[\w-]+$/.test(bare) ||
      uuidPattern.test(bare))
  )
    return { nativeId: normalize(bare), provider };
  const matches: { nativeId: string; provider: string }[] = [];
  for (const [source, command, flag, id] of [
    ["codex", "(?:codex(?:\\.(?:exe|cmd|ps1))?|@openai/codex)", "resume", uuid],
    ["claude", "claude(?:\\.(?:exe|cmd|ps1))?", "--resume", uuid],
    ["free-pi", "free-pi-cli(?:\\.(?:exe|cmd|ps1))?", "--session", uuid],
    [
      "opencode",
      "opencode(?:\\.(?:exe|cmd|ps1))?",
      "(?:--session|-s)",
      "ses_[\\w-]+",
    ],
    [
      "freebuff",
      "freebuff(?:\\.(?:exe|cmd|ps1))?",
      "--continue",
      "[a-z\\d][\\w.-]{0,159}",
    ],
  ]) {
    const pattern = new RegExp(
      `\\b${command}["']?[ \\t]+(?:[^\\r\\n;&|]*?[ \\t])?${flag}[ \\t]+["']?(${id})(?=$|[\\s"';&|])`,
      "gi",
    );
    for (const match of text.matchAll(pattern)) {
      if (validConversationId(source, match[1]))
        matches.push({ nativeId: normalize(match[1]), provider: source });
    }
  }
  const unique = [
    ...new Map(matches.map((m) => [m.provider + ":" + m.nativeId, m])).values(),
  ];
  if (unique.length > 1)
    return {
      error: "More than one chat found. Paste just the resume line you want.",
    };
  if (unique.length === 1) return unique[0];
  return { error: "Paste a chat ID or a resume line with an ID." };
}
