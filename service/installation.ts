import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  unlink,
} from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { atomicJSON, readJSON, alive } from "./common";
import { windowsInstall } from "./windows-install";
import { windowsProcess } from "./process-identity";
import { compareVersions, validVersion } from "../shared/version.cjs";
import { VERSION } from "./version";

type Request = { source: string; version: string; data: string };
type Windows = typeof windowsInstall;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = (file: string) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
const inside = (root: string, file: string) => {
  const p = relative(root, file);
  return p !== "" && p !== ".." && !p.startsWith(".." + sep) && !isAbsolute(p);
};
async function safe(root: string, file: string) {
  if (
    !inside(root, file) ||
    (await lstat(file)).isSymbolicLink() ||
    !inside(await realpath(root), await realpath(file))
  )
    throw new Error(
      "An app-owned path resolves outside its installation folder.",
    );
}
async function ownedDirectory(root: string, directory: string) {
  if (!inside(root, directory)) throw new Error("Invalid app-owned directory.");
  let parent = directory;
  while (!(await lstat(parent).catch(() => undefined)))
    parent = dirname(parent);
  if (parent !== root) await safe(root, parent);
  await mkdir(directory, { recursive: true });
  await safe(root, directory);
}
async function rpc(data: string, method: string) {
  const c = readJSON(join(data, "service.json"));
  if (!c) return undefined;
  if (!Number.isInteger(c.port) || !/^[a-f0-9]{64}$/i.test(c.token))
    throw new Error(
      "The current workspace service has invalid connection details. Reopen the installed app before updating.",
    );
  let h: Response;
  try {
    h = await fetch(`http://127.0.0.1:${c.port}/health`, {
      headers: { Authorization: "Bearer " + c.token },
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    if (c.pid && alive(c.pid))
      throw new Error(
        "The existing workspace service is not responding. It has been left running.",
      );
    return undefined;
  }
  if (!h.ok || !(await h.json()).ok)
    throw new Error("The existing app service could not be verified.");
  const r = await fetch(`http://127.0.0.1:${c.port}/rpc`, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + c.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ method, params: {} }),
    signal: AbortSignal.timeout(20000),
  });
  const body = await r.json();
  if (!r.ok)
    throw Object.assign(
      new Error(
        body.error || "The current workspace could not prepare for an update.",
      ),
      { status: r.status },
    );
  return body.result;
}
async function preflight(data: string) {
  try {
    const prepared = await rpc(data, "update.prepare");
    if (prepared !== undefined) {
      if (
        typeof prepared?.backup !== "string" ||
        !inside(data, resolve(prepared.backup)) ||
        !(await stat(prepared.backup).catch(() => undefined))?.isFile()
      )
        throw new Error(
          "The workspace backup was not confirmed. The installed app has been left unchanged.",
        );
      return prepared;
    }
    if (!(await stat(join(data, "workspace.sqlite")).catch(() => undefined)))
      return undefined;
    const { DatabaseSync, backup } = await import("node:sqlite");
    const db = new DatabaseSync(join(data, "workspace.sqlite"), {
      readOnly: true,
    });
    const destination = join(
      data,
      "backup-" + new Date().toISOString().replace(/[:.]/g, "-") + ".sqlite",
    );
    try {
      await backup(db, destination);
      return { backup: destination };
    } finally {
      db.close();
    }
  } catch (error: any) {
    const c = readJSON(join(data, "service.json"));
    if (
      error.status !== 404 ||
      error.message !== "Unknown operation" ||
      !/^0\.1\.[0-6]$/.test(c?.version)
    )
      throw error;
    const check = async () => {
      const s = await rpc(data, "snapshot");
      if (
        ![s?.agents, s?.tasks, s?.sessions].every(Array.isArray) ||
        s.tasks.some((t: any) => t.status === "running") ||
        s.agents.some((a: any) => a.state === "working")
      )
        throw new Error(
          "Finish active work in the older app before installing this version.",
        );
    };
    await check();
    const backup = await rpc(data, "backup");
    if (typeof backup !== "string" || !backup)
      throw new Error("Workspace backup was not confirmed.");
    await check();
    return { backup };
  }
}
async function shortcuts(root: string, executable: string, windows: Windows) {
  const defaultData = resolve(process.env.LOCALAPPDATA || "", "TermSanity");
  const system = resolve(root).toLowerCase() === defaultData.toLowerCase();
  const menu = system
    ? join(
        process.env.APPDATA!,
        "Microsoft",
        "Windows",
        "Start Menu",
        "Programs",
      )
    : join(root, "installation-test", "Start Menu");
  await mkdir(menu, { recursive: true });
  const menus = [menu];
  if (system && process.env.ProgramData)
    menus.push(
      join(
        process.env.ProgramData,
        "Microsoft",
        "Windows",
        "Start Menu",
        "Programs",
      ),
    );
  const shortcut = join(menu, "TermSanity.lnk"),
    candidates: string[] = [],
    pending = menus.map((scope) => ({ folder: scope, scope }));
  for (let count = 0; pending.length && count < 1000; count++) {
    const { folder, scope } = pending.shift()!;
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(
      () => [],
    )) {
      if (entry.isSymbolicLink()) continue;
      const file = join(folder, entry.name);
      if (entry.isDirectory()) pending.push({ folder: file, scope });
      else if (
        entry.isFile() &&
        /^termsanity.*\.lnk$/i.test(entry.name) &&
        file.toLowerCase() !== shortcut.toLowerCase()
      ) {
        await safe(scope, file);
        candidates.push(file);
      }
    }
  }
  return windows("links", {
    data: root,
    executable,
    shortcut,
    candidates,
    registry: system,
  });
}
export async function cleanupInstalled(
  root: string,
  protectedPaths: string[],
  now = Date.now(),
) {
  const removed: string[] = [];
  // Only versioned, ready caches and receipt-marked binary backups belong to us.
  for (const area of [
    join(root, "runtime"),
    join(root, "updates", "installed"),
  ]) {
    if (!(await lstat(area).catch(() => undefined))) continue;
    try {
      await safe(root, area);
    } catch {
      continue;
    }
    const dirs = await readdir(area, { withFileTypes: true }).catch(() => []);
    const owned = [];
    for (const dir of dirs) {
      if (!dir.isDirectory() || dir.isSymbolicLink()) continue;
      const file = join(area, dir.name),
        cache = area.endsWith(sep + "runtime");
      if (
        cache
          ? !/^\d+\.\d+\.\d+-[a-f0-9]{16}(?:-repair-\d+-\d+)?$/.test(dir.name)
          : readJSON(join(file, "receipt.json"))?.product !== "TermSanity"
      )
        continue;
      if (
        cache &&
        !(await stat(join(file, ".ready")).catch(() => undefined))?.isFile()
      )
        continue;
      const info = await stat(file);
      owned.push({ file, modified: info.mtimeMs });
    }
    owned.sort((a, b) => b.modified - a.modified);
    for (const entry of owned.slice(2)) {
      if (
        now - entry.modified < 7 * 86400000 ||
        protectedPaths.some(
          (p) =>
            resolve(p).toLowerCase() === entry.file.toLowerCase() ||
            inside(entry.file.toLowerCase(), resolve(p).toLowerCase()),
        )
      )
        continue;
      await safe(area, entry.file);
      await rm(entry.file, { recursive: true });
      removed.push(entry.file);
    }
  }
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (
      !entry.isFile() ||
      entry.isSymbolicLink() ||
      !/^\.install-[a-f0-9-]{36}\.exe$/i.test(entry.name)
    )
      continue;
    const file = join(root, entry.name);
    if (
      now - (await stat(file)).mtimeMs < 86400000 ||
      protectedPaths.some(
        (p) => resolve(p).toLowerCase() === file.toLowerCase(),
      )
    )
      continue;
    await safe(root, file);
    await unlink(file);
    removed.push(file);
  }
  return removed;
}
export async function installApplication(
  request: Request,
  windows: Windows = windowsInstall,
) {
  if (
    !isAbsolute(request.data) ||
    !isAbsolute(request.source) ||
    request.version !== VERSION ||
    !validVersion(request.version)
  )
    throw new Error("Invalid application installation request.");
  const root = resolve(request.data);
  await mkdir(root, { recursive: true });
  if ((await lstat(root)).isSymbolicLink())
    throw new Error("The installation folder cannot be a link.");
  if ((await lstat(request.source)).isSymbolicLink())
    throw new Error("The downloaded application cannot be a link.");
  const executable = join(root, "termsanity.exe"),
    lock = join(root, "installation.lock");
  let held;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      held = await open(lock, "wx", 0o600);
      break;
    } catch (error: any) {
      if (error.code !== "EEXIST") throw error;
      if ((await lstat(lock)).isSymbolicLink())
        throw new Error("The installation lock cannot be a link.");
      const owner = readJSON(lock);
      const identity =
        owner?.created && attempt % 20 === 0 && alive(owner.pid)
          ? windowsProcess(owner.pid)
          : undefined;
      if (
        (owner?.pid &&
          (!alive(owner.pid) ||
            (identity && identity.created !== owner.created))) ||
        (!owner && Date.now() - (await stat(lock)).mtimeMs > 30000)
      ) {
        await safe(root, lock);
        await unlink(lock);
        continue;
      }
      await sleep(150);
    }
  }
  if (!held)
    throw new Error(
      "Another TermSanity installation is still finishing. Retry shortly.",
    );
  await held.writeFile(
    JSON.stringify({
      pid: process.pid,
      created: windowsProcess(process.pid)?.created,
    }),
  );
  let staged: string | undefined;
  try {
    const incoming = windows("inspect", {
      executable: request.source,
      data: root,
    });
    if (
      incoming.info?.product !== "TermSanity" ||
      !validVersion(incoming.info?.version) ||
      compareVersions(incoming.info.version, VERSION) !== 0
    )
      throw new Error(
        "The downloaded executable does not match this application version.",
      );
    const current = windows("inspect", { executable, data: root });
    if (current.info && (await lstat(executable)).isSymbolicLink())
      throw new Error("The managed application path cannot be a link.");
    if (
      current.info &&
      (current.info.product !== "TermSanity" ||
        !validVersion(current.info.version))
    )
      throw new Error(
        "The managed application path contains an unrecognized program.",
      );
    const sourceHash = sha(request.source);
    let backup: string | undefined;
    const samePath =
      resolve(request.source).toLowerCase() === executable.toLowerCase();
    const newer =
      current.info && compareVersions(current.info.version, VERSION) >= 0;
    if (!samePath && !newer) {
      const prepared = await preflight(root);
      backup = typeof prepared === "string" ? prepared : prepared?.backup;
      staged = join(root, ".install-" + randomUUID() + ".exe");
      await copyFile(request.source, staged);
      if (sha(staged) !== sourceHash)
        throw new Error(
          "The downloaded application could not be copied correctly.",
        );
      windows("close", { executable, uis: current.uis || [] });
      let previous: string | undefined;
      if (current.info) {
        const folder = join(
          root,
          "updates",
          "installed",
          current.info.version + "-" + sha(executable).slice(0, 12),
        );
        await ownedDirectory(root, folder);
        previous = join(folder, "termsanity.exe");
        await copyFile(executable, previous);
        atomicJSON(join(folder, "receipt.json"), {
          product: "TermSanity",
          version: current.info.version,
          at: new Date().toISOString(),
        });
      }
      try {
        await rename(staged, executable);
        staged = undefined;
      } catch (error) {
        if (previous && sha(executable) !== sha(previous))
          await copyFile(previous, executable);
        throw error;
      }
      if (sha(executable) !== sourceHash)
        throw new Error("The installed application failed its checksum check.");
    }
    const links = await shortcuts(root, executable, windows);
    const inventory = windows("inspect", { executable, data: root });
    const protectedPaths = [
      process.execPath,
      executable,
      request.source,
      ...(inventory.processes || []).map((p: any) => p.path),
    ];
    const removed = await cleanupInstalled(root, protectedPaths).catch(
      () => [],
    );
    const result = {
      product: "TermSanity",
      version: newer ? current.info.version : VERSION,
      executable,
      sha256: sha(executable),
      handoff: !samePath,
      backup,
      removedCaches: removed,
      removedShortcuts: links.removed || [],
      warnings: links.warnings || [],
      at: new Date().toISOString(),
    };
    atomicJSON(join(root, "installation.json"), result);
    return result;
  } finally {
    if (staged) await unlink(staged).catch(() => {});
    await held.close();
    await unlink(lock).catch(() => {});
  }
}
export async function runApplicationInstaller() {
  let input = "";
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 32768)
      throw new Error("Installation request is too large.");
  }
  try {
    process.stdout.write(
      JSON.stringify({
        ok: true,
        ...(await installApplication(JSON.parse(input))),
      }) + "\n",
    );
  } catch (error: any) {
    process.stdout.write(
      JSON.stringify({ ok: false, error: error.message }) + "\n",
    );
    process.exitCode = 1;
  }
}
