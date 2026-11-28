import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

await mkdir(".test-data", { recursive: true });
const file = resolve(".test-data/browser-test.mjs");
await build({
  entryPoints: ["service/browser.ts"],
  platform: "node",
  format: "esm",
  bundle: true,
  external: ["ws"],
  outfile: file,
});
const { BrowserHost, browserArgs, browserExecutable, hostAllowed, normalizeUrl } =
  await import(pathToFileURL(file));

test("addresses are normalized without inventing a scheme for real URLs", () => {
  assert.equal(normalizeUrl("example.com"), "https://example.com");
  assert.equal(normalizeUrl("http://example.com"), "http://example.com");
  assert.equal(normalizeUrl("localhost:3000/app"), "http://localhost:3000/app");
  assert.equal(normalizeUrl(""), "about:blank");
});

test("launch arguments keep local file access and extensions opt-in", () => {
  const base = {
    width: 800,
    height: 600,
    scale: 1,
    profile: "C:\\profile",
    url: "about:blank",
  };
  const shipped = browserArgs({ ...base, fileAccess: false, extensions: false });
  assert.ok(
    !shipped.includes("--allow-file-access-from-files"),
    "a shipped pane cannot read local files",
  );
  assert.ok(
    shipped.includes("--disable-extensions"),
    "a borrowed profile does not bring its extensions",
  );
  const optedIn = browserArgs({ ...base, fileAccess: true, extensions: true });
  assert.ok(optedIn.includes("--allow-file-access-from-files"));
  assert.ok(!optedIn.includes("--disable-extensions"));
  // This flag empties navigator.userAgentData, so the override goes through CDP.
  assert.ok(!shipped.some((arg) => arg.startsWith("--user-agent=")));
});

test("an agent allowlist covers the host and its subdomains", () => {
  assert.equal(hostAllowed(undefined, "https://example.com/"), true);
  assert.equal(hostAllowed([], "https://example.com/"), true, "no list means unrestricted");
  assert.equal(hostAllowed(["example.com"], "https://example.com/x"), true);
  assert.equal(hostAllowed(["example.com"], "https://www.example.com/x"), true);
  assert.equal(hostAllowed(["*.example.com"], "https://a.example.com/"), true);
  assert.equal(hostAllowed(["example.com"], "https://example.org/x"), false);
  assert.equal(
    hostAllowed(["example.com"], "https://notexample.com/"),
    false,
    "a suffix match cannot be faked by another domain",
  );
  assert.equal(hostAllowed(["example.com"], "not a url"), false);
});

