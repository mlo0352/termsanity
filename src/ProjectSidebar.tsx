import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { takeTabDrag } from "./tab-pointer-drag";
import {
  ChevronRight,
  Copy,
  FolderOpen,
  MoreHorizontal,
  Network,
  NotebookPen,
  Plus,
  Settings,
  Terminal,
  Bot,
  Trash2,
} from "lucide-react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { rpc } from "./api";
import type { PaneKind, Project, Snapshot } from "./types";
import UtilityDialog from "./UtilityDialog";
import { projectTrail } from "./project-tree";

type Props = {
  data: Snapshot;
  selected: Project;
  select: (id: string) => void;
  create: (parentId?: string) => void;
  tool: (id: string, kind: PaneKind) => void;
  refresh: () => Promise<void>;
  notify: (text: string) => void;
  moveDrop: (from: string, tabId: string, to: string) => void;
};

export default function ProjectSidebar({
  data,
  selected,
  select,
  create,
  tool,
  refresh,
  notify,
  moveDrop,
}: Props) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      return new Set(
        JSON.parse(
          localStorage.getItem("termsanity.collapsed-projects") || "[]",
        ),
      );
    } catch {
      return new Set();
    }
  });
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(
    null,
  );
  const [dialog, setDialog] = useState<{ id: string; remove?: boolean } | null>(
    null,
  );
  const [name, setName] = useState(""),
    [parentId, setParentId] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [drop, setDrop] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);
  const target = data.projects.find((p) => p.id === menu?.id);
  const editing = data.projects.find((p) => p.id === dialog?.id);
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!menu || !el) return;
    const rect = el.getBoundingClientRect();
    el.style.left =
      Math.max(8, Math.min(menu.x, innerWidth - rect.width - 8)) + "px";
    el.style.top =
      Math.max(8, Math.min(menu.y, innerHeight - rect.height - 8)) + "px";
    el.querySelector<HTMLButtonElement>("button")?.focus();
  }, [menu]);
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (e.button !== 2 && !menuRef.current?.contains(e.target as Node))
        setMenu(null);
    };
    const context = (e: MouseEvent) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>(
        "[data-project-id]",
      );
      if (row) {
        e.preventDefault();
        e.stopPropagation();
        setMenu({ id: row.dataset.projectId!, x: e.clientX, y: e.clientY });
      } else if (menuRef.current?.contains(e.target as Node))
        e.preventDefault();
      else setMenu(null);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("contextmenu", context, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("contextmenu", context, true);
      document.removeEventListener("keydown", escape);
    };
  }, []);
  useEffect(() => {
    // Selecting a moved tab reveals its ancestors even if previously folded.
    let p = data.projects.find((p) => p.id === selected.id);
    const parents: string[] = [],
      seen = new Set<string>();
    while (p?.parentId && !seen.has(p.id)) {
      seen.add(p.id);
      parents.push(p.parentId);
      p = data.projects.find((x) => x.id === p!.parentId);
    }
    setCollapsed((old) => {
      const next = new Set(old);
      parents.forEach((id) => next.delete(id));
      return next;
    });
  }, [selected.id, data.projects.map((p) => p.parentId).join(",")]);
  const toggle = (id: string) =>
    setCollapsed((old) => {
      const next = new Set(old);
      next.has(id) ? next.delete(id) : next.add(id);
      localStorage.setItem(
        "termsanity.collapsed-projects",
        JSON.stringify([...next]),
      );
      return next;
    });
  function details(p: Project, remove = false) {
    setMenu(null);
    setDialog({ id: p.id, remove });
    setName(p.name);
    setParentId(p.parentId || "");
    setError("");
  }
  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const row = (
    p: Project,
    depth = 0,
    trail = new Set<string>(),
  ): React.ReactNode => {
    if (trail.has(p.id)) return null;
    const children = data.projects.filter(
      (c) => c.parentId === p.id && !c.scratch,
    );
    const next = new Set(trail).add(p.id);
    const sessionCount = data.sessions.filter(
      (s) => s.projectId === p.id,
    ).length;
    return (
      <div key={p.id}>
        <div
          className={`project-row ${p.id === selected.id ? "active" : ""} ${drop === p.id ? "drop-target" : ""}`}
          data-project-id={p.id}
          onPointerUp={(e) => {
            const tab = takeTabDrag();
            if (tab) {
              e.stopPropagation();
              moveDrop(tab.projectId, tab.tabId, p.id);
            }
          }}
          style={{ paddingLeft: depth * 14 }}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("application/termsanity-tab")) {
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              setDrop(p.id);
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrop("");
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDrop("");
            try {
              const tab = JSON.parse(
                e.dataTransfer.getData("application/termsanity-tab"),
              );
              if (tab.projectId && tab.tabId)
                moveDrop(tab.projectId, tab.tabId, p.id);
            } catch {}
          }}
        >
          {children.length > 0 ? (
            <button
              className="project-expander"
              aria-label={`${collapsed.has(p.id) ? "Expand" : "Collapse"} ${p.name}`}
              aria-expanded={!collapsed.has(p.id)}
              onClick={() => toggle(p.id)}
            >
              <ChevronRight
                size={12}
                className={collapsed.has(p.id) ? "" : "expanded"}
              />
            </button>
          ) : (
            <span className="project-indent" />
          )}
          <button
            className="project-select"
            title={
              p.scratch
                ? "Scratchpad — tabs, splits and saved work without choosing a project"
                : projectTrail(data.projects, p.id)
            }
            aria-current={p.id === selected.id ? "page" : undefined}
            onClick={() => select(p.id)}
            onKeyDown={(e) => {
              if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
                e.preventDefault();
                const r = e.currentTarget.getBoundingClientRect();
                setMenu({ id: p.id, x: r.left, y: r.bottom });
              }
            }}
          >
            {p.scratch ? <NotebookPen size={15} /> : <FolderOpen size={15} />}
            <span>{p.name}</span>
            {sessionCount > 0 && <small>{sessionCount}</small>}
          </button>
          <button
            className="project-actions"
            aria-label={`Actions for ${p.name}`}
            title="Project actions"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ id: p.id, x: r.left, y: r.bottom });
            }}
          >
            <MoreHorizontal size={14} />
          </button>
        </div>
        {!collapsed.has(p.id) && children.map((c) => row(c, depth + 1, next))}
      </div>
    );
  };
  return (
    <>
      <div className="scratch-home">
        {data.projects.filter((p) => p.scratch).map((p) => row(p))}
      </div>
      <div className="sidebar-heading">
        PROJECTS
        <button
          title="New project"
          aria-label="New project"
          onClick={() => create()}
        >
          <Plus size={14} />
        </button>
      </div>
      <div className="project-tree" aria-label="Projects">
        {data.projects
          .filter(
            (p) =>
              !p.scratch &&
              (!p.parentId || !data.projects.some((x) => x.id === p.parentId)),
          )
          .map((p) => row(p))}
        {!data.projects.some((p) => !p.scratch) && (
          <button className="project-empty" onClick={() => create()}>
            <Plus size={12} />
            Add a project when you're ready
          </button>
        )}
      </div>
      {!selected.scratch && (
        <div className="project-folder">
          <FolderOpen size={12} />
          <span title={selected.root}>
            {selected.root.replace(/^(\\\\\?\\)/, "")}
          </span>
          <button
            className="project-details"
            aria-label="Project details"
            title={`Edit ${selected.name} details`}
            onClick={() => details(selected)}
          >
            Details
          </button>
        </div>
      )}
      {menu &&
        target &&
        createPortal(
          <div
            ref={menuRef}
            className="dropdown context-menu project-context"
            role="menu"
            aria-label={`${target.name} actions`}
            style={{ left: menu.x, top: menu.y }}
            onKeyDown={(e) => {
              if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
              e.preventDefault();
              const items = [
                ...e.currentTarget.querySelectorAll<HTMLButtonElement>(
                  "button:not(:disabled)",
                ),
              ];
              const i = items.indexOf(
                document.activeElement as HTMLButtonElement,
              );
              items[
                (i + (e.key === "ArrowDown" ? 1 : items.length - 1)) %
                  items.length
              ]?.focus();
            }}
          >
            <div className="menu-label">{target.name}</div>
            <button
              role="menuitem"
              onClick={() => {
                setMenu(null);
                tool(target.id, "terminal");
              }}
            >
              <Terminal size={13} />
              New terminal
            </button>
            <button
              role="menuitem"
              onClick={() => {
                setMenu(null);
                tool(target.id, "agent");
              }}
            >
              <Bot size={13} />
              New agent
            </button>
            <button
              role="menuitem"
              onClick={() => {
                setMenu(null);
                tool(target.id, "graph");
              }}
            >
              <Network size={13} />
              Connections
            </button>
            {!target.scratch && (
              <>
                <div className="menu-label">PROJECT</div>
                <button
                  role="menuitem"
                  onClick={() => {
                    setMenu(null);
                    create(target.id);
                  }}
                >
                  <Plus size={13} />
                  Add sub-project…
                </button>
                <button role="menuitem" onClick={() => details(target)}>
                  <Settings size={13} />
                  Project details…
                </button>
                <button
                  role="menuitem"
                  onClick={() => {
                    setMenu(null);
                    void rpc<Project>("project.duplicate", { id: target.id })
                      .then(async (p) => {
                        await refresh();
                        select(p.id);
                      })
                      .catch((e) => notify(e.message));
                  }}
                >
                  <Copy size={13} />
                  Duplicate project
                </button>
                <button
                  role="menuitem"
                  className="danger"
                  onClick={() => details(target, true)}
                >
                  <Trash2 size={13} />
                  Delete project…
                </button>
              </>
            )}
          </div>,
          document.body,
        )}
      {dialog && editing && (
        <UtilityDialog
          title={dialog.remove ? `Delete ${editing.name}?` : "Project details"}
          close={() => {
            if (!busy) setDialog(null);
          }}
        >
          {dialog.remove ? (
            <>
              <p className="dialog-intro">
                Remove this project and its TermSanity tabs, tasks and saved
                input. Its running terminals will stop.
              </p>
              <p className="setup-privacy">
                Files on disk and the providers' conversation history are kept.
                Sub-projects stay available outside this project.
              </p>
            </>
          ) : (
            <>
              <label className="field">
                Project name
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={80}
                />
              </label>
              <label className="field">
                Folder
                <div className="path-field">
                  <input readOnly value={editing.root} />
                  <button
                    aria-label="Copy project folder"
                    onClick={() =>
                      void navigator.clipboard
                        .writeText(editing.root)
                        .then(() => notify("Folder copied"))
                        .catch((e) => setError(e.message))
                    }
                  >
                    <Copy size={15} />
                  </button>
                  {isTauri() && (
                    <button
                      aria-label="Open project folder"
                      onClick={() =>
                        void invoke("reveal_path", {
                          path: editing.root,
                        }).catch((e) => setError(String(e)))
                      }
                    >
                      <FolderOpen size={15} />
                    </button>
                  )}
                </div>
              </label>
              <label className="field">
                Parent project
                <select
                  value={parentId}
                  onChange={(e) => setParentId(e.target.value)}
                >
                  <option value="">None — top level</option>
                  {data.projects
                    .filter((p) => !p.scratch && p.id !== editing.id)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {projectTrail(data.projects, p.id)}
                      </option>
                    ))}
                </select>
              </label>
              <p className="setup-privacy">
                Parent and sub-project agents can exchange messages and tasks
                through explicit Connections. Each direction has its own
                permissions. Their folders and tabs stay independent.
              </p>
            </>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="project-dialog-actions">
            <button onClick={() => setDialog(null)} disabled={busy}>
              Cancel
            </button>
            <button
              className={dialog.remove ? "danger" : "primary"}
              disabled={busy || !name.trim()}
              onClick={() =>
                void act(async () => {
                  if (dialog.remove) {
                    const result = await rpc<any>("project.delete", {
                      id: editing.id,
                    });
                    await refresh();
                    if (selected.id === editing.id)
                      select(result.replacementId);
                    notify("Project deleted. Its files are kept.");
                  } else {
                    await rpc("project.update", {
                      id: editing.id,
                      name: name.trim(),
                      parentId: parentId || null,
                    });
                    await refresh();
                  }
                  setDialog(null);
                })
              }
            >
              {busy
                ? "Working…"
                : dialog.remove
                  ? "Delete project"
                  : "Save changes"}
            </button>
          </div>
        </UtilityDialog>
      )}
    </>
  );
}
