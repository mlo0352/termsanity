import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  Square,
  RotateCcw,
  Play,
  Pause,
  Database,
  Scissors,
  Crosshair,
  FolderOpen,
  Terminal,
  Bot,
  ShieldCheck,
  GitCompare,
  FileText,
  Settings,
  LayoutGrid,
  ListTodo,
  Network,
  Activity,
  Search,
  CircleAlert,
  Maximize2,
  Focus,
  NotebookPen,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import { rpc } from "./api";
import type { Snapshot, Project } from "./types";

type Props = {
  data: Snapshot;
  project?: Project;
  onNew: () => void;
  onNewAgent: () => void;
  onOpenProject: () => void;
  onScratch: () => void;
  onSearch: () => void;
  onNeeds: () => void;
  onChanges: () => void;
  onLayout: () => void;
  onYaml: () => void;
  onSettings: () => void;
  onRecovery: () => void;
  onSetup: () => void;
  onTemplates: () => void;
  onPage: (page: string) => void;
  refresh: () => Promise<void>;
  notify: (text: string) => void;
  fullscreen: boolean;
  fullscreenBusy: boolean;
  focusMode: boolean;
  onFullscreen: () => void;
  onFocus: () => void;
  sidebarVisible: boolean;
  onSidebar: () => void;
};

type Menu = "file" | "view" | "tools";

