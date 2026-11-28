import { createHash, timingSafeEqual, randomUUID } from "node:crypto";
import { createGunzip } from "node:zlib";
import { createReadStream } from "node:fs";
import { mkdir, open, realpath, unlink, statfs } from "node:fs/promises";
import { join, resolve, relative, dirname } from "node:path";

const registry = "https://registry.npmjs.org/@openai%2Fcodex/";
const MAX_ARCHIVE = 512 * 1024 * 1024,
  MAX_EXPANDED = 1024 * 1024 * 1024;
export async function codexMetadata(version: string, signal: AbortSignal) {
  const response = await fetch(registry + encodeURIComponent(version), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    redirect: "error",
  });
  if (!response.ok || !response.body)
    throw new Error(
      "Could not download Codex package information. Check your connection and retry.",
    );
  let text = "";
  for await (const chunk of response.body as any) {
    text += Buffer.from(chunk).toString("utf8");
    if (text.length > 200000)
      throw new Error("The package metadata is too large.");
  }
  const value = JSON.parse(text);
  if (value.name !== "@openai/codex")
    throw new Error("The registry returned a different package.");
  return value;
}
function verifyDigest(actual: Buffer, integrity: string) {
  if (
    typeof integrity !== "string" ||
    !/^sha512-[A-Za-z0-9+/]+=*$/.test(integrity)
  )
    throw new Error("The package is missing its SHA-512 integrity value.");
  const wanted = Buffer.from(integrity.slice(7), "base64");
  if (wanted.length !== actual.length || !timingSafeEqual(wanted, actual))
    throw new Error("The downloaded package failed its integrity check.");
}
export function verifyArchive(bytes: Buffer, integrity: string) {
  verifyDigest(createHash("sha512").update(bytes).digest(), integrity);
}
type Header = { path: string; size: number; type: string; directory: boolean };
function headerInfo(header: Buffer): Header | undefined {
  if (header.every((c) => c === 0)) return;
  const field = (start: number, length: number) =>
    header
      .subarray(start, start + length)
      .toString("utf8")
      .split("\0")[0];
  const octal = (text: string) => {
    const t = text.trim();
    if (!/^[0-7]+$/.test(t || "0")) throw new Error("Invalid archive size.");
    return parseInt(t || "0", 8);
  };
  let checksum = 0;
  for (let i = 0; i < 512; i++)
    checksum += i >= 148 && i < 156 ? 32 : header[i];
  if (checksum !== octal(field(148, 8)))
    throw new Error("The package contains an invalid archive header.");
  const size = octal(field(124, 12)),
    type = String.fromCharCode(header[156] || 48);
  if (!Number.isSafeInteger(size) || size > MAX_EXPANDED)
    throw new Error("The package archive is too large.");
  if (type === "x" || type === "g") {
    if (size > 16384) throw new Error("Archive metadata is too large.");
    return { path: "", size, type, directory: false };
  }
  if (!["0", "5"].includes(type))
    throw new Error(
      "Links and special files are not supported in tool packages.",
    );
  const name = [field(345, 155), field(0, 100)].filter(Boolean).join("/");
  if ((name === "package" || name === "package/") && type === "5")
    return { path: "", size, type, directory: true };
  if (!name.startsWith("package/") || /[\\:\x00-\x1f]/.test(name))
    throw new Error("Invalid package path.");
  const path = name.slice(8).replace(/\/$/, "");
  if (
    !path ||
    path
      .split("/")
      .some(
        (p) =>
          !p ||
          p === "." ||
          p === ".." ||
          /[ .]$/.test(p) ||
          /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(p),
      )
  )
    throw new Error("The package contains a path outside its install folder.");
  return { path, size, type, directory: type === "5" };
}
function metadata(data: Buffer) {
  if (
    /(?:^|\n)\d+ (?:path|linkpath|size|GNU\.|SCHILY\.)/.test(
      data.toString("utf8"),
    )
  )
    throw new Error("Unsupported archive path metadata.");
}
function track(path: string, seen: Set<string>) {
  if (seen.has(path.toLowerCase()))
    throw new Error("The package contains duplicate paths.");
  seen.add(path.toLowerCase());
  if (seen.size > 5000) throw new Error("The package contains too many files.");
}
/** The same header/path policy is used by the bounded streaming extractor. */
export function archiveEntries(bytes: Buffer) {
  const entries: { path: string; data: Buffer; directory: boolean }[] = [],
    seen = new Set<string>();
  let offset = 0;
  while (offset + 512 <= bytes.length) {
    const h = headerInfo(bytes.subarray(offset, offset + 512));
    offset += 512;
    if (!h) {
      if (!bytes.subarray(offset).every((c) => c === 0))
        throw new Error("Unexpected data after the archive end.");
      return entries;
    }
    if (offset + h.size > bytes.length)
      throw new Error("The package archive is truncated.");
    const data = bytes.subarray(offset, offset + h.size);
    offset += Math.ceil(h.size / 512) * 512;
    if (h.type === "x" || h.type === "g") {
      metadata(data);
      continue;
    }
    if (!h.path) continue;
    track(h.path, seen);
    entries.push({ path: h.path, data, directory: h.directory });
  }
  throw new Error("The package archive has no complete end marker.");
}
async function writeAll(file: Awaited<ReturnType<typeof open>>, data: Buffer) {
  let offset = 0;
  while (offset < data.length) {
    const { bytesWritten } = await file.write(
      data,
      offset,
      data.length - offset,
    );
    if (!bytesWritten)
      throw new Error("The package could not be written to disk.");
    offset += bytesWritten;
  }
}
export async function extractPackageArchive(
  file: string,
  root: string,
  signal: AbortSignal,
) {
  await mkdir(root, { recursive: true });
  const base = await realpath(root);
  const source = createReadStream(file),
    stream = source.pipe(createGunzip({ chunkSize: 65536 }));
  source.on("error", (error) => stream.destroy(error));
  const abort = () => {
    source.destroy();
    stream.destroy(new Error("Installation cancelled."));
  };
  signal.addEventListener("abort", abort, { once: true });
  const iterator = stream[Symbol.asyncIterator]();
  let buffer: Buffer = Buffer.alloc(0),
    expanded = 0;
  async function read(size: number) {
    while (buffer.length < size) {
      const next = await iterator.next();
      if (next.done) throw new Error("The package archive is truncated.");
      expanded += next.value.length;
      if (expanded > MAX_EXPANDED)
        throw new Error("The package exceeds its extraction limit.");
      buffer = Buffer.concat([buffer, next.value]);
    }
    const data = buffer.subarray(0, size);
    buffer = buffer.subarray(size);
    return data;
  }
  const seen = new Set<string>();
  try {
    while (true) {
      signal.throwIfAborted();
      const h = headerInfo(await read(512));
      if (!h) {
        if (!buffer.every((c) => c === 0))
          throw new Error("Unexpected data after the archive end.");
        for await (const chunk of { [Symbol.asyncIterator]: () => iterator }) {
          expanded += chunk.length;
          if (expanded > MAX_EXPANDED || !chunk.every((c: number) => c === 0))
            throw new Error("Unexpected data after the archive end.");
        }
        return;
      }
      if (h.type === "x" || h.type === "g") {
        metadata(await read(h.size));
      } else {
        if (h.path) track(h.path, seen);
        let output: Awaited<ReturnType<typeof open>> | undefined;
        if (h.path) {
          const target = resolve(root, ...h.path.split("/")),
            parent = h.directory ? target : dirname(target);
          await mkdir(parent, { recursive: true });
          const actualParent = await realpath(parent),
            rel = relative(base, actualParent);
          if (rel.startsWith("..") || resolve(base, rel) !== actualParent)
            throw new Error("A package path escaped its staging folder.");
          if (!h.directory) output = await open(target, "wx", 0o600);
        }
        try {
          for (let remaining = h.size; remaining > 0;) {
            const chunk = await read(Math.min(remaining, 65536));
            if (output) await writeAll(output, chunk);
            remaining -= chunk.length;
          }
        } finally {
          await output?.close();
        }
      }
      const padding = (512 - (h.size % 512)) % 512;
      if (padding) await read(padding);
    }
  } finally {
    signal.removeEventListener("abort", abort);
    source.destroy();
    stream.destroy();
  }
}
async function download(
  meta: any,
  file: string,
  signal: AbortSignal,
  progress: (text: string) => void,
) {
  const url = new URL(meta?.dist?.tarball || "");
  if (
    url.protocol !== "https:" ||
    url.hostname !== "registry.npmjs.org" ||
    url.port ||
    url.username ||
    url.password
  )
    throw new Error("Tool downloads must use the official npm registry.");
  const response = await fetch(url, { signal, redirect: "error" });
  if (!response.ok || !response.body)
    throw new Error("The Codex package could not be downloaded.");
  if (Number(response.headers.get("content-length")) > MAX_ARCHIVE)
    throw new Error("The tool package is too large.");
  const output = await open(file, "wx", 0o600),
    hash = createHash("sha512");
  let size = 0,
    last = 0;
  try {
    for await (const chunk of response.body as any) {
      signal.throwIfAborted();
      size += chunk.length;
      if (size > MAX_ARCHIVE)
        throw new Error("The tool package exceeds its download limit.");
      const bytes = Buffer.from(chunk);
      hash.update(bytes);
      await writeAll(output, bytes);
      if (size - last > 16 * 1024 * 1024) {
        last = size;
        progress(`Downloaded ${Math.round(size / 1048576)} MB…\n`);
      }
    }
    await output.sync();
  } finally {
    await output.close();
  }
  verifyDigest(hash.digest(), meta.dist.integrity);
}
export async function installCodexPackages(
  root: string,
  version: string,
  signal: AbortSignal,
  progress: (text: string) => void,
) {
  if (process.platform !== "win32" || !["x64", "arm64"].includes(process.arch))
    throw new Error(
      "Managed Codex installation currently supports Windows x64 and ARM64.",
    );
  const top = await codexMetadata(version, signal);
  if (top.version !== version)
    throw new Error("The registry returned a different Codex version.");
  const alias = `@openai/codex-win32-${process.arch}`,
    nativeVersion = `${version}-win32-${process.arch}`;
  if (
    top.optionalDependencies?.[alias] !== `npm:@openai/codex@${nativeVersion}`
  )
    throw new Error(
      "This Codex version does not publish the expected Windows package.",
    );
  const native = await codexMetadata(nativeVersion, signal);
  if (native.version !== nativeVersion)
    throw new Error("The registry returned a different native package.");
  await mkdir(root, { recursive: true });
  const total =
    Number(top.dist?.unpackedSize || 0) +
    Number(native.dist?.unpackedSize || 0);
  if (!Number.isSafeInteger(total) || total <= 0 || total > MAX_EXPANDED)
    throw new Error("The published package size is not supported.");
  const disk = await statfs(root);
  if (disk.bavail * disk.bsize < total + MAX_ARCHIVE)
    throw new Error(
      "There is not enough free space for the verified download and installed CLI.",
    );
  progress(
    `The private CLI uses about ${Math.ceil(total / 1048576)} MB after installation.\n`,
  );
  for (const [meta, target, label] of [
    [top, join(root, "node_modules", "@openai", "codex"), "launcher"],
    [
      native,
      join(root, "node_modules", "@openai", `codex-win32-${process.arch}`),
      "Windows executable",
    ],
  ] as const) {
    signal.throwIfAborted();
    progress(`Downloading and verifying the Codex ${label}…\n`);
    const archive = join(root, ".package-" + randomUUID() + ".tgz");
    try {
      await download(meta, archive, signal, progress);
      signal.throwIfAborted();
      await extractPackageArchive(archive, target, signal);
    } finally {
      await unlink(archive).catch(() => {});
    }
  }
}
