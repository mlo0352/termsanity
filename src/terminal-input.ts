import type { Session } from "./types";

// ConPTY accepts a native Shift+Enter record. This preserves PSReadLine's
// AddLine binding; LF alone is interpreted as Ctrl+Enter by its Windows reader.
export const WINDOWS_SHIFT_ENTER = "\x1b[13;28;13;1;16;1_\x1b[13;28;13;0;16;1_";
export function newlineInput(
  session: Session,
  bracketedPaste: boolean,
  windows: boolean,
) {
  if (bracketedPaste) return "\x1b[200~\n\x1b[201~";
  if (
    windows &&
    !session.agentId &&
    !session.launch &&
    !session.activity?.provider &&
    /(?:^|[\\/])(?:pwsh|powershell)(?:\.exe)?$/i.test(session.executable)
  )
    return WINDOWS_SHIFT_ENTER;
  return "\n";
}
