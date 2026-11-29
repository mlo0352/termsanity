/** Patch only our packaged dependency copy; never alter a live host or global CLI. */
export function hidePtyHelper(source) {
  const original =
    "child_process_1.fork(path.join(__dirname, 'conpty_console_list_agent'), [_this._innerPid.toString()])";
  if (source.split(original).length !== 2)
    throw Error(
      "node-pty console helper changed; review its no-window options before packaging",
    );
  return source.replace(
    original,
    original.slice(0, -1) + ", { windowsHide: true })",
  );
}