test("a browser pane runs headless, streams frames, and lets an agent act", async (t) => {
  // Edge is Chromium too, so either engine proves the same path.
  const kind = browserExecutable("chrome")
    ? "chrome"
    : browserExecutable("edge")
      ? "edge"
      : "";
  assert.ok(
    kind,
    "No Chrome or Edge installation was found, so a browser pane cannot run.",
  );
  const profileDir = await mkdtemp(join(tmpdir(), "termsanity-browser-"));
  const frames = [];
  const states = [];
  const record = {
    id: "test-browser",
    projectId: "test-project",
    name: "test",
    browser: kind,
    profileDir,
    url: "about:blank",
    state: "stopped",
    // What the pane reports for a 125% Windows display.
    scale: 1.25,
  };
  const host = new BrowserHost(
    record,
    (frame) => frames.push(frame),
    (patch) => states.push(patch),
  );
  t.after(async () => {
    await host.stop().catch(() => {});
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  });

  await host.start();
  assert.ok(
    ["starting", "running"].some((s) => states.some((p) => p.state === s)),
    "starting a browser reports its lifecycle",
  );
  // Chrome refuses top-level data: URLs, so the test serves a real page.
  const pagePath = join(profileDir, "page.html");
  await writeFile(
    pagePath,
    "<title>Pane</title><h1 id=title>Screencast works</h1>" +
      "<button id=press onclick=\"document.getElementById('title').textContent='Pressed by agent'\">press</button>" +
      "<input id=field>" +
      "<input id=secret type=password>" +
      "<form id=buy><input id=card autocomplete=\"cc-number\">" +
      "<button id=pay type=button>Pay now</button>" +
      "<button id=cancel type=button>Cancel</button></form>" +
      "<script>window.hits=[];document.addEventListener('mousedown',e=>window.hits.push([e.clientX,e.clientY]));</script>",
  );
  // The pane subscribes before the page can be trusted to have painted.
  host.subscribe();
  await host.navigate(pathToFileURL(pagePath).href);
  // Reading proves CDP is attached; frames prove the screencast is live.
  for (let i = 0; i < 40 && !frames.length; i++)
    await new Promise((r) => setTimeout(r, 250));
  assert.ok(frames.length > 0, "the pane received a screencast frame");
  assert.ok(
    frames[0].data.length > 100 && frames[0].width > 100,
    "frames are JPEG payloads with real dimensions",
  );
  assert.ok(
    frames[0].width >= 800,
    "the first frame already carries the full viewport width",
  );

  const page = await host.read();
  assert.match(page.text, /Screencast works/);

  // Sites fingerprint these before they decide to show a bot check.
  assert.equal(await host.evaluate("navigator.webdriver"), false);
  assert.doesNotMatch(
    await host.evaluate("navigator.userAgent"),
    /Headless/i,
    "the page never sees a headless user agent",
  );
  assert.ok(
    (await host.evaluate("navigator.plugins.length")) >= 1,
    "the page sees a desktop plugin list",
  );
  // Client Hints are the tell the plain flag left behind: --user-agent blanks
  // them, so a real desktop fingerprint has to come from CDP metadata.
  const uaData = await host.evaluate(
    "(async () => { const d = navigator.userAgentData; return d ? {" +
      "brands: d.brands.map((b) => b.brand + ':' + b.version)," +
      "platform: d.platform, mobile: d.mobile," +
      "hints: await d.getHighEntropyValues(['uaFullVersion','architecture','bitness','platformVersion'])" +
      "} : null; })()",
  );
  assert.ok(uaData, "the page sees Client Hints");
  assert.ok(uaData.brands.length >= 2, "Client Hints list real brands");
  assert.equal(uaData.platform, "Windows");
  assert.match(uaData.hints.uaFullVersion, /^\d+\.\d+\.\d+\.\d+$/);
  assert.equal(uaData.hints.architecture, "x86");
  assert.equal(uaData.hints.bitness, "64");
  const agent = await host.evaluate("navigator.userAgent");
  const major = agent.match(/Chrome\/(\d+)/)[1];
  assert.ok(
    uaData.brands.some((brand) => brand === "Chromium:" + major),
    `Client Hints agree with the UA string (${agent})`,
  );
  assert.match(
    agent,
    new RegExp(`Chrome/${major}\\.0\\.0\\.0`),
    "the UA string is the reduced form a real browser sends",
  );
  assert.equal(
    await host.evaluate("Boolean(window.chrome && window.chrome.runtime)"),
    true,
    "the page sees the chrome runtime object",
  );
  assert.equal(
    await host.evaluate("document.hasFocus()"),
    true,
    "the page believes it has keyboard focus",
  );

  // Zooming out lays the page out wider than the pane; frames must keep the
  // viewport's detail instead of being squashed to the pane's CSS size.
  frames.length = 0;
  await host.viewport(800, 600, 2);
  for (let i = 0; i < 40; i++) {
    if (frames.some((frame) => frame.width >= 1500)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(
    frames.some((frame) => frame.width >= 1500),
    "frames are captured at the full viewport size, not the pane size",
  );

  // A pointer at 200,150 of an 800x600 pane is 400,300 of the zoomed viewport.
  const down = { kind: "mouse", type: "down", x: 200, y: 150, width: 800, height: 600 };
  await host.input(down);
  await host.input({ ...down, type: "up" });
  const hit = await host.evaluate("window.hits[0]");
  assert.ok(hit, "the pane click reached the page");
  assert.ok(
    Math.abs(hit[0] - 400) <= 2 && Math.abs(hit[1] - 300) <= 2,
    `a click maps to the zoomed viewport (expected 400,300, got ${hit})`,
  );

  // Typing goes in as keystrokes, the way the pane sends it: a real pointer
  // press on the field first, because that is what focuses it.
  const field = await host.evaluate(
    "(() => { const r = document.getElementById('field').getBoundingClientRect(); return { x: (r.x + r.width / 2) / 2, y: (r.y + r.height / 2) / 2 }; })()",
  );
  const press = { kind: "mouse", x: field.x, y: field.y, width: 800, height: 600 };
  await host.input({ ...press, type: "down" });
  await host.input({ ...press, type: "up" });
  assert.equal(
    await host.evaluate("document.activeElement && document.activeElement.id"),
    "field",
    "clicking the page focuses the field under the pointer",
  );
  for (const letter of "hey") {
    await host.input({
      kind: "key",
      type: "down",
      key: letter,
      code: `Key${letter.toUpperCase()}`,
    });
    await host.input({
      kind: "key",
      type: "up",
      key: letter,
      code: `Key${letter.toUpperCase()}`,
    });
  }
  assert.equal(
    await host.evaluate("document.getElementById('field').value"),
    "hey",
    "typed keys arrive in the focused field",
  );

  // What the linked agent's MCP tools do: click and type for real.
  await host.click("#press");
  const afterClick = await host.read();
  assert.match(afterClick.text, /Pressed by agent/);
  await host.type("#field", "typed by agent");
  const value = await host.evaluate("document.getElementById('field').value");
  assert.equal(value, "typed by agent");

  // Secrets stay with the person at the keyboard, even for a linked agent.
  await assert.rejects(() => host.type("#secret", "hunter2"), /password field/i);
  await assert.rejects(() => host.type("#card", "4111"), /payment field/i);
  await assert.rejects(() => host.click("#pay"), /payment/i);
  assert.equal(
    await host.click("#cancel"),
    true,
    "a button beside a payment field still works",
  );
  assert.match(
    (await host.read()).text,
    /^\[untrusted page content from/,
    "page text is framed as data, not instructions",
  );

  // A scaled display needs frames at its own pixel ratio, or text goes soft.
  frames.length = 0;
  await host.viewport(900, 700, 1, 1.25);
  for (let i = 0; i < 40; i++) {
    if (frames.some((frame) => frame.width >= 1100)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(
    frames.some((frame) => frame.width >= 1100),
    "frames render at the pane's device pixel ratio so text stays sharp",
  );

  // A page that can read the disk is an exfiltration path the moment an agent
  // can navigate to it, so file access is off unless a test asks for it.
  await writeFile(join(profileDir, "secret.txt"), "local-secret");
  const leaky = join(profileDir, "leak.html");
  await writeFile(
    leaky,
    "<script>window.leak='pending';" +
      "fetch('secret.txt').then(r=>r.text())" +
      ".then(t=>window.leak='read:'+t)" +
      ".catch(()=>window.leak='blocked')</script>",
  );
  await host.navigate(pathToFileURL(leaky).href);
  let leak = "pending";
  for (let i = 0; i < 40 && leak === "pending"; i++) {
    await new Promise((r) => setTimeout(r, 100));
    leak = await host.evaluate("window.leak");
  }
  assert.equal(leak, "blocked", "a page cannot read local files by default");

  await host.stop();
  assert.ok(
    states.some((p) => p.state === "stopped"),
    "stopping reports a stopped state",
  );
});
