import type { Group, Layout, Tab } from "./types";
export const uid = () => crypto.randomUUID();
export const group = (tabs: Tab[] = []): Group => ({
  id: uid(),
  type: "group",
  tabs,
  active: tabs[0]?.id || "",
});
export function groups(node: Layout): Group[] {
  return node.type === "group" ? [node] : node.children.flatMap(groups);
}
export function updateGroup(
  node: Layout,
  id: string,
  fn: (g: Group) => Layout,
): Layout {
  return node.type === "group"
    ? node.id === id
      ? fn(node)
      : node
    : {
        ...node,
        children: node.children.map((n) => updateGroup(n, id, fn)) as [
          Layout,
          Layout,
        ],
      };
}
export function updateRatio(node: Layout, id: string, ratio: number): Layout {
  return node.type === "group"
    ? node
    : {
        ...node,
        ratio:
          node.id === id ? Math.max(0.15, Math.min(0.85, ratio)) : node.ratio,
        children: node.children.map((n) => updateRatio(n, id, ratio)) as [
          Layout,
          Layout,
        ],
      };
}
export function removeGroup(node: Layout, id: string): Layout {
  if (node.type === "group") return node;
  if (node.children.some((c) => c.id === id))
    return node.children.find((c) => c.id !== id)!;
  return {
    ...node,
    children: node.children.map((c) => removeGroup(c, id)) as [Layout, Layout],
  };
}
export function moveTab(
  node: Layout,
  tabId: string,
  dest: string,
  index?: number,
): Layout {
  const from = groups(node).find((g) => g.tabs.some((t) => t.id === tabId));
  const to = groups(node).find((g) => g.id === dest);
  const tab = from?.tabs.find((t) => t.id === tabId);
  if (!from || !to || !tab) return node;
  let next = updateGroup(node, from.id, (g) => {
    const tabs = g.tabs.filter((t) => t.id !== tabId);
    return {
      ...g,
      tabs,
      active: g.active === tabId ? tabs[0]?.id || "" : g.active,
    };
  });
  return updateGroup(next, dest, (g) => {
    const tabs = [...g.tabs];
    tabs.splice(index === undefined ? tabs.length : index, 0, tab);
    return { ...g, tabs, active: tabId };
  });
}

export type Arrangement =
  { kind: "grid"; rows: number; columns: number } | { kind: "main-stack" };
export const layoutPresets: {
  id: string;
  name: string;
  description: string;
  arrangement: Arrangement;
}[] = [
  {
    id: "single",
    name: "Single pane",
    description: "All tabs in one place",
    arrangement: { kind: "grid", rows: 1, columns: 1 },
  },
  {
    id: "columns",
    name: "Two columns",
    description: "Two views side by side",
    arrangement: { kind: "grid", rows: 1, columns: 2 },
  },
  {
    id: "rows",
    name: "Two rows",
    description: "Two views stacked",
    arrangement: { kind: "grid", rows: 2, columns: 1 },
  },
  {
    id: "three-columns",
    name: "Three columns",
    description: "A wide workspace",
    arrangement: { kind: "grid", rows: 1, columns: 3 },
  },
  {
    id: "main-stack",
    name: "Main + stack",
    description: "A main view with two companions",
    arrangement: { kind: "main-stack" },
  },
  {
    id: "four",
    name: "2 × 2 grid",
    description: "Four independently tabbed panes",
    arrangement: { kind: "grid", rows: 2, columns: 2 },
  },
  {
    id: "six",
    name: "3 × 2 grid",
    description: "Six independently tabbed panes",
    arrangement: { kind: "grid", rows: 2, columns: 3 },
  },
];

// Rearrangement only moves views. Sessions, processes, and graph endpoints keep their identities.
export function arrangeLayout(
  current: Layout,
  arrangement: Arrangement,
): Layout {
  if (
    arrangement.kind === "grid" &&
    (!Number.isInteger(arrangement.rows) ||
      !Number.isInteger(arrangement.columns) ||
      arrangement.rows < 1 ||
      arrangement.columns < 1 ||
      arrangement.rows > 4 ||
      arrangement.columns > 4)
  )
    throw new Error("Choose between one and four rows and columns");
  const count =
    arrangement.kind === "main-stack"
      ? 3
      : arrangement.rows * arrangement.columns;
  const existing = groups(current);
  const panes = Array.from({ length: count }, (_, i) =>
    existing[i] ? { ...existing[i], tabs: [...existing[i].tabs] } : group(),
  );
  // Reducing the number of panes merges their tabs instead of dropping any views.
  for (const pane of existing.slice(count)) {
    const dest = panes[count - 1];
    dest.tabs.push(...pane.tabs);
    if (!dest.active) dest.active = pane.active;
  }
  function combine(nodes: Layout[], direction: "row" | "column"): Layout {
    if (nodes.length === 1) return nodes[0];
    const middle = Math.ceil(nodes.length / 2);
    return {
      id: uid(),
      type: "split",
      direction,
      ratio: middle / nodes.length,
      children: [
        combine(nodes.slice(0, middle), direction),
        combine(nodes.slice(middle), direction),
      ],
    };
  }
  if (arrangement.kind === "main-stack")
    return {
      id: uid(),
      type: "split",
      direction: "row",
      ratio: 0.65,
      children: [panes[0], combine(panes.slice(1), "column")],
    };
  const rows = Array.from({ length: arrangement.rows }, (_, r) =>
    combine(
      panes.slice(r * arrangement.columns, (r + 1) * arrangement.columns),
      "row",
    ),
  );
  return combine(rows, "column");
}

export function restoreLayout(saved: Layout, current: Layout): Layout {
  const restored = structuredClone(saved);
  const known = new Set(
    groups(restored).flatMap((p) => p.tabs.map((t) => t.id)),
  );
  const extra = groups(current)
    .flatMap((p) => p.tabs)
    .filter((t) => !known.has(t.id));
  const first = groups(restored)[0];
  first.tabs.push(...extra);
  if (!first.active) first.active = first.tabs[0]?.id || "";
  return restored;
}
