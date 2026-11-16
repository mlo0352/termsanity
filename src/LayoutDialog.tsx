import { useEffect, useRef, useState } from "react";
import { Columns2, LayoutGrid, Plus, Save, Trash2, X } from "lucide-react";
import type { Layout, SavedLayout } from "./types";
import {
  arrangeLayout,
  group,
  groups,
  layoutPresets,
  type Arrangement,
} from "./layout";
import { rpc } from "./api";

export function LayoutPreview({ node }: { node: Layout }) {
  if (node.type === "group") return <div className="layout-preview-pane" />;
  return (
    <div className={"layout-preview-split " + node.direction}>
      <div style={{ flex: node.ratio }}>
        <LayoutPreview node={node.children[0]} />
      </div>
      <div style={{ flex: 1 - node.ratio }}>
        <LayoutPreview node={node.children[1]} />
      </div>
    </div>
  );
}

export default function LayoutDialog({
  current,
  projectId,
  savedLayouts,
  onArrange,
  onRestore,
  onClose,
  refresh,
  notify,
}: {
  current: Layout;
  projectId: string;
  savedLayouts: SavedLayout[];
  onArrange: (a: Arrangement) => void;
  onRestore: (layout: Layout) => void;
  onClose: () => void;
  refresh: () => Promise<void>;
  notify: (message: string) => void;
}) {
  const [rows, setRows] = useState(2),
    [columns, setColumns] = useState(3),
    [name, setName] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const panes = groups(current),
    tabs = panes.reduce((total, p) => total + p.tabs.length, 0);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => previous?.focus();
  }, []);
  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e: any) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  }
  function apply(a: Arrangement) {
    onArrange(a);
    onClose();
  }
  const valid =
    Number.isInteger(rows) &&
    Number.isInteger(columns) &&
    rows >= 1 &&
    columns >= 1 &&
    rows <= 4 &&
    columns <= 4;
  return (
    <div
      className="modal-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        className="dialog wide layout-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="layout-dialog-title"
        onKeyDown={(e) => {
          if (e.key !== "Tab") return;
          const items = [
            ...e.currentTarget.querySelectorAll<HTMLElement>(
              "button:not(:disabled),input:not(:disabled)",
            ),
          ];
          if (e.shiftKey && document.activeElement === items[0]) {
            e.preventDefault();
            items.at(-1)?.focus();
          } else if (!e.shiftKey && document.activeElement === items.at(-1)) {
            e.preventDefault();
            items[0]?.focus();
          }
        }}
      >
        <div className="dialog-header">
          <h2 id="layout-dialog-title">
            <LayoutGrid size={16} />
            Arrange workspace
          </h2>
          <button aria-label="Close layout dialog" onClick={onClose}>
            <X size={17} />
          </button>
        </div>
        <div className="dialog-body">
          <p className="dialog-intro">
            {panes.length} pane{panes.length === 1 ? "" : "s"} · {tabs} tab
            {tabs === 1 ? "" : "s"}. Every pane has its own tabs. Choose a
            starting shape, then split and resize any pane independently.
          </p>
          <div className="layout-presets">
            {layoutPresets.map((p) => (
              <button
                key={p.id}
                className="layout-preset"
                aria-label={p.name}
                onClick={() => apply(p.arrangement)}
              >
                <div className="layout-thumbnail" aria-hidden="true">
                  <LayoutPreview node={arrangeLayout(group(), p.arrangement)} />
                </div>
                <strong>{p.name}</strong>
                <small>{p.description}</small>
              </button>
            ))}
          </div>
          <div className="custom-layout">
            <div>
              <strong>Custom grid</strong>
              <small>A starting point for more complex layouts</small>
            </div>
            <label>
              Rows
              <input
                aria-label="Grid rows"
                type="number"
                min={1}
                max={4}
                value={Number.isNaN(rows) ? "" : rows}
                onChange={(e) => setRows(e.target.valueAsNumber)}
              />
            </label>
            <span>×</span>
            <label>
              Columns
              <input
                aria-label="Grid columns"
                type="number"
                min={1}
                max={4}
                value={Number.isNaN(columns) ? "" : columns}
                onChange={(e) => setColumns(e.target.valueAsNumber)}
              />
            </label>
            <button
              disabled={!valid}
              className="primary small"
              onClick={() => apply({ kind: "grid", rows, columns })}
            >
              Apply grid
            </button>
          </div>
          <div className="layout-preserve">
            <Columns2 size={14} />
            <span>
              Open tabs are kept when you rearrange. Fewer panes merge their
              tabs; extra panes start empty. You choose what goes into each one.
            </span>
          </div>
          <div className="saved-layouts">
            <h3>Your saved layouts</h3>
            <div className="save-layout-row">
              <input
                aria-label="Layout name"
                maxLength={80}
                placeholder="Name this arrangement…"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <button
                disabled={busy || !name.trim()}
                onClick={() =>
                  void act(async () => {
                    const existing = savedLayouts.find(
                      (s) => s.name.toLowerCase() === name.trim().toLowerCase(),
                    );
                    await rpc("layout-template.save", {
                      id: existing?.id,
                      projectId,
                      name: name.trim(),
                      layout: current,
                    });
                    await refresh();
                    setName("");
                    notify("Layout saved");
                  })
                }
              >
                <Save size={14} />
                Save layout
              </button>
            </div>
            {savedLayouts.length ? (
              <div className="saved-layout-list">
                {savedLayouts.map((saved) => (
                  <div key={saved.id}>
                    <div className="saved-layout-thumbnail" aria-hidden="true">
                      <LayoutPreview node={saved.layout} />
                    </div>
                    <div>
                      <strong>{saved.name}</strong>
                      <small>
                        {groups(saved.layout).length} panes ·{" "}
                        {new Date(saved.updatedAt).toLocaleDateString()}
                      </small>
                    </div>
                    <button
                      disabled={busy}
                      onClick={() => {
                        onRestore(saved.layout);
                        onClose();
                      }}
                    >
                      Restore
                    </button>
                    <button
                      disabled={busy}
                      title={"Delete " + saved.name}
                      aria-label={"Delete saved layout " + saved.name}
                      onClick={() =>
                        void act(async () => {
                          await rpc("layout-template.delete", { id: saved.id });
                          await refresh();
                        })
                      }
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="saved-layout-empty">
                Save any arrangement to reuse it in this project. Restoring also
                keeps tabs opened since you saved.
              </p>
            )}
          </div>
          {error && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}
        </div>
        <div className="dialog-footer">
          <span className="layout-footer-hint">
            Use pane split buttons for any mixed or nested arrangement.
          </span>
          <span className="spacer" />
          <button onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
