import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { toolingService, until } from "./tooling-helper.mjs";
test(
  "MCP browser snapshot refs, wait, secrets, screenshots, console, uploads, downloads and host boundaries work end to end",
  { timeout: 90000 },
  async (t) => {
    const s = await toolingService(t, "browser-tools"),
      root = join(s.dir, "project"),
      outside = join(s.dir, "outside");
    await mkdir(root);
    await mkdir(outside);
    await writeFile(join(root, "upload.txt"), "project fixture");
    await writeFile(join(outside, "secret.txt"), "outside fixture");
    await symlink(outside, join(root, "junction"), "junction");
    const server = createServer((req, res) => {
      if (req.url === "/download") {
        res
          .writeHead(200, {
            "Content-Type": "text/plain",
            "Content-Disposition": 'attachment; filename="fixture.txt"',
          })
          .end("download fixture");
        return;
      }
      if (req.url === "/redirect") {
        res
          .writeHead(302, {
            Location: `http://localhost:${server.address().port}/`,
          })
          .end();
        return;
      }
      res.setHeader("Content-Type", "text/html");
      res.end(
        req.url === "/next"
          ? "<h1>Next page</h1>"
          : `<title>Tool fixture</title><h1>Fixture</h1><a id="next" href="/next">Next</a><button id="go" onclick="setTimeout(()=>document.querySelector('#out').textContent='Finished',200)">Run fixture</button><p id="out">Waiting</p><input id="text" aria-label="Notes"><input id="password" type="password"><input id="file" type="file" onchange="document.querySelector('#out').textContent=this.files.length+' upload: '+this.files[0].name"><a id="download" href="/download">Download</a><form><input id="cc" autocomplete="section-billing cc-number"><button id="pay">Confirm order</button><button id="cancel" type="button">Cancel</button></form><script>console.error('fixture console error')</script>`,
      );
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    t.after(() => new Promise((r) => server.close(r)));
    const url = `http://127.0.0.1:${server.address().port}`;
    const project = await s.rpc("project.create", {
        name: "Browser tools",
        root,
      }),
      session = await s.rpc("session.create", {
        projectId: project.id,
        title: "Fixture agent",
        provider: "generic",
        executable: process.execPath,
        cwd: root,
        args: [],
      });
    const token = (await s.rpc("agent.token", { id: session.agentId })).token;
    const browser = await s.rpc("browser.create", {
      projectId: project.id,
      url,
      agentic: true,
      agentId: session.agentId,
    });
    await until(async () => {
      const b = (await s.rpc("snapshot")).browsers.find(
        (b) => b.id === browser.id,
      );
      if (b.state === "error") throw new Error(b.error);
      return b.state === "running";
    });
    await s.rpc("browser.update", {
      id: browser.id,
      hosts: [`127.0.0.1:${server.address().port}`],
    });
    const call = (tool, args = {}) =>
      s.mcp(token, tool, {
        project_id: project.id,
        browser_id: browser.id,
        ...args,
      });
    await call("browser_wait_for", { selector: "#go" });
    const snapshot = await call("browser_snapshot");
    assert.match(snapshot.text, /untrusted page snapshot/);
    const ref = /\[([^\]]+)\] button "Run fixture"/.exec(snapshot.text)?.[1];
    assert.ok(ref, snapshot.text);
    await call("browser_click", { ref });
    await call("browser_wait_for", { text: "Finished" });
    await call("browser_type", {
      selector: "#text",
      text: "Unicode café 日本語",
    });
    await assert.rejects(
      call("browser_type", { selector: "#password", text: "do not enter" }),
      /password/,
    );
    await assert.rejects(
      call("browser_type", { selector: "#cc", text: "1234" }),
      /payment/,
    );
    await assert.rejects(
      call("browser_click", { selector: "#pay" }),
      /payment/,
    );
    await call("browser_click", { selector: "#cancel" });
    const shot = await call("browser_screenshot");
    assert.match(shot.path, /shots/);
    assert.equal(
      (await readFile(shot.path)).subarray(0, 2).toString("hex"),
      "ffd8",
    );
    assert.equal(
      (
        await s.rpc("browser.shot.read", { id: browser.id, shotId: shot.id })
      ).dataUrl.startsWith("data:image/jpeg;base64,"),
      true,
    );
    const output = await call("browser_console");
    assert.equal(output.untrusted, true);
    assert.ok(
      output.entries.some((e) => e.text.includes("fixture console error")),
    );
    assert.ok(output.entries.length <= 50);
    await call("browser_upload", { selector: "#file", paths: ["upload.txt"] });
    await call("browser_wait_for", { text: "1 upload: upload.txt" });
    await assert.rejects(
      call("browser_upload", {
        selector: "#file",
        paths: ["../outside/secret.txt"],
      }),
      /inside this project/,
    );
    await assert.rejects(
      call("browser_upload", {
        selector: "#file",
        paths: ["junction/secret.txt"],
      }),
      /inside this project/,
    );
    await call("browser_click", { selector: "#download" });
    const download = await until(async () =>
      (await s.rpc("browser.assets", { id: browser.id })).downloads.find(
        (d) => d.state === "completed",
      ),
    );
    assert.equal(download.name, "fixture.txt");
    assert.equal(await readFile(download.path, "utf8"), "download fixture");
    await call("browser_click", { selector: "#next" });
    await call("browser_wait_for", { text: "Next page" });
    await assert.rejects(
      call("browser_click", { ref }),
      /Stale|unknown browser ref/,
    );
    await assert.rejects(
      call("browser_wait_for", { text: "Never appears", timeout_ms: 200 }),
      /Timed out.*http/,
    );
    await assert.rejects(
      call("browser_navigate", { url: url.replace("127.0.0.1", "localhost") }),
      /localhost.*blocked/,
    );
    await assert.rejects(
      call("browser_navigate", { url: url + "/redirect" }),
      /localhost.*blocked/,
    );
    await s.rpc("browser.navigate", {
      id: browser.id,
      url: url.replace("127.0.0.1", "localhost"),
    });
    await assert.rejects(call("browser_read"), /localhost.*blocked/);
    await s.rpc("browser.navigate", { id: browser.id, url });
    await call("browser_wait_for", { selector: "#go" });
    const other = await s.rpc("project.create", {
      name: "Other",
      root: outside,
    });
    await s.rpc("browser.create", { projectId: other.id, url: "about:blank" });
    assert.ok(
      (await s.mcp(token, "browser_list", {})).every(
        (b) => b.projectId === project.id,
      ),
    );
    assert.ok(
      (await s.mcp(token, "test_list", {})).runs.every(
        (r) => r.projectId === project.id,
      ),
    );
    const events = (await s.rpc("snapshot")).events;
    assert.ok(
      events.some(
        (e) => e.type === "mcp.browser" && e.text.includes("browser_snapshot"),
      ),
    );
    await s.rpc("browser.shot.delete", { id: browser.id, shotId: shot.id });
    assert.equal(
      (await s.rpc("browser.assets", { id: browser.id })).shots.length,
      0,
    );
  },
);
