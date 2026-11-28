import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir, writeFile, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { toolingService, until } from "./tooling-helper.mjs";
await build({
  entryPoints: ["service/lsp.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: ".test-data/navigation-api.mjs",
});
const { LspService } = await import(
  pathToFileURL(resolve(".test-data/navigation-api.mjs"))
);
test(
  "real TypeScript navigation, empty saves, asset-heavy scans, saved files after the cap and root boundaries",
  { timeout: 60000 },
  async (t) => {
    const s = await toolingService(t, "navigation"),
      root = join(s.dir, "project");
    await mkdir(root);
    for (let i = 0; i < 130; i++)
      await writeFile(join(root, `000-${i}.txt`), "asset");
    await writeFile(
      join(root, "a.ts"),
      "export function greet(name: string) { return 'Hello '+name; }\n",
    );
    const body =
      "import { greet } from './a';\nexport const result = greet('Ian');\nconst n: number = 'bad';\n";
    await writeFile(join(root, "b.ts"), body);
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { strict: true, module: "commonjs", target: "es2020" },
      }),
    );
    const lsp = new LspService({ appRoots: () => [process.cwd()] });
    t.after(() => lsp.dispose());
    await until(() => {
      const d = lsp.diagnostics("p", root);
      return d.totals.error && d.status.state === "ready" && d;
    });
    const pos = { line: 2, column: body.split("\n")[1].indexOf("greet") + 1 };
    const def = await lsp.navigation(
      "p",
      root,
      "definition",
      "b.ts",
      pos.line,
      pos.column,
    );
    assert.ok(
      def.locations.some((l) => l.path === join(root, "a.ts") && l.line === 1),
    );
    const refs = await lsp.navigation("p", root, "references", "a.ts", 1, 17);
    assert.ok(refs.locations.some((l) => l.path === join(root, "b.ts")));
    const hover = await lsp.navigation(
      "p",
      root,
      "hover",
      "b.ts",
      pos.line,
      pos.column,
    );
    assert.match(hover.hover.text, /greet.*name: string/s);
    const symbols = await lsp.navigation("p", root, "symbols", "a.ts");
    const greet = symbols.symbols.find((v) => v.name === "greet");
    assert.ok(greet);
    assert.equal(greet.column, 17);
    assert.match(
      (
        await lsp.navigation(
          "p",
          root,
          "hover",
          "a.ts",
          greet.line,
          greet.column,
        )
      ).hover.text,
      /greet/,
    );
    await writeFile(join(root, "b.ts"), "");
    await until(() => lsp.diagnostics("p", root).totals.error === 0);
    await assert.rejects(
      lsp.navigation("p", root, "symbols", "../outside.ts"),
      /inside this project/,
    );
    const project = await s.rpc("project.create", { name: "Navigation", root }),
      session = await s.rpc("session.create", {
        projectId: project.id,
        title: "Navigation agent",
        provider: "generic",
        executable: process.execPath,
        cwd: root,
        args: [],
      }),
      token = (await s.rpc("agent.token", { id: session.agentId })).token;
    const result = await s.mcp(token, "definition", {
      project_id: project.id,
      path: "a.ts",
      line: 1,
      column: 17,
    });
    assert.ok(result.locations.some((v) => v.path === join(root, "a.ts")));
    assert.equal(
      (await s.mcp(token, "lsp_status", { project_id: project.id })).state,
      "ready",
    );
    const other = await s.rpc("project.create", { name: "Other", root: s.dir });
    await assert.rejects(
      s.mcp(token, "document_symbols", { project_id: other.id, path: "a.ts" }),
      /another project/,
    );
  },
);
test("LSP framing survives fragmented headers and returns navigation using standard LSP", async (t) => {
  const s = await toolingService(t, "fragmented-lsp"),
    root = join(s.dir, "project");
  await mkdir(root);
  await writeFile(join(root, "file.py"), "x = 1\n");
  const lsp = new LspService({
    detect: () => ({
      missing: [],
      servers: [
        {
          language: "python",
          label: "Fixture",
          protocol: "lsp",
          file: process.execPath,
          args: [resolve("tests/fixtures/lsp-server.mjs"), "--fragment"],
          extensions: [".py"],
          origin: "fixture",
        },
      ],
    }),
  });
  t.after(() => lsp.dispose());
  await until(() => lsp.diagnostics("p", root).totals.error > 0);
  const symbols = await lsp.navigation("p", root, "symbols", "file.py");
  assert.equal(symbols.symbols[0].name, "fixtureSymbol");
  assert.match(
    (await lsp.navigation("p", root, "hover", "file.py", 1, 1)).hover.text,
    /fixture hover/,
  );
  assert.equal(
    (await lsp.navigation("p", root, "definition", "file.py", 1, 1))
      .locations[0].line,
    1,
  );
});