export default function Menubar({
  data,
  project,
  onNew,
  onNewAgent,
  onOpenProject,
  onScratch,
  onSearch,
  onNeeds,
  onChanges,
  onLayout,
  onYaml,
  onSettings,
  onRecovery,
  onSetup,
  onTemplates,
  onPage,
  refresh,
  notify,
  fullscreen,
  fullscreenBusy,
  focusMode,
  onFullscreen,
  onFocus,
  sidebarVisible,
  onSidebar,
}: Props) {
  const [open, setOpen] = useState<Menu | "">(""),
    [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen("");
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  const running = data.sessions.filter((s) => s.state === "running").length;
  const paused = data.agents.filter((a) => a.mode !== "orchestrated").length;

  async function bulk(action: string, label: string, confirm?: string) {
    setOpen("");
    if (confirm && !window.confirm(confirm)) return;
    setBusy(true);
    try {
      const result = await rpc<any>("bulk.run", {
        action,
        projectId: project?.id,
      });
      const count =
        result?.stopped ?? result?.restarted ?? result?.updated ?? 0;
      notify(`${label} · ${count} affected`);
      await refresh();
    } catch (e: any) {
      notify(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function backup() {
    setOpen("");
    try {
      const file = await rpc<string>("backup");
      notify("Consistent SQLite backup saved: " + file);
    } catch (e: any) {
      notify(e.message);
    }
  }
  function item(
    label: string,
    run: () => void,
    options: { icon?: React.ReactNode; hint?: string; danger?: boolean } = {},
  ) {
    return (
      <button
        key={label}
        className={options.danger ? "danger" : ""}
        onClick={run}
        disabled={busy}
      >
        {options.icon}
        <span>{label}</span>
        {options.hint && <kbd>{options.hint}</kbd>}
      </button>
    );
  }
  const trigger = (id: Menu, label: string) => (
    <button
      className={"menubar-trigger " + (open === id ? "active" : "")}
      aria-haspopup="menu"
      aria-expanded={open === id}
      onClick={() => setOpen(open === id ? "" : id)}
    >
      {label}
      <ChevronDown size={11} />
    </button>
  );

  return (
    <div className="menubar" ref={root} role="menubar">
      <div className="menu-wrap">
        {trigger("file", "File")}
        {open === "file" && (
          <div className="menubar-menu" role="menu">
            {item("New terminal tab", onNew, {
              icon: <Terminal size={13} />,
              hint: "Ctrl T",
            })}
            {item("New AI agent", onNewAgent, { icon: <Bot size={13} /> })}
            {item("Open Scratchpad", onScratch, {
              icon: <NotebookPen size={13} />,
            })}
            {item("Open project…", onOpenProject, {
              icon: <FolderOpen size={13} />,
            })}
            {item("Workspace templates", onTemplates, {
              icon: <LayoutGrid size={13} />,
            })}
            <div className="menu-separator" />
            {item("Search history and transcripts", onSearch, {
              icon: <Search size={13} />,
              hint: "Ctrl ⇧ F",
            })}
            {item("What needs me", onNeeds, {
              icon: <CircleAlert size={13} />,
            })}
            {item("Change summary", onChanges, {
              icon: <GitCompare size={13} />,
            })}
            {item("Recovery center", onRecovery, {
              icon: <ShieldCheck size={13} />,
            })}
            <div className="menu-separator" />
            <div className="menu-label">BULK ACTIONS</div>
            {item(
              `Stop all terminals${running ? ` (${running})` : ""}`,
              () =>
                void bulk(
                  "stop-terminals",
                  "Stopped terminals",
                  "Stop every running terminal in this project? Unsaved work in each shell will be lost.",
                ),
              { icon: <Square size={13} />, danger: true },
            )}
            {item(
              "Restart stopped shells",
              () => void bulk("restart-shells", "Restarted shells"),
              { icon: <RotateCcw size={13} /> },
            )}
            {item(
              "Pause all agents",
              () => void bulk("pause-agents", "Paused agents"),
              {
                icon: <Pause size={13} />,
              },
            )}
            {item(
              `Resume all agents${paused ? ` (${paused} paused)` : ""}`,
              () => void bulk("resume-agents", "Resumed agents"),
              { icon: <Play size={13} /> },
            )}
            <div className="menu-separator" />
            {item("Back up database", () => void backup(), {
              icon: <Database size={13} />,
            })}
            {item(
              "Prune history now",
              () => void bulk("prune", "Pruned history"),
              {
                icon: <Scissors size={13} />,
              },
            )}
            <div className="menu-separator" />
            {item("Settings", onSettings, { icon: <Settings size={13} /> })}
          </div>
        )}
      </div>
      <div className="menu-wrap">
        {trigger("view", "View")}
        {open === "view" && (
          <div className="menubar-menu" role="menu">
            <button
              disabled={fullscreenBusy}
              onClick={() => {
                setOpen("");
                onFullscreen();
              }}
            >
              <Maximize2 size={13} />
              <span>
                {fullscreen ? "Exit full screen" : "Enter full screen"}
              </span>
              <kbd>F11</kbd>
            </button>
            {item(
              focusMode ? "Exit focus mode" : "Enter focus mode",
              () => {
                setOpen("");
                onFocus();
              },
              { icon: <Focus size={13} />, hint: "Shift F11" },
            )}
            {!focusMode &&
              item(
                sidebarVisible
                  ? "Hide project sidebar"
                  : "Show project sidebar",
                () => {
                  setOpen("");
                  onSidebar();
                },
                {
                  icon: sidebarVisible ? (
                    <PanelLeftClose size={13} />
                  ) : (
                    <PanelLeftOpen size={13} />
                  ),
                },
              )}
            <div className="menu-separator" />
            {item(
              "Workspace",
              () => {
                setOpen("");
                onPage("workspace");
              },
              { icon: <Crosshair size={13} /> },
            )}
            {item(
              "Search",
              () => {
                setOpen("");
                onSearch();
              },
              { icon: <Search size={13} /> },
            )}
            {item(
              "Tasks",
              () => {
                setOpen("");
                onPage("tasks");
              },
              { icon: <ListTodo size={13} /> },
            )}
            {item(
              "Connections",
              () => {
                setOpen("");
                onPage("graph");
              },
              { icon: <Network size={13} /> },
            )}
            {item(
              "Activity",
              () => {
                setOpen("");
                onPage("activity");
              },
              { icon: <Activity size={13} /> },
            )}
            <div className="menu-separator" />
            {item("Arrange workspace", onLayout, {
              icon: <LayoutGrid size={13} />,
            })}
            {item("Workspace YAML", onYaml, { icon: <FileText size={13} /> })}
          </div>
        )}
      </div>
      <div className="menu-wrap">
        {trigger("tools", "Tools")}
        {open === "tools" && (
          <div className="menubar-menu" role="menu">
            {item("Setup & checks", onSetup, {
              icon: <CircleAlert size={13} />,
            })}
            {item("Needs you", onNeeds, { icon: <CircleAlert size={13} /> })}
            {item("Change summary", onChanges, {
              icon: <GitCompare size={13} />,
            })}
            {item("Recovery center", onRecovery, {
              icon: <ShieldCheck size={13} />,
            })}
            {item("History and privacy", onSettings, {
              icon: <ShieldCheck size={13} />,
            })}
          </div>
        )}
      </div>
      <span className="spacer" />
      {data.vault.configured && (
        <span className="menubar-hint">
          {data.vault.unlocked ? "History unlocked" : "History locked"}
        </span>
      )}
    </div>
  );
}
