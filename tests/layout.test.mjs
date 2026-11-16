import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
await mkdir(".test-data", { recursive: true });
const file = resolve(".test-data/layout-test.mjs");
await build({
  entryPoints: ["src/layout.ts"],
  platform: "node",
  format: "esm",
  bundle: true,
  outfile: file,
});
const { group, groups, uid, arrangeLayout, layoutPresets, restoreLayout } =
  await import(pathToFileURL(file));
const tab = (name) => ({
  id: uid(),
  kind: "terminal",
  title: name,
  subjectId: uid(),
});
function valid(node) {
  const ids = new Set();
  function visit(n) {
    assert.ok(!ids.has(n.id));
    ids.add(n.id);
    if (n.type === "split") {
      assert.ok(n.ratio > 0 && n.ratio < 1);
      n.children.forEach(visit);
    } else {
      assert.ok(!n.tabs.length || n.tabs.some((t) => t.id === n.active));
      for (const t of n.tabs) {
        assert.ok(!ids.has(t.id));
        ids.add(t.id);
      }
    }
  }
  visit(node);
}
test("all arrangements preserve tab and terminal identities, with no starter content added", () => {
  const original = group(Array.from({ length: 8 }, (_, i) => tab("View " + i)));
  const before = structuredClone(original);
  for (const p of layoutPresets) {
    const next = arrangeLayout(original, p.arrangement);
    valid(next);
    assert.deepEqual(
      groups(next)
        .flatMap((g) => g.tabs)
        .sort((a, b) => a.id.localeCompare(b.id)),
      [...original.tabs].sort((a, b) => a.id.localeCompare(b.id)),
    );
  }
  assert.deepEqual(original, before);
});
test("custom grids and mixed splits can grow and collapse without losing views", () => {
  let layout = arrangeLayout(group([tab("Shell")]), {
    kind: "grid",
    rows: 3,
    columns: 4,
  });
  assert.equal(groups(layout).length, 12);
  for (const [index, p] of groups(layout).entries()) {
    p.tabs.push(tab("Extra " + index));
    if (!p.active) p.active = p.tabs[0].id;
  }
  const all = groups(layout).flatMap((g) => g.tabs);
  layout = arrangeLayout(layout, { kind: "main-stack" });
  assert.equal(groups(layout).length, 3);
  valid(layout);
  layout = arrangeLayout(layout, { kind: "grid", rows: 1, columns: 1 });
  assert.equal(groups(layout).length, 1);
  assert.deepEqual(
    groups(layout).flatMap((g) => g.tabs),
    all,
  );
  valid(layout);
});
test("restoring a named layout keeps tabs opened after it was saved", () => {
  const saved = arrangeLayout(group([tab("Original")]), {
    kind: "grid",
    rows: 1,
    columns: 2,
  });
  const current = arrangeLayout(saved, { kind: "grid", rows: 2, columns: 3 });
  const extra = tab("New session");
  groups(current)[5].tabs.push(extra);
  groups(current)[5].active = extra.id;
  const restored = restoreLayout(saved, current);
  assert.equal(groups(restored).length, 2);
  assert.ok(
    groups(restored)
      .flatMap((g) => g.tabs)
      .some((t) => t.id === extra.id),
  );
  assert.equal(groups(saved).flatMap((g) => g.tabs).length, 1);
  valid(restored);
});
test("invalid grid sizes are rejected before changing a layout", () => {
  const original = group([tab("Shell")]);
  for (const size of [0, -1, 1.5, 5, NaN])
    assert.throws(() =>
      arrangeLayout(original, { kind: "grid", rows: size, columns: 2 }),
    );
});
