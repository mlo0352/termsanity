import { createServer } from "node:http";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import * as pty from "node-pty";
import { Terminal } from "@xterm/headless";
import { atomicJSON, readJSON } from "./common";
import { redact } from "./storage";
import { cliLaunch } from "./cli-launch";
import { normalizePrompt, promptState, isTerminalResponse } from "./cli-screen";
import type { CliStatus } from "../src/types";
import type { CliReceipt } from "./cli-protocol";

/** Providers whose completion is inferred from the screen, with no hook to call. */
const SCREEN_ONLY = ["generic", "opencode", "freebuff"];
/**
 * Provider failures are terminal for a delivery. Leaving one as a draft (as
 * opencode does, keeping the failed prompt in its box) strands the task.
 */
const PROVIDER_FAILURE =
  /insufficient (?:balance|quota|credits)|out of credits|quota exceeded|payment required|rate limit(?:ed)?|too many requests|unauthorized|invalid api key|authentication (?:failed|required)/i;

export async function runHost(dir: string, id: string) {
  const file = join(dir, "hosts", id + ".json"),
    config = readJSON(file);
  if (!config) throw new Error("Missing terminal configuration");
  const epoch = randomUUID(),
    isCli = !!config.agentId && !!config.launch;
  const screen = isCli
    ? new Terminal({
        cols: 100,
        rows: 30,
        scrollback: 400,
        allowProposedApi: true,
      })
    : undefined;
  const ledgerFile = join(dir, "hosts", id + ".deliveries.json");
  const receipts: Record<string, CliReceipt> = readJSON(ledgerFile) || {};
  for (const receipt of Object.values(receipts))
    if (["prepared", "submitted"].includes(receipt.phase)) {
      receipt.phase = "uncertain";
      receipt.error =
        "The previous terminal host ended before completion was recorded";
    }
  if (Object.keys(receipts).length) atomicJSON(ledgerFile, receipts);
  const seenHookEvents = new Set(
    Object.values(receipts)
      .map((r) => r.hookEventId)
      .filter(Boolean),
  );
  const watchdogMs = Math.max(
    500,
    Number(process.env.TERMSANITY_CLI_WATCHDOG_MS) || 5 * 60 * 1000,
  );
  let genericWasBusy = false,
    activePrompt = "";
  let active: CliReceipt | undefined,
    automation = false,
    seq = 0,
    exitCode: number | undefined,
    dirty = false,
    lastOutput = Date.now(),
    lastCwd = config.lastCwd || config.cwd,
    tail = "",
    output = readJSON(join(dir, "hosts", id + ".output.json"))?.data || "";
  let status: CliStatus = {
    version: 1,
    epoch,
    state: isCli ? "starting" : "unknown",
    detail: isCli
      ? "Starting the agent CLI"
      : "This is a shell; launch an agent CLI for delivery",
    automation,
    processKind: isCli ? "agent-cli" : "shell",
  };
  function broadcast(value: any) {
    const text = JSON.stringify(value);
    for (const ws of wss.clients)
      if (ws.readyState === WebSocket.OPEN) {
        if (ws.bufferedAmount > 2 * 1024 * 1024)
          ws.close(1013, "Slow consumer");
        else ws.send(text);
      }
  }
  function saveOutput() {
    atomicJSON(join(dir, "hosts", id + ".output.json"), { data: output, seq });
    dirty = false;
  }
  function saveReceipt(receipt: CliReceipt) {
    receipts[receipt.id] = receipt;
    atomicJSON(ledgerFile, receipts);
    broadcast({ type: "delivery.receipt", id, receipt });
  }
  function viewport() {
    if (!screen) return "";
    const b = screen.buffer.active;
    return Array.from(
      { length: screen.rows },
      (_, i) => b.getLine(b.viewportY + i)?.translateToString(true) || "",
    ).join("\n");
  }
  function analyze() {
    let next: Pick<CliStatus, "state" | "detail">;
    if (exitCode !== undefined)
      next = { state: "exited", detail: "The agent process exited" };
    else if (!screen)
      next = {
        state: "unknown",
        detail: "This is a shell; launch an agent CLI for delivery",
      };
    else if (active?.phase === "prepared")
      next = { state: "busy", detail: "Submitting the queued prompt" };
    else {
      next = promptState(screen, config.launch, config.cliReadyPattern);
      // CLIs without hooks report completion by returning to their prompt.
      if (SCREEN_ONLY.includes(config.launch) && active?.phase === "submitted") {
        if (next.state === "busy") genericWasBusy = true;
        if (
          genericWasBusy &&
          next.state === "ready" &&
          Date.now() - lastOutput >= 750
        ) {
          const result = viewport().trim();
          active = {
            ...active,
            phase: "completed",
            completedAt: new Date().toISOString(),
            result: redact(
              result ||
                "The CLI returned to its ready prompt. See terminal output.",
            ),
          };
          saveReceipt(active);
          active = undefined;
          activePrompt = "";
        } else {
          // A provider error on screen ends the turn even though the CLI keeps
          // its input box occupied, which is what opencode does on failure.
          // The submitted prompt is echoed above it, so ignore matches in it.
          const failure = viewport()
            .split("\n")
            .map((line) => line.trim())
            .map((line) => ({ line, hit: line.match(PROVIDER_FAILURE) }))
            .find(
              ({ hit }) =>
                hit &&
                !activePrompt.toLowerCase().includes(hit[0].toLowerCase()),
            );
          if (failure?.hit) {
            // opencode draws its transcript in columns, so the matching row can
            // also hold the prompt. Keep the provider's own words only.
            const at = failure.hit.index ?? 0;
            const reason = failure.line
              .slice(at, at + 200)
              .replace(/[┃│]/g, " ")
              .replace(/\s+/g, " ")
              .trim();
            active = {
              ...active,
              phase: "completed",
              completedAt: new Date().toISOString(),
              failed: true,
              result: redact(reason).slice(0, 300),
            };
            saveReceipt(active);
            active = undefined;
            activePrompt = "";
          } else if (
            Date.now() - lastOutput > watchdogMs &&
            next.state !== "attention" &&
            next.state !== "ready"
          ) {
            // No hook can tell us the turn ended, so silence after submission
            // becomes a reviewable delivery instead of a permanently running task.
            active = {
              ...active,
              phase: "uncertain",
              error: `No output from the agent CLI for ${Math.round(
                (Date.now() - lastOutput) / 1000,
              )}s after the prompt was submitted; review the terminal before retrying`,
            };
            saveReceipt(active);
            active = undefined;
            activePrompt = "";
          }
        }
      }
      if (active?.phase === "submitted" && next.state !== "attention")
        next = {
          state: "busy",
          detail: "Waiting for the current agent response",
        };
      else if (next.state === "ready" && Date.now() - lastOutput < 250)
        next = {
          state: "unknown",
          detail: "Waiting for the CLI display to settle",
        };
    }
    const value: CliStatus = {
      ...next,
      version: 1,
      epoch,
      automation,
      processKind: isCli ? "agent-cli" : "shell",
      activeDeliveryId: active?.id,
    };
    if (JSON.stringify(value) !== JSON.stringify(status)) {
      status = value;
      broadcast({ type: "cli.state", id, cli: status });
    }
  }
  const server = createServer(async (req, res) => {
    if (
      req.headers.authorization !== `Bearer ${config.token}` ||
      req.headers.origin
    ) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.pathname === "/delivery") {
        const receipt = receipts[url.searchParams.get("id") || ""];
        res
          .writeHead(receipt ? 200 : 404)
          .end(JSON.stringify(receipt || { error: "No receipt" }));
        return;
      }
      if (url.pathname === "/hook" && req.method === "POST") {
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 256 * 1024)
            throw new Error("Hook payload too large");
        }
        const value = JSON.parse(body);
        if (value.epoch !== epoch)
          throw new Error("Hook belongs to an older CLI process");
        const kind = value.kind;
        if (
          ![
            "session",
            "ready",
            "busy",
            "attention",
            "complete",
            "failed",
          ].includes(kind)
        )
          throw new Error("Unknown hook event");
        if (value.eventId && seenHookEvents.has(value.eventId)) {
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (kind === "complete" || kind === "failed") {
          if (active?.phase === "submitted") {
            active = {
              ...active,
              phase: "completed",
              completedAt: new Date().toISOString(),
              result: redact(String(value.result || "")).slice(0, 128000),
              failed: kind === "failed",
              hookEventId: value.eventId,
            };
            saveReceipt(active);
            active = undefined;
          }
        }
        if (value.eventId) seenHookEvents.add(value.eventId);
        broadcast({
          type: "cli.event",
          id,
          event: {
            kind,
            sessionId: value.sessionId,
            turnId: value.turnId,
            result:
              kind === "complete" || kind === "failed"
                ? redact(String(value.result || "")).slice(0, 128000)
                : undefined,
          },
        });
        analyze();
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.end(
        JSON.stringify({
          pid: process.pid,
          childPid: term?.pid,
          state: exitCode === undefined ? "running" : "exited",
          exitCode,
          lastCwd,
          protocolVersion: 1,
          cli: status,
        }),
      );
    } catch (e: any) {
      res.writeHead(400).end(JSON.stringify({ error: e.message }));
    }
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });
  server.on("upgrade", (req, socket, head) => {
    if (
      req.headers.authorization !== `Bearer ${config.token}` ||
      req.headers.origin
    ) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws));
  });
  let executable = config.executable,
    args = config.args || [];
  if (isCli) {
    const launch = cliLaunch(config, file, epoch);
    executable = launch.command;
    args = launch.args;
  } else if (
    /(?:pwsh|powershell)(?:\.exe)?$/i.test(executable) &&
    args.length === 0
  ) {
    const script = `$global:TermSanityPrompt = $function:prompt; function global:prompt { $p = (Get-Location).ProviderPath; [Console]::Write(([char]27).ToString() + ']7;file://localhost/' + ($p -replace '\\\\','/') + [char]7); if ($global:TermSanityPrompt) { & $global:TermSanityPrompt } else { 'PS ' + $p + '> ' } }`;
    args = [
      "-NoLogo",
      "-NoExit",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ];
  }
  let term: pty.IPty;
  try {
    term = pty.spawn(executable, args, {
      name: "xterm-256color",
      cols: 100,
      rows: 30,
      cwd: existsSync(config.lastCwd || config.cwd)
        ? config.lastCwd || config.cwd
        : config.cwd,
      env: {
        ...process.env,
        TERM: "xterm-256color",
        COLORTERM: "truecolor",
        TERMSANITY_HOST_FILE: file,
        TERMSANITY_CLI_EPOCH: epoch,
        ...(config.mcp
          ? {
              TERMSANITY_MCP_URL: config.mcp.url,
              TERMSANITY_MCP_TOKEN: config.mcp.token,
            }
          : {}),
      },
      useConpty: true,
    });
  } catch (e: any) {
    atomicJSON(file, {
      ...config,
      pid: process.pid,
      state: "error",
      error: e.message,
    });
    throw e;
  }
  screen?.onData((data) => {
    if (isTerminalResponse(data) && exitCode === undefined) term.write(data);
  });
  term.onData((data) => {
    lastOutput = Date.now();
    screen?.write(data);
    tail = (tail + data).slice(-8192);
    const matches = [
      ...tail.matchAll(/\x1b\]7;file:\/\/[^/]*\/(.*?)(?:\x07|\x1b\\)/g),
    ];
    if (matches.length) {
      try {
        lastCwd = decodeURIComponent(matches.at(-1)![1]).replace(
          /^\/([A-Za-z]:)/,
          "$1",
        );
      } catch {}
      tail = "";
    }
    const safe = redact(data);
    output = (output + safe).slice(-512 * 1024);
    dirty = true;
    seq++;
    broadcast({ type: "output", id, data: safe, seq, lastCwd });
  });
  term.onExit((e) => {
    exitCode = e.exitCode;
    if (active) {
      active = {
        ...active,
        phase: "uncertain",
        error: "The CLI process exited before its response was recorded",
      };
      saveReceipt(active);
      active = undefined;
    }
    saveOutput();
    analyze();
    atomicJSON(file, {
      ...readJSON(file),
      pid: process.pid,
      state: "exited",
      exitCode,
      lastCwd,
    });
    broadcast({ type: "exit", id, exitCode });
    setTimeout(() => process.exit(0), 1500);
  });
  async function deliver(ws: WebSocket, msg: any) {
    const deliveryId = String(msg.deliveryId || "");
    if (!/^[a-f0-9-]{36}$/i.test(deliveryId))
      throw new Error("Invalid delivery ID");
    const text = normalizePrompt(msg.text);
    activePrompt = text;
    const hash = createHash("sha256").update(text).digest("hex");
    if (receipts[deliveryId]) {
      if (receipts[deliveryId].hash !== hash)
        throw new Error("Delivery ID was used for a different prompt");
      ws.send(
        JSON.stringify({
          type: "delivery.receipt",
          id,
          receipt: receipts[deliveryId],
        }),
      );
      return;
    }
    analyze();
    if (!automation || !isCli || status.state !== "ready" || active)
      throw new Error(
        !automation ? "Automatic delivery is off" : status.detail,
      );
    genericWasBusy = false;
    active = {
      id: deliveryId,
      epoch,
      hash,
      phase: "prepared",
      at: new Date().toISOString(),
    };
    saveReceipt(active);
    analyze();
    term.write("\x1b[200~" + text + "\x1b[201~");
    await new Promise((r) => setTimeout(r, 120));
    if (!automation || exitCode !== undefined) {
      active = {
        ...active,
        phase: "uncertain",
        error:
          "Delivery paused after paste, before submission; review the visible draft",
      };
      saveReceipt(active);
      active = undefined;
      analyze();
      return;
    }
    active = {
      ...active,
      phase: "submitted",
      submittedAt: new Date().toISOString(),
    };
    saveReceipt(active);
    term.write("\r");
    analyze();
  }
  wss.on("connection", (ws) => {
    ws.send(
      JSON.stringify({
        type: "replay",
        id,
        data: output,
        seq,
        state: exitCode === undefined ? "running" : "exited",
        exitCode,
        lastCwd,
        pid: term.pid,
        cli: status,
        latestReceipt: Object.values(receipts).at(-1),
      }),
    );
    ws.on("message", (raw) => {
      void (async () => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type === "automation") {
            automation = msg.enabled === true;
            analyze();
            ws.send(
              JSON.stringify({
                type: "automation.set",
                id,
                enabled: automation,
              }),
            );
          } else if (msg.type === "delivery.ack") {
            const r = receipts[msg.deliveryId];
            if (r?.phase === "completed" && !r.acknowledged) {
              r.acknowledged = true;
              const acked = Object.values(receipts).filter(
                (r) => r.acknowledged,
              );
              for (const old of acked.slice(0, -8)) old.result = undefined;
              for (const old of acked.slice(0, -1024)) delete receipts[old.id];
              atomicJSON(ledgerFile, receipts);
            }
          } else if (msg.type === "deliver") await deliver(ws, msg);
          else if (
            msg.type === "input" &&
            typeof msg.data === "string" &&
            msg.data.length < 65536 &&
            exitCode === undefined
          ) {
            if (isTerminalResponse(msg.data) && screen) return;
            if (automation || active?.phase === "prepared") {
              ws.send(
                JSON.stringify({
                  type: "input.denied",
                  id,
                  message: "Switch to Manual CLI to type here",
                }),
              );
              return;
            }
            term.write(msg.data);
          } else if (
            msg.type === "resize" &&
            Number.isFinite(msg.cols) &&
            Number.isFinite(msg.rows) &&
            exitCode === undefined
          ) {
            const cols = Math.max(2, Math.min(500, msg.cols)),
              rows = Math.max(1, Math.min(300, msg.rows));
            term.resize(cols, rows);
            screen?.resize(cols, rows);
          } else if (msg.type === "stop") {
            term.kill();
            setTimeout(() => process.exit(), 200);
          }
        } catch (e: any) {
          ws.send(
            JSON.stringify({
              type: "delivery.rejected",
              id,
              deliveryId: (() => {
                try {
                  return JSON.parse(raw.toString()).deliveryId;
                } catch {
                  return undefined;
                }
              })(),
              error: e.message,
            }),
          );
        }
      })();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  atomicJSON(file, {
    ...config,
    port: (server.address() as any).port,
    pid: process.pid,
    childPid: term.pid,
    state: "running",
    lastCwd,
    epoch,
  });
  setInterval(() => {
    if (dirty) saveOutput();
  }, 350);
  if (screen) setInterval(analyze, 150);
}
