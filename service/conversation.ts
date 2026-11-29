import { randomUUID } from "node:crypto";
import type { Agent, Session } from "../src/types";

import { validConversationId } from "../src/resume-input";
export { validConversationId } from "../src/resume-input";
const values = new Set([
  "-c",
  "--config",
  "-m",
  "--model",
  "-p",
  "--profile",
  "-s",
  "--sandbox",
  "-a",
  "--ask-for-approval",
  "-C",
  "--cd",
  "--cwd",
  "--add-dir",
  "--enable",
  "--disable",
  "--local-provider",
  "--remote",
  "--remote-auth-token-env",
  "--settings",
  "--mcp-config",
  "--permission-mode",
  "--allowedTools",
  "--disallowedTools",
]);
/** Keep launch policy/options, never replay an initial prompt or a resume picker. */
export function conversationOptions(args: string[]) {
  const result: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") break;
    if (/^--(?:resume|session|session-id|continue)=/.test(arg)) continue;
    if (["--resume", "--session", "--session-id", "--continue"].includes(arg)) {
      if (args[i + 1] && !args[i + 1].startsWith("-")) i++;
      continue;
    }
    if (
      [
        "--last",
        "--all",
        "--continue",
        "--new",
        "-r",
        "--fork-session",
      ].includes(arg)
    )
      continue;
    if (!arg.startsWith("-")) continue;
    result.push(arg);
    if (values.has(arg) && args[i + 1] !== undefined) result.push(args[++i]);
  }
  return result;
}
export function argumentConversationId(provider: string, args: string[] = []) {
  for (let i = 0; i < args.length; i++) {
    if (values.has(args[i])) {
      i++;
      continue;
    }
    const flag =
      provider === "codex"
        ? "resume"
        : provider === "claude"
          ? "--resume"
          : provider === "freebuff"
            ? "--continue"
            : "--session";
    if (flag.startsWith("--") && args[i].startsWith(flag + "=")) {
      const value = args[i].slice(flag.length + 1);
      if (validConversationId(provider, value)) return value;
    }
    if (args[i] === flag && validConversationId(provider, args[i + 1]))
      return args[i + 1];
  }
}
export function exactResumeArgs(
  provider: string,
  args: string[],
  nativeId: string,
) {
  if (!validConversationId(provider, nativeId))
    throw new Error(
      "A valid saved conversation ID is required. A fresh chat was not started.",
    );
  const options = conversationOptions(args);
  if (provider === "codex") return [...options, "resume", nativeId];
  if (provider === "claude") return [...options, "--resume", nativeId];
  if (provider === "opencode") return [...options, "--session", nativeId];
  if (provider === "freebuff") return [...options, "--continue", nativeId];
  if (provider === "free-pi") return [...options, "--session", nativeId];
  throw new Error(
    "Exact resume is not verified for this provider. Open its saved conversation explicitly; a fresh chat was not started.",
  );
}
export function codexDirectoryArgs(args: string[], cwd: string) {
  const options = conversationOptions(args),
    clean: string[] = [];
  for (let i = 0; i < options.length; i++) {
    const arg = options[i];
    if (["--cd", "-C"].includes(arg)) {
      i++;
      continue;
    }
    if (/^(--cd=|-C=)/.test(arg)) continue;
    clean.push(arg);
    if (values.has(arg) && options[i + 1] !== undefined)
      clean.push(options[++i]);
  }
  return ["--cd", cwd, ...clean];
}
export function savedConversation(session: Session, agent: Agent) {
  return (
    agent.nativeSessionId ||
    session.conversation?.nativeId ||
    argumentConversationId(agent.provider, session.cliArgs)
  );
}
export function interruptionNotice(
  session: Session,
  detail?: string,
): NonNullable<Session["recoveryNotice"]> {
  return session.recoveryNotice &&
    !session.recoveryNotice.acknowledgedAt &&
    (!detail || session.recoveryNotice.detail.includes(detail))
    ? session.recoveryNotice
    : {
        id: randomUUID(),
        at: new Date().toISOString(),
        detail:
          (detail &&
          session.recoveryNotice &&
          !session.recoveryNotice.acknowledgedAt
            ? session.recoveryNotice.detail + " " + detail
            : detail) ||
          "This agent stopped unexpectedly, possibly after a crash, BSOD, restart, or forced exit. Its last turn may not have finished. Review the conversation and any changes before continuing. Saved prompts are not automatically replayed.",
        nativeId: session.conversation?.nativeId,
      };
}
