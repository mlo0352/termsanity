import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { toolingService } from "./tooling-helper.mjs";
test("agent budgets are configurable and omitted project arguments remain scoped", async (t) => {
  const s = await toolingService(t, "budgets"),
    p = (await s.rpc("snapshot")).projects[0],
    a = await s.rpc("session.create", {
      projectId: p.id,
      title: "Budget agent",
      provider: "generic",
      executable: process.execPath,
      args: [],
      cwd: p.root,
    }),
    token = (await s.rpc("agent.token", { id: a.agentId })).token;
  await s.rpc("settings.update", { mcp: { burst: 2, perMinute: 1 } });
  const call = async () => {
    const r = await fetch(`http://127.0.0.1:${s.creds.port}/mcp`, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_agents", arguments: {} },
      }),
    });
    return r.json();
  };
  const first = await call();
  assert.ok(
    JSON.parse(first.result.content[0].text).every((v) => v.projectId === p.id),
  );
  assert.ok((await call()).result);
  assert.match((await call()).error.message, /Rate limited/);
  assert.match((await call()).error.message, /Rate limited/);
  assert.equal(
    (await s.rpc("snapshot")).events.filter((e) => e.type === "mcp.ratelimited")
      .length,
    1,
  );
  await assert.rejects(s.rpc("settings.update", { mcp: { burst: 0 } }));
});
test(
  "a shipped browser cannot fetch a sibling local file and its read text is capped in UTF-8 bytes",
  { timeout: 45000 },
  async (t) => {
    await build({
      entryPoints: ["service/browser.ts"],
      bundle: true,
      external:['ws'],
      platform: "node",
      format: "esm",
      outfile: ".test-data/browser-hardening-api.mjs",
    });
    const { BrowserHost, browserExecutable } = await import(
        pathToFileURL(resolve(".test-data/browser-hardening-api.mjs"))
      ),
      s = await toolingService(t, "file-browser"),
      profile = join(s.dir, "browsers", "fixture"),
      file = join(s.dir, "page.html"),
      secret = join(s.dir, "sibling.txt");
    await mkdir(profile, { recursive: true });
    await writeFile(file, "<body>" + "日".repeat(6000) + "</body>");
    await writeFile(secret, "fixture only");
    const saved = process.env.TERMSANITY_BROWSER_FILE_ACCESS;
    delete process.env.TERMSANITY_BROWSER_FILE_ACCESS;
    const host = new BrowserHost(
      {
        id: "fixture",
        projectId: "fixture",
        name: "Fixture",
        browser: browserExecutable("chrome") ? "chrome" : "edge",
        profileDir: profile,
        url: pathToFileURL(file).href,
        state: "stopped",
      },
      () => {},
      () => {},
    );
    t.after(async () => {
      await host.stop();
      if (saved === undefined)
        delete process.env.TERMSANITY_BROWSER_FILE_ACCESS;
      else process.env.TERMSANITY_BROWSER_FILE_ACCESS = saved;
    });
    await host.start();
    assert.equal(
      await host.evaluate(
        `fetch(${JSON.stringify(pathToFileURL(secret).href)}).then(r=>r.text()).then(()=>'read').catch(()=>'blocked')`,
      ),
      "blocked",
    );
    const result = await host.read();
    assert.ok(Buffer.byteLength(result.text, "utf8") <= 8192);
    assert.ok(!result.text.includes("\uFFFD"));
    assert.match(result.text, /untrusted page content/);
  },
);
