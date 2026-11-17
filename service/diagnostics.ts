import {
  appendFileSync,
  closeSync,
  existsSync,
  openSync,
  readSync,
  renameSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { redact } from "./storage";

/**
 * One rotating text log per data folder. Nothing in the service wrote a file
 * before this, so a crash or a hung host left no trail to read afterwards.
 */
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_LINE = 4000;

export function serviceLogPath(dir: string) {
  return join(dir, "service.log");
}

function describe(value: unknown): string {
  if (value instanceof Error) return value.stack || value.message;
  if (typeof value === "string") return value;
  if (value === undefined) return "undefined";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

let target = "";

export function logLine(level: string, ...args: unknown[]) {
  if (!target) return;
  const line =
    new Date().toISOString() + " " + level + " " + args.map(describe).join(" ");
  try {
    // Secrets the service already redacts elsewhere stay redacted here too.
    appendFileSync(target, redact(line).slice(0, MAX_LINE) + "\n", {
      mode: 0o600,
    });
  } catch {
    // A missing or read-only data folder must never take the service down.
  }
}

export function configureLogging(dir: string) {
  target = serviceLogPath(dir);
  try {
    if (existsSync(target) && statSync(target).size > MAX_BYTES)
      renameSync(target, target + ".1");
  } catch {
    // Rotation is best effort; a locked file just keeps growing.
  }
  const previous = {
    error: console.error.bind(console),
    warn: console.warn.bind(console),
  };
  console.error = (...args: unknown[]) => {
    logLine("error", ...args);
    previous.error(...args);
  };
  console.warn = (...args: unknown[]) => {
    logLine("warn", ...args);
    previous.warn(...args);
  };
  logLine("info", "service start", process.pid, process.version);
  process.on("uncaughtException", (e) => {
    logLine("fatal", e);
    previous.error(e);
    process.exit(1);
  });
  process.on("unhandledRejection", (e) => logLine("rejection", e));
}

/** Last `lines` entries, read from the end so a big log stays cheap. */
export function readLogTail(
  dir: string,
  lines = 150,
  maxBytes = 256 * 1024,
) {
  let fd: number | undefined;
  try {
    const file = serviceLogPath(dir);
    const stat = statSync(file);
    if (!stat.isFile() || stat.size === 0) return "";
    const length = Math.min(maxBytes, stat.size);
    const buffer = Buffer.alloc(length);
    fd = openSync(file, "r");
    readSync(fd, buffer, 0, length, stat.size - length);
    return buffer
      .toString("utf8")
      .split("\n")
      .filter((line) => line.trim())
      .slice(-lines)
      .join("\n");
  } catch {
    return "";
  } finally {
    if (fd !== undefined)
      try {
        closeSync(fd);
      } catch {}
  }
}
