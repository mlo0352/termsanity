import { spawn } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
export const delay = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(fn, timeout = 30000) {
  let last;
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (e) {
      last = e;
    }
    await delay(100);
  }
  throw last || new Error("Timed out");
}
export async function toolingService(
  t,
  name = "tooling",
  existingDir,
  extraEnv = {},
) {
  const dir = existingDir || resolve(".test-data", name + "-" + randomUUID());
  await mkdir(dir, { recursive: true });
  const child = spawn(
    process.execPath,
    ["runtime/service.cjs", "--data", dir],
    {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, TERMSANITY_ROOT: process.cwd(), ...extraEnv },
    },
  );
  let log = "";
  child.stdout.on("data", (d) => (log = (log + d).slice(-5000)));
  child.stderr.on("data", (d) => (log = (log + d).slice(-5000)));
  const creds = await until(async () => {
    const c = JSON.parse(await readFile(join(dir, "service.json"), "utf8"));
    return c.pid === child.pid && c;
  }).catch((e) => {
    child.kill();
    throw new Error(e.message + " " + log);
  });
  const rpc = async (method, params = {}) => {
    const res = await fetch(`http://127.0.0.1:${creds.port}/rpc`, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + creds.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ method, params }),
    });
    const b = await res.json();
    if (!res.ok) throw new Error(b.error);
    return b.result;
  };
  t?.after(async () => {
    try {
      const snap = await rpc("snapshot");
      for (const b of snap.browsers || [])
        await rpc("browser.stop", { id: b.id });
      for (const s of snap.sessions || [])
        if (["starting", "running"].includes(s.state))
          await rpc("session.stop", { id: s.id });
      await rpc("service.shutdown");
    } catch {}
    await delay(300);
    child.kill();
  });
  const mcp = async (token, name, args = {}, method = "tools/call") => {
    for (let attempts = 0; attempts < 6; attempts++) {
      const res = await fetch(`http://127.0.0.1:${creds.port}/mcp`, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: randomUUID(),
          method,
          params: method === "tools/call" ? { name, arguments: args } : args,
        }),
      });
      const b = await res.json();
      if (b.error && /Rate limited/.test(b.error.message)) {
        await delay(550);
        continue;
      }
      if (b.error) throw new Error(b.error.message);
      return b.result?.content
        ? JSON.parse(b.result.content[0].text)
        : b.result;
    }
    throw new Error("MCP did not recover its rate budget");
  };
  return { dir, child, creds, rpc, mcp, log: () => log };
}
