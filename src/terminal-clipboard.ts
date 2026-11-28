/** Return false to keep a clipboard shortcut out of the PTY, true for ordinary
 * input. Plain Ctrl+C without a selection retains the CLI's interrupt action. */
export function terminalClipboardHandler(
  selection: () => string,
  write: (text: string) => Promise<void>,
  notice: (message: string) => void,
) {
  let copying = false;
  return (event: KeyboardEvent): boolean => {
    if (event.code !== "KeyC") return true;
    if (copying && event.type === "keyup") {
      copying = false;
      event.preventDefault();
      return false;
    }
    if (!event.ctrlKey || event.altKey || event.metaKey || event.isComposing)
      return true;
    const text = selection();
    if (!event.shiftKey && !text && !copying) return true;
    event.preventDefault();
    if (event.type === "keydown" && !event.repeat) {
      copying = true;
      if (text)
        void Promise.resolve()
          .then(() => write(text))
          .catch((e) => notice("Could not copy terminal text: " + String(e)));
      else
        notice(
          "Select terminal text to copy. Ctrl+C without a selection interrupts the running command.",
        );
    }
    return false;
  };
}
