import { useEffect, useRef, useState } from "react";
import { rpc } from "./api";
import type { Project, CodeSymbol, CodeLocation } from "./types";
export default function SymbolsPane({
  project,
  notify,
  handoff,
}: {
  project: Project;
  notify: (s: string) => void;
  handoff: (s: string, source: string) => void;
}) {
  const [path, setPath] = useState(""),
    [symbols, setSymbols] = useState<CodeSymbol[]>([]),
    [selected, setSelected] = useState<CodeSymbol>(),
    [locations, setLocations] = useState<CodeLocation[]>([]),
    [hover, setHover] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const current = useRef(project.id);
  current.current = project.id;
  useEffect(() => {
    setSymbols([]);
    setSelected(undefined);
    setLocations([]);
    setHover("");
    setError("");
    setPath("");
  }, [project.id]);
  async function run(
    action: "symbols" | "definition" | "references" | "hover",
  ) {
    const requested = project.id;
    setBusy(true);
    setError("");
    try {
      const r = await rpc("lsp.navigation", {
        projectId: requested,
        path,
        action,
        line: selected?.line || 1,
        column: selected?.column || 1,
      });
      if (current.current !== requested) return;
      if (action === "symbols") {
        setSymbols(r.symbols);
        setSelected(undefined);
        setLocations([]);
        setHover("");
      } else if (action === "hover") {
        setHover(r.hover?.text || "No type information at this position.");
        setLocations([]);
      } else {
        setLocations(r.locations);
        setHover(
          r.locations.length ? "" : "No locations found at this position.",
        );
      }
    } catch (e: any) {
      if (current.current === requested) setError(e.message);
    } finally {
      if (current.current === requested) setBusy(false);
    }
  }
  const copy = async (v: CodeLocation) => {
    await navigator.clipboard
      .writeText(`${v.path}:${v.line}:${v.column}`)
      .then(() => notify("Location copied"))
      .catch(() => notify(`${v.path}:${v.line}:${v.column}`));
  };
  const rows = (items: CodeSymbol[], depth = 0): React.ReactNode =>
    items.map((s, i) => (
      <div key={s.name + ":" + s.line + ":" + i}>
        <button
          className={"symbol-row " + (s === selected ? "selected" : "")}
          style={{ paddingLeft: 12 + depth * 14 }}
          onClick={() => {
            setSelected(s);
            setHover("");
            setLocations([]);
          }}
          onDoubleClick={() => void copy(s)}
        >
          <span>{s.name}</span>
          <small>
            {s.kind} · {s.line}:{s.column}
          </small>
        </button>
        {rows(s.children || [], depth + 1)}
      </div>
    ));
  return (
    <section className="symbols-pane">
      <form
        className="filter-bar"
        onSubmit={(e) => {
          e.preventDefault();
          void run("symbols");
        }}
      >
        <input
          aria-label="Symbol file path"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="File path, e.g. src/App.tsx"
        />
        <button disabled={!path || busy}>Load symbols</button>
      </form>
      {error && (
        <p role="alert" className="test-error">
          {error}
        </p>
      )}
      <div className="log-tools">
        <span>
          {selected
            ? `${selected.name} · ${selected.line}:${selected.column}`
            : "Select a symbol; double-click to copy its location."}
        </span>
        {selected && (
          <>
            {(["definition", "references", "hover"] as const).map((a) => (
              <button key={a} disabled={busy} onClick={() => void run(a)}>
                {a[0].toUpperCase() + a.slice(1)}
              </button>
            ))}
            <button onClick={() => void copy(selected)}>Copy location</button>
          </>
        )}
      </div>
      <div className="symbol-list">
        {rows(symbols)}
        {!symbols.length && !busy && (
          <div className="empty-small">
            Choose a project file to list its symbols.
          </div>
        )}
      </div>
      {hover && <pre className="symbol-hover">{hover}</pre>}
      {locations.length > 0 && (
        <div className="symbol-locations">
          {locations.map((v, i) => (
            <button key={i} onClick={() => void copy(v)}>
              {v.path}:{v.line}:{v.column}
            </button>
          ))}
        </div>
      )}
      {(hover || locations.length > 0) && (
        <button
          className="symbol-send"
          onClick={() =>
            handoff(
              [
                hover,
                ...locations.map((v) => `${v.path}:${v.line}:${v.column}`),
              ]
                .filter(Boolean)
                .join("\n"),
              "Code navigation",
            )
          }
        >
          Send to agent
        </button>
      )}
    </section>
  );
}
