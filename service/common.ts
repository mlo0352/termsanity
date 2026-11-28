import {
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  openSync,
  closeSync,
  unlinkSync,
  statSync,
  fsyncSync,
} from "node:fs";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
export const token = () => randomBytes(32).toString("hex");
export function readJSON(file: string) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
export function atomicJSON(file: string, value: any) {
  const tmp = file + "." + process.pid + "." + randomUUID() + ".tmp";
  let fd: number | undefined;
  try {
    fd = openSync(tmp, "wx", 0o600);
    writeFileSync(fd, JSON.stringify(value));
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    const replaceDeadline = performance.now() + 3000;
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(tmp, file);
        return;
      } catch (error: any) {
        // Windows scanners/readers can briefly deny a replace. Keep the old
        // complete file throughout; never unlink it to force a rename through.
        if (
          performance.now() >= replaceDeadline ||
          !["EPERM", "EACCES", "EBUSY"].includes(error.code)
        )
          throw error;
        Atomics.wait(
          new Int32Array(new SharedArrayBuffer(4)),
          0,
          0,
          Math.min(8 * 2 ** attempt, 100),
        );
      }
    }
  } finally {
    if (fd !== undefined) closeSync(fd);
    try {
      unlinkSync(tmp);
    } catch {}
  }
}
export function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
export function acquireLock(dir: string, name: string) {
  const path = join(dir, name + ".lock");
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, "wx", 0o600);
      writeFileSync(fd, JSON.stringify({ pid: process.pid }));
      closeSync(fd);
      return true;
    } catch {
      const current = readJSON(path);
      if (current?.pid && alive(current.pid)) return false;
      try {
        if (!current && Date.now() - statSync(path).mtimeMs < 10000)
          return false;
        unlinkSync(path);
      } catch {
        return false;
      }
    }
  }
  return false;
}
export function releaseLock(dir: string, name: string) {
  const path = join(dir, name + ".lock");
  if (readJSON(path)?.pid === process.pid)
    try {
      unlinkSync(path);
    } catch {}
}
export function dataDir() {
  const i = process.argv.indexOf("--data");
  const dir =
    i >= 0
      ? process.argv[i + 1]
      : process.env.TERMSANITY_DATA ||
        join(process.env.LOCALAPPDATA || process.cwd(), "TermSanity");
  mkdirSync(join(dir, "hosts"), { recursive: true });
  return dir;
}
export function isOriginAllowed(origin?: string) {
  return (
    !origin ||
    [
      "tauri://localhost",
      "http://tauri.localhost",
      "https://tauri.localhost",
      "http://127.0.0.1:1420",
    ].includes(origin)
  );
}
