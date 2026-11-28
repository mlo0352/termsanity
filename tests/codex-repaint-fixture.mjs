import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Real Codex, synthetic transcript, private CODEX_HOME, loopback model only. */
export async function codexRepaintFixture(dir, count = 900) {
  const home = join(dir, "codex"),
    cwd = join(dir, "project");
  await mkdir(home, { recursive: true });
  await mkdir(cwd, { recursive: true });
  const history =
    Array.from(
      { length: count },
      (_, i) =>
        `RESIZE HISTORY ${i}: controlled local transcript for the rendering check.`,
    ).join("\n") + "\nFINAL RESIZE FIXTURE LINE";
  let requests = 0;
  const mock = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (!req.url?.includes("responses")) {
        res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
        return;
      }
      requests++;
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
      });
      const item = {
        id: "msg_resize_fixture",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: history, annotations: [] }],
      };
      const event = (value) =>
        res.write(`event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`);
      event({
        type: "response.created",
        response: {
          id: "resp_resize_fixture",
          status: "in_progress",
          output: [],
        },
      });
      event({
        type: "response.output_item.added",
        output_index: 0,
        item: { ...item, status: "in_progress", content: [] },
      });
      event({
        type: "response.content_part.added",
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        part: { type: "output_text", text: "", annotations: [] },
      });
      event({
        type: "response.output_text.delta",
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        delta: history,
      });
      event({
        type: "response.output_text.done",
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        text: history,
      });
      event({
        type: "response.content_part.done",
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        part: item.content[0],
      });
      event({ type: "response.output_item.done", output_index: 0, item });
      event({
        type: "response.completed",
        response: {
          id: "resp_resize_fixture",
          status: "completed",
          output: [item],
          usage: { input_tokens: 10, output_tokens: 1000, total_tokens: 1010 },
        },
      });
      res.end();
    });
  });
  await new Promise((r) => mock.listen(0, "127.0.0.1", r));
  await writeFile(
    join(home, "config.toml"),
    `model_provider="resize_test"\nmodel="local"\n[model_providers.resize_test]\nname="Local resize fixture"\nbase_url="http://127.0.0.1:${mock.address().port}/v1"\nwire_api="responses"\nrequires_openai_auth=false\nrequest_max_retries=0\n[projects.'${cwd}']\ntrust_level="trusted"\n`,
  );
  return {
    home,
    cwd,
    count,
    requests: () => requests,
    async close() {
      mock.closeAllConnections();
      await new Promise((r) => mock.close(r));
    },
  };
}

export async function samplePaint(page, historyLimit) {
  await page.evaluate((limit) => {
    window.__resizePaintSamples = [];
    const sample = () => {
      const held = document.querySelector(".terminal-resize-frame");
      const text =
        (held || document.querySelector(".xterm .xterm-screen"))?.textContent ||
        "";
      const indices = [...text.matchAll(/RESIZE HISTORY (\d+)/g)].map((m) =>
        Number(m[1]),
      );
      window.__resizePaintSamples.push({
        held: !!held,
        earlyHistory: indices.some((n) => n < limit - 100),
        lastLine: text.includes("FINAL RESIZE FIXTURE LINE"),
      });
      window.__resizePaintRaf = requestAnimationFrame(sample);
    };
    sample();
  }, historyLimit);
}
export async function finishPaintSample(page) {
  return page.evaluate(() => {
    cancelAnimationFrame(window.__resizePaintRaf);
    return window.__resizePaintSamples;
  });
}
