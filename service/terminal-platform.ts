import { release } from "node:os";

/** Match xterm's scrolling/reflow behavior to the local node-pty backend. */
export function windowsPty() {
  return process.platform === "win32"
    ? {
        backend: "conpty" as const,
        buildNumber: Number(release().split(".")[2]),
      }
    : undefined;
}
