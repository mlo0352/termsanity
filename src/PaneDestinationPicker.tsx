import { useState } from "react";
import { Check, LayoutGrid, List, Plus } from "lucide-react";
import type { Group, Layout } from "./types";
import { groups } from "./layout";

const preference = "termsanity.move-pane-view";

export default function PaneDestinationPicker({
  layout,
  selected,
  current,
  onSelect,
}: {
  layout: Layout;
  selected: string;
  current?: string;
  onSelect: (id: string) => void;
}) {
  const [view, setView] = useState<"list" | "layout">(() => {
    try {
      return localStorage.getItem(preference) === "layout" ? "layout" : "list";
    } catch {
      return "list";
    }
  });
  const panes = groups(layout);
  function changeView(value: typeof view) {
    setView(value);
    try {
      localStorage.setItem(preference, value);
    } catch {}
  }
  function description(pane: Group) {
    const active =
      pane.tabs.find((tab) => tab.id === pane.active) || pane.tabs[0];
    return {
      title: active?.title || "Empty pane",
      count: `${pane.tabs.length} tab${pane.tabs.length === 1 ? "" : "s"}`,
      number: panes.findIndex((p) => p.id === pane.id) + 1,
    };
  }
  function render(node: Layout): React.ReactNode {
    if (node.type === "split")
      return (
        <div className={"pane-destination-split " + node.direction}>
          <div style={{ flex: `${node.ratio} 1 0` }}>
            {render(node.children[0])}
          </div>
          <div style={{ flex: `${1 - node.ratio} 1 0` }}>
            {render(node.children[1])}
          </div>
        </div>
      );
    const { title, count, number } = description(node);
    const label = `Pane ${number}: ${title}, ${count}${current === node.id ? ", current pane" : ""}`;
    return (
      <button
        type="button"
        className="pane-destination-tile"
        data-pane-id={node.id}
        aria-label={label}
        aria-pressed={selected === node.id}
        title={[label, ...node.tabs.map((tab) => tab.title)].join("\n")}
        onClick={() => onSelect(node.id)}
      >
        <span className="pane-destination-tile-heading">
          <strong>Pane {number}</strong>
          {selected === node.id && <Check size={13} aria-hidden="true" />}
        </span>
        <span className="pane-destination-title">{title}</span>
        <small>
          {count}
          {current === node.id ? " · Current" : ""}
        </small>
      </button>
    );
  }
  const chosen = panes.find((pane) => pane.id === selected);
  return (
    <div className="pane-destination-picker">
      <div className="pane-destination-heading">
        <span>Destination pane</span>
        <div
          className="pane-destination-view"
          role="group"
          aria-label="Pane selector view"
        >
          <button
            type="button"
            aria-pressed={view === "list"}
            onClick={() => changeView("list")}
          >
            <List size={13} />
            List
          </button>
          <button
            type="button"
            aria-pressed={view === "layout"}
            onClick={() => changeView("layout")}
          >
            <LayoutGrid size={13} />
            Layout
          </button>
        </div>
      </div>
      {view === "list" ? (
        <select
          aria-label="Pane there"
          value={selected}
          onChange={(e) => onSelect(e.target.value)}
        >
          {panes.map((pane) => {
            const { title, count, number } = description(pane);
            return (
              <option key={pane.id} value={pane.id}>
                Pane {number} · {title} · {count}
                {current === pane.id ? " (current)" : ""}
              </option>
            );
          })}
          <option value="">New pane…</option>
        </select>
      ) : (
        <>
          <div
            className="pane-destination-map"
            role="group"
            aria-label="Destination pane layout"
          >
            {render(layout)}
          </div>
          <div className="pane-destination-footer">
            <span aria-live="polite">
              {chosen
                ? `Pane ${description(chosen).number} · ${description(chosen).title}`
                : "A new pane will be added"}
            </span>
            <button
              type="button"
              aria-pressed={!selected}
              onClick={() => onSelect("")}
            >
              <Plus size={13} />
              New pane…
            </button>
          </div>
        </>
      )}
    </div>
  );
}
