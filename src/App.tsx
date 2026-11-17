import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Terminal,
  PanelsTopLeft,
  FolderOpen,
  Plus,
  Search,
  Settings,
  Network,
  ListTodo,
  MessageSquare,
  Activity,
  ChevronDown,
  ChevronRight,
  Command,
  LayoutGrid,
  Columns2,
  Rows2,
  Maximize2,
  Minimize2,
  X,
  Minus,
  Square,
  MoreHorizontal,
  ArrowUpRight,
  ShieldCheck,
  RotateCcw,
  Check,
  FileText,
  Bot,
  GripVertical,
  ExternalLink,
  Download,
  Upload,
  Copy,
  Play,
  PanelLeftClose,
  ArrowLeft,
  Zap,
  AlertTriangle,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type {
  Snapshot,
  Project,
  Group,
  Layout,
  Tab,
  PaneKind,
  Session,
  Agent,
} from "./types";
import {
  group,
  groups,
  moveTab,
  removeGroup,
  uid,
  updateGroup,
  updateRatio,
  arrangeLayout,
  restoreLayout,
} from "./layout";
import LayoutDialog from "./LayoutDialog";
import brandMark from "../app-icon.svg";
import { connect, onMessage, rpc, openExternal } from "./api";
import TerminalView from "./TerminalView";
import { sessionActivity } from "./activity";
import { CODEX_DEFAULT_ARGS, PROVIDER_LABELS } from "./cli-defaults";
import {
  ChatPane,
  EventsPane,
  GraphPane,
  NotesPane,
  TasksPane,
  LogsPane,
  ApprovalCards,
} from "./Panes";
import Menubar from "./Menubar";
import SearchPage from "./SearchPage";
import NeedsYou, { needsFor } from "./NeedsYou";
import ChangeSummary from "./ChangeSummary";
import {
  AppearanceSection,
  NotificationsSection,
  RetentionSection,
  PrivacySection,
  ChatSourcesSection,
} from "./SettingsSections";

const icons: Record<PaneKind, LucideIcon> = {
  terminal: Terminal,
  agent: Bot,
  chat: MessageSquare,
  logs: FileText,
  events: Activity,
  tasks: ListTodo,
  graph: Network,
  notes: FileText,
};
const kinds: [PaneKind, string][] = [
  ["terminal", "Terminal"],
  ["agent", "AI agent"],
  ["chat", "Planning chat"],
  ["logs", "Log viewer"],
  ["events", "Activity log"],
  ["tasks", "Task board"],
  ["graph", "Connections"],
  ["notes", "Notes"],
];
type NewDialog =
  | { type: "new"; groupId: string; kind: PaneKind }
  | { type: "project" }
  | { type: "settings" }
  | { type: "recovery" }
  | { type: "palette" }
  | { type: "layout" }
  | { type: "handoff"; text: string; source: string }
  | { type: "yaml" }
  | { type: "rename"; tab: Tab; groupId: string };
export default function App() {
  const [data, setData] = useState<Snapshot | null>(null),
    [connected, setConnected] = useState(false),
    [projectId, setProjectId] = useState(
      new URLSearchParams(location.search).get("project") ||
        localStorage.getItem("termsanity.project") ||
        "",
    ),
    [page, setPage] = useState("workspace"),
    [sidebar, setSidebar] = useState(true),
    [focused, setFocused] = useState(""),
    [maximized, setMaximized] = useState(""),
    [modal, setModal] = useState<NewDialog | null>(null),
    [toast, setToast] = useState(""),
    [needsOpen, setNeedsOpen] = useState(false),
    [changes, setChanges] = useState<{
      agentId?: string;
      title: string;
    } | null>(null),
    [bootError, setBootError] = useState(""),
    [tabMenu, setTabMenu] = useState<{
      x: number;
      y: number;
      tab: Tab;
      groupId: string;
    } | null>(null),
    [projectMenu, setProjectMenu] = useState<{
      x: number;
      y: number;
      projectId: string;
      confirm?: boolean;
    } | null>(null),
    [pendingTool, setPendingTool] = useState<{
      projectId: string;
      kind: PaneKind;
    } | null>(null);
  const [shellTheme, setShellTheme] = useState<"dark" | "light">("dark");
  const detached = new URLSearchParams(location.search).get("pane");
  const ownWindow=useRef<{id:string;pid:number;handle:number}|undefined>(undefined);
  const [layouts, setLayouts] = useState<Record<string, Layout>>({});
  const layoutRef = useRef<Record<string, Layout>>({}),
    revisionRef = useRef<Record<string, number>>({}),
    pending = useRef(new Map<string, Layout>()),
    running = useRef(new Set<string>()),
    refreshing = useRef(false),
    refreshAgain = useRef(false);
  const notify = useCallback((text: string) => setToast(text), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 6000);
    return () => clearTimeout(t);
  }, [toast]);
  const refresh = useCallback(async () => {
    if (refreshing.current) {
      refreshAgain.current = true;
      return;
    }
    refreshing.current = true;
    try {
      const next = await rpc<Snapshot>("snapshot");
      setData(next);
      setBootError("");
      let changed = false;
      for (const p of next.projects) {
        if (
          !running.current.has(p.id) &&
          !pending.current.has(p.id) &&
          (revisionRef.current[p.id] === undefined ||
            p.revision >= revisionRef.current[p.id])
        ) {
          if (
            layoutRef.current[p.id] === undefined ||
            revisionRef.current[p.id] !== p.revision
          ) {
            layoutRef.current[p.id] = p.layout;
            changed = true;
          }
          revisionRef.current[p.id] = p.revision;
        }
      }
      if (changed) setLayouts({ ...layoutRef.current });
    } catch (e: any) {
      setBootError(e.message);
    } finally {
      refreshing.current = false;
      if (refreshAgain.current) {
        refreshAgain.current = false;
        void refresh();
      }
    }
  }, []);
  // Zoom lives in settings so every terminal and every window follow it; the
  // terminal computes the new size and sends the absolute value.
  const zoomTerminal = useCallback(
    (fontSize: number) => {
      void rpc("settings.update", { terminal: { fontSize } })
        .then(() => refresh())
        .catch((e: any) => notify(e.message));
    },
    [refresh, notify],
  );
  useEffect(() => {
    let disposed=false;
    const register=async()=>{if(!isTauri())return;try{ownWindow.current??=await invoke('window_identity');if(!disposed)await rpc('ui.register',{...ownWindow.current,paneId:detached||undefined});}catch{}};
    void register();const timer=setInterval(register,10000);return()=>{disposed=true;clearInterval(timer);};
  },[detached]);
  useEffect(() => {
    const off = onMessage((m) => {
      if(m.type==='ui.focus'&&m.windowId===(ownWindow.current?.id||'main')){
        setProjectId(m.projectId);localStorage.setItem('termsanity.project',m.projectId);setPage('workspace');setFocused(m.groupId);setMaximized('');setModal(null);void refresh();if(isTauri())void invoke('focus_self').catch(()=>{});
      }
      if (m.type === "connection") {
        setConnected(m.connected);
        if (m.message) setBootError(m.message);
        if (m.connected) void refresh();
      }
      if (m.type === "changed") void refresh();
      if (
        m.type === "event" &&
        [
          "task.completed",
          "task.failed",
          "task.interrupted",
          "approval.required",
        ].includes(m.event.type)
      )
        notify(
          m.event.type.replace("task.", "Task ") +
            ": " +
            m.event.text.slice(0, 100),
        );
    });
    void connect();
    return off;
  }, [refresh, notify]);
  const project =
    data?.projects.find((p) => p.id === projectId) || data?.projects[0];
  const layout = project ? layouts[project.id] || project.layout : null;
  const allGroups = layout ? groups(layout) : [];
  const focusGroup = allGroups.find((g) => g.id === focused) || allGroups[0];
  useEffect(() => {
    if (project) localStorage.setItem("termsanity.project", project.id);
  }, [project?.id]);
  useEffect(() => {
    const mode = data?.settings?.theme || "dark";
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const apply = () => {
      const resolved =
        mode === "system" ? (media.matches ? "light" : "dark") : mode;
      document.documentElement.dataset.theme = resolved;
      document.documentElement.style.colorScheme = resolved;
      setShellTheme(resolved);
    };
    apply();
    if (mode !== "system") return;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [data?.settings?.theme]);
  const needKeys =
    data && project
      ? needsFor(data, project)
          .map((n) => n.key)
          .join("|")
      : "";
  const announced = useRef(new Set<string>());
  useEffect(() => {
    if (!data || !project) return;
    if (!data.settings.notifications.autoOpenNeedsYou) return;
    const needs = needsFor(data, project);
    const fresh = needs.filter((n) => !announced.current.has(n.key));
    for (const n of needs) announced.current.add(n.key);
    if (
      fresh.length &&
      !needsOpen &&
      document.visibilityState === "visible" &&
      fresh.some((n) =>
        ["approval", "task", "outbox", "delivery"].includes(n.kind),
      )
    )
      setNeedsOpen(true);
  }, [needKeys]);
  async function flush(pid: string) {
    if (running.current.has(pid)) return;
    running.current.add(pid);
    try {
      while (pending.current.has(pid)) {
        const next = pending.current.get(pid)!;
        pending.current.delete(pid);
        const saved = await rpc<Project>("layout.save", {
          projectId: pid,
          layout: next,
          revision: revisionRef.current[pid],
        });
        revisionRef.current[pid] = saved.revision;
      }
    } catch (e: any) {
      pending.current.delete(pid);
      notify(e.message);
      const snap = await rpc<Snapshot>("snapshot");
      const p = snap.projects.find((p) => p.id === pid);
      if (p) {
        layoutRef.current[pid] = p.layout;
        revisionRef.current[pid] = p.revision;
        setLayouts({ ...layoutRef.current });
      }
    } finally {
      running.current.delete(pid);
      void refresh();
    }
  }
  function changeLayout(fn: (node: Layout) => Layout) {
    if (!project || !layout) return;
    const next = fn(layoutRef.current[project.id] || layout);
    layoutRef.current[project.id] = next;
    setLayouts({ ...layoutRef.current });
    pending.current.set(project.id, next);
    void flush(project.id);
  }
  function addTab(
    gid: string,
    kind: PaneKind,
    title?: string,
    subjectId?: string,
  ) {
    const tab: Tab = {
      id: uid(),
      kind,
      title: title || kinds.find((k) => k[0] === kind)![1],
      subjectId: kind === "logs" ? subjectId || uid() : subjectId,
    };
    if (kind === "logs" && project && !subjectId)
      void rpc("log.configure", {
        id: tab.subjectId,
        projectId: project.id,
        path: "",
      }).catch((e) => notify(e.message));
    changeLayout((node) =>
      updateGroup(node, gid, (g) => ({
        ...g,
        tabs: [...g.tabs, tab],
        active: tab.id,
      })),
    );
    setFocused(gid);
    setPage("workspace");
    return tab;
  }
  function split(gid: string, direction: "row" | "column") {
    const added = group();
    changeLayout((node) =>
      updateGroup(node, gid, (g) => ({
        id: uid(),
        type: "split",
        direction,
        ratio: 0.5,
        children: [g, added],
      })),
    );
    setFocused(added.id);
  }
  function activate(gid: string, tid: string) {
    setFocused(gid);
    changeLayout((node) =>
      updateGroup(node, gid, (g) => ({ ...g, active: tid })),
    );
  }
  /** Drop a menu under the element that opened it, for keyboard users. */
  function menuPosition(el: HTMLElement) {
    const box = el.getBoundingClientRect();
    return { x: box.left, y: box.bottom + 2 };
  }
  function menuKeys(close: () => void) {
    return (e: any) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const items = [
        ...e.currentTarget.querySelectorAll("button:not([disabled])"),
      ] as HTMLElement[];
      if (!items.length) return;
      const at = items.indexOf(document.activeElement as HTMLElement);
      items[
        (at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length
      ].focus();
    };
  }
  function closeTab(gid: string, tid: string) {
    changeLayout((node) =>
      updateGroup(node, gid, (g) => {
        const at = g.tabs.findIndex((t) => t.id === tid);
        const tabs = g.tabs.filter((t) => t.id !== tid);
        return {
          ...g,
          tabs,
          active:
            g.active === tid
              ? tabs[Math.min(at, tabs.length - 1)]?.id || ""
              : g.active,
        };
      }),
    );
  }
  function showSession(s: Session) {
    const found = allGroups.find((g) =>
      g.tabs.some((t) => t.subjectId === s.id),
    );
    if (found) {
      activate(found.id, found.tabs.find((t) => t.subjectId === s.id)!.id);
      setPage("workspace");
    } else if (focusGroup)
      addTab(focusGroup.id, s.agentId ? "agent" : "terminal", s.title, s.id);
  }
  const handoff = (text: string, source: string) =>
    setModal({ type: "handoff", text, source });
  // Tools chosen from a project's context menu need that project selected and
  // its layout mounted before a tab can be added to it.
  useEffect(() => {
    if (!pendingTool || project?.id !== pendingTool.projectId || !layout)
      return;
    const target = groups(layout)[0];
    setPendingTool(null);
    if (!target) return;
    if (pendingTool.kind === "terminal" || pendingTool.kind === "agent")
      setModal({ type: "new", groupId: target.id, kind: pendingTool.kind });
    else addTab(target.id, pendingTool.kind);
  }, [pendingTool, project?.id, layout]);
  function openProjectTool(pid: string, kind: PaneKind) {
    setProjectMenu(null);
    setMaximized("");
    setProjectId(pid);
    setPendingTool({ projectId: pid, kind });
  }
  async function duplicateProject(pid: string) {
    try {
      const copy = await rpc<Project>("project.duplicate", { id: pid });
      await refresh();
      setProjectId(copy.id);
      notify(`Duplicated as ${copy.name}. Its tabs start empty.`);
    } catch (e: any) {
      notify(e.message);
    }
  }
  async function deleteProject(pid: string) {
    try {
      const remaining = (data?.projects || []).filter((p) => p.id !== pid);
      const result = await rpc<{ deleted: string; replacementId?: string }>(
        "project.delete",
        { id: pid },
      );
      await refresh();
      if (project?.id === pid)
        setProjectId(result.replacementId || remaining[0]?.id || "");
      notify(
        result.replacementId
          ? "Project deleted. A fresh workspace replaced it."
          : "Project deleted",
      );
    } catch (e: any) {
      notify(e.message);
    }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey && e.shiftKey && e.code === "KeyP") || e.key === "F1") {
        e.preventDefault();
        setModal({ type: "palette" });
      } else if (e.ctrlKey && !e.shiftKey && e.code === "KeyT") {
        e.preventDefault();
        if (focusGroup)
          setModal({ type: "new", groupId: focusGroup.id, kind: "terminal" });
      } else if (
        e.ctrlKey &&
        e.shiftKey &&
        e.code === "KeyF" &&
        !(e.target as HTMLElement).closest(".xterm")
      ) {
        e.preventDefault();
        setPage("search");
      } else if (e.altKey && /^[1-9]$/.test(e.key) && focusGroup) {
        e.preventDefault();
        const t = focusGroup.tabs[Number(e.key) - 1];
        if (t) activate(focusGroup.id, t.id);
      } else if (e.ctrlKey && e.code === "Tab" && focusGroup) {
        e.preventDefault();
        const tabs = focusGroup.tabs;
        if (tabs.length > 1) {
          const at = tabs.findIndex((t) => t.id === focusGroup.active);
          const next =
            (at + (e.shiftKey ? tabs.length - 1 : 1) + tabs.length) %
            tabs.length;
          activate(focusGroup.id, tabs[next].id);
        }
      } else if (
        e.ctrlKey &&
        e.altKey &&
        /^Arrow(Left|Right|Up|Down)$/.test(e.key) &&
        allGroups.length > 1
      ) {
        e.preventDefault();
        const at = Math.max(
          0,
          allGroups.findIndex((g) => g.id === focusGroup?.id),
        );
        const back = e.key === "ArrowLeft" || e.key === "ArrowUp";
        const next =
          (at + (back ? allGroups.length - 1 : 1)) % allGroups.length;
        setFocused(allGroups[next].id);
      } else if (e.key === "Escape") {
        setModal(null);
        setMaximized("");
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const common = data && project ? { data, project, notify, handoff } : null;
  function content(tab: Tab, active: boolean, focusedPane: boolean) {
    if (!data || !project || !common) return null;
    if (tab.kind === "terminal" || tab.kind === "agent") {
      const s = data.sessions.find((s) => s.id === tab.subjectId);
      if (!s) return <div className="empty-small">Session unavailable</div>;
      const a = data.agents.find((a) => a.id === s.agentId);
      return a?.adapter === "app-server" ? (
        <AppServerPane agent={a} {...common} />
      ) : (
        <TerminalView
          session={s}
          fontSize={data.settings.terminal.fontSize}
          shellTheme={shellTheme}
          onZoom={zoomTerminal}
          status={sessionActivity(s, a, data)}
          agent={a}
          deliveries={data.deliveries || []}
          backups={data.promptBackups || []}
          draft={data.composerDrafts?.find((d) => d.id === s.id)}
          nativeDraft={data.nativeDrafts?.find((d) => d.id === s.id)}
          outbox={data.outbox || []}
          refresh={refresh}
          active={active && focusedPane}
          notify={notify}
        />
      );
    }
    if (tab.kind === "logs")
      return <LogsPane id={tab.subjectId!} active={active} {...common} />;
    const Component = {
      chat: ChatPane,
      events: EventsPane,
      tasks: TasksPane,
      graph: GraphPane,
      notes: NotesPane,
    }[tab.kind];
    return <Component {...common} />;
  }
  async function detachedWindow(gid: string) {
    if (!project) return;
    if (isTauri()) {
      try {
        await invoke("new_window", { projectId: project.id, paneId: gid });
      } catch (e: any) {
        notify(String(e));
      }
    } else
      window.open(
        `/?project=${project.id}&pane=${gid}`,
        "_blank",
        "noopener,noreferrer",
      );
  }
  function PaneGroup({ node: g }: { node: Group }) {
    const [menu, setMenu] = useState(false);
    const active = g.tabs.find((t) => t.id === g.active);
    const Icon = active ? icons[active.kind] : PanelsTopLeft;
    return (
      <section
        className={"pane-group " + (focusGroup?.id === g.id ? "focused" : "")}
        data-testid="pane-group"
        onPointerDown={() => setFocused(g.id)}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("application/termsanity-tab")) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
          }
        }}
        onDrop={(e) => {
          const tid = e.dataTransfer.getData("application/termsanity-tab");
          if (tid) {
            e.preventDefault();
            changeLayout((node) => moveTab(node, tid, g.id));
          }
        }}
      >
        <div className="pane-header">
          <Icon size={13} />
          <span className="pane-name">
            {active?.kind === "agent"
              ? "AI agents"
              : active?.kind === "chat"
                ? "Planning"
                : active?.kind === "events"
                  ? "Activity"
                  : active?.kind === "terminal"
                    ? "Terminal"
                    : active?.title || "Empty pane"}
          </span>
          {g.tabs.length > 1 && <span className="count">{g.tabs.length}</span>}
          <span className="spacer" />
          <button
            aria-label="Add tab to pane"
            title="Add tab to this pane"
            onClick={() =>
              setModal({
                type: "new",
                groupId: g.id,
                kind: active?.kind === "agent" ? "agent" : "terminal",
              })
            }
          >
            <Plus size={14} />
          </button>
          <button
            aria-label="Split pane side by side"
            title="Split side by side"
            onClick={() => split(g.id, "row")}
          >
            <Columns2 size={13} />
          </button>
          <button
            aria-label="Split pane top and bottom"
            title="Split top and bottom"
            onClick={() => split(g.id, "column")}
          >
            <Rows2 size={13} />
          </button>
          <button
            aria-label="Maximize pane"
            title="Toggle focused pane"
            onClick={() => setMaximized(maximized === g.id ? "" : g.id)}
          >
            {maximized === g.id ? (
              <Minimize2 size={13} />
            ) : (
              <Maximize2 size={13} />
            )}
          </button>
          <div className="menu-wrap">
            <button
              aria-label="Pane menu"
              title="Pane actions"
              onClick={() => setMenu(!menu)}
            >
              <MoreHorizontal size={15} />
            </button>
            {menu && (
              <>
                <div className="dismiss-menu" onClick={() => setMenu(false)} />
                <div className="dropdown">
                  <button
                    onClick={() => {
                      void detachedWindow(g.id);
                      setMenu(false);
                    }}
                  >
                    <ArrowUpRight size={13} />
                    Open pane in a window
                  </button>
                  {active && (
                    <button
                      onClick={() => {
                        setModal({
                          type: "rename",
                          tab: active,
                          groupId: g.id,
                        });
                        setMenu(false);
                      }}
                    >
                      <FileText size={13} />
                      Rename active tab
                    </button>
                  )}
                  {allGroups.length > 1 && (
                    <button
                      onClick={() => {
                        changeLayout((node) => removeGroup(node, g.id));
                        setMenu(false);
                      }}
                    >
                      <X size={13} />
                      Remove pane (keep sessions)
                    </button>
                  )}
                  <div className="menu-label">ADD TO THIS PANE</div>
                  {kinds.map(([kind, label]) => (
                    <button
                      key={kind}
                      onClick={() => {
                        setMenu(false);
                        ["terminal", "agent"].includes(kind)
                          ? setModal({ type: "new", groupId: g.id, kind })
                          : addTab(g.id, kind);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
        <div className="tab-strip" role="tablist" aria-label="Pane tabs">
          {g.tabs.map((tab, i) => {
            const TabIcon = icons[tab.kind];
            const s = data?.sessions.find((s) => s.id === tab.subjectId);
            return (
              <div
                key={tab.id}
                className={
                  "terminal-tab " + (tab.id === g.active ? "active" : "")
                }
                role="tab"
                aria-selected={tab.id === g.active}
                tabIndex={tab.id === g.active ? 0 : -1}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData("application/termsanity-tab", tab.id);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  changeLayout((node) =>
                    moveTab(
                      node,
                      e.dataTransfer.getData("application/termsanity-tab"),
                      g.id,
                      i,
                    ),
                  );
                }}
                onClick={() => activate(g.id, tab.id)}
                onDoubleClick={() =>
                  setModal({ type: "rename", tab, groupId: g.id })
                }
                onContextMenu={(e) => {
                  e.preventDefault();
                  setFocused(g.id);
                  setTabMenu({
                    x: e.clientX,
                    y: e.clientY,
                    tab,
                    groupId: g.id,
                  });
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") activate(g.id, tab.id);
                  else if (e.key === "F2") {
                    e.preventDefault();
                    setModal({ type: "rename", tab, groupId: g.id });
                  } else if (
                    e.key === "ContextMenu" ||
                    (e.key === "F10" && e.shiftKey)
                  ) {
                    e.preventDefault();
                    setFocused(g.id);
                    setTabMenu({
                      ...menuPosition(e.currentTarget),
                      tab,
                      groupId: g.id,
                    });
                  } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                    e.preventDefault();
                    activate(
                      g.id,
                      g.tabs[
                        (i + (e.key === "ArrowRight" ? 1 : g.tabs.length - 1)) %
                          g.tabs.length
                      ].id,
                    );
                  }
                }}
              >
                <TabIcon size={12} />
                <span>{tab.title}</span>
                {s &&
                  data &&
                  (() => {
                    const a = data.agents.find((a) => a.terminalId === s.id),
                      state = sessionActivity(s, a, data);
                    return (
                      <span
                        className={"tab-activity " + state.kind}
                        title={state.label + " · " + state.detail}
                        aria-label={state.label}
                      />
                    );
                  })()}
                <button
                  aria-label={`Close ${tab.title} tab`}
                  title="Close view; leave session running"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(g.id, tab.id);
                  }}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
          <button
            className="tab-plus"
            aria-label="New nested tab"
            title="New tab in this pane"
            onClick={() =>
              setModal({
                type: "new",
                groupId: g.id,
                kind: active?.kind === "agent" ? "agent" : "terminal",
              })
            }
          >
            <Plus size={13} />
          </button>
        </div>
        <div className="pane-body">
          {g.tabs.length ? (
            g.tabs.map((t) => (
              <div
                key={t.id}
                className="tab-content"
                role="tabpanel"
                hidden={t.id !== g.active}
              >
                {content(t, t.id === g.active, focusGroup?.id === g.id)}
              </div>
            ))
          ) : (
            <div className="empty-small">
              <PanelsTopLeft size={26} />
              <strong>Room for another view</strong>
              <span>Drop a tab here, or add something new.</span>
              <div className="empty-options">
                {kinds.map(([kind, label]) => (
                  <button
                    key={kind}
                    onClick={() =>
                      ["terminal", "agent"].includes(kind)
                        ? setModal({ type: "new", groupId: g.id, kind })
                        : addTab(g.id, kind)
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>
    );
  }
  // Keep component identities stable; recursive pane rendering must not remount terminals on snapshots.
  const renderLayout = (node: Layout): React.ReactNode =>
    node.type === "group" ? (
      <StableGroup key={node.id} node={node} render={PaneGroup} />
    ) : (
      <div className={"split split-" + node.direction} key={node.id}>
        <div className="split-child" style={{ flex: `${node.ratio} 1 0` }}>
          {renderLayout(node.children[0])}
        </div>
        <Divider
          direction={node.direction}
          ratio={node.ratio}
          onChange={(ratio) =>
            changeLayout((n) => updateRatio(n, node.id, ratio))
          }
        />
        <div className="split-child" style={{ flex: `${1 - node.ratio} 1 0` }}>
          {renderLayout(node.children[1])}
        </div>
      </div>
    );
  const sessions =
    data?.sessions.filter((s) => s.projectId === project?.id) || [];
  const agents = data?.agents.filter((a) => a.projectId === project?.id) || [];
  const observedAgents = sessions.filter(
    (s) => !s.agentId && s.activity?.provider,
  );
  const live = sessions.filter((s) => s.state === "running").length;
  const recovery = sessions.filter((s) =>
    ["interrupted", "error"].includes(s.state),
  );
  return (
    <div className="app-shell">
      <header className="titlebar">
        <div className="brand">
          <img
            className="brand-mark"
            src={brandMark}
            alt=""
            aria-hidden="true"
          />
          term<span>sanity</span>
        </div>
        <div
          className="title-drag"
          data-tauri-drag-region
          onDoubleClick={() => {
            if (isTauri()) void getCurrentWindow().toggleMaximize();
          }}
        />
        <span
          data-testid="service-connection"
          data-connected={connected}
          className="connection-pill"
        >
          {!connected && (
            <>
              <span className="dot yellow" />
              Reconnecting to terminals…
            </>
          )}
        </span>
        <div className="window-controls">
          <button
            title="Minimize"
            aria-label="Minimize window"
            onClick={() => {
              if (isTauri()) void getCurrentWindow().minimize();
            }}
          >
            <Minus size={13} />
          </button>
          <button
            title="Maximize"
            aria-label="Maximize window"
            onClick={() => {
              if (isTauri()) void getCurrentWindow().toggleMaximize();
            }}
          >
            <Square size={11} />
          </button>
          <button
            className="close-window"
            title="Close window; terminals keep running"
            aria-label="Close window"
            onClick={() => {
              if (isTauri()) void getCurrentWindow().close();
            }}
          >
            <X size={15} />
          </button>
        </div>
      </header>
      {data && (
        <Menubar
          data={data}
          project={project}
          onNew={() =>
            focusGroup &&
            setModal({
              type: "new",
              groupId: focusGroup.id,
              kind: "terminal",
            })
          }
          onNewAgent={() =>
            focusGroup &&
            setModal({ type: "new", groupId: focusGroup.id, kind: "agent" })
          }
          onOpenProject={() => setModal({ type: "project" })}
          onSearch={() => setPage("search")}
          onNeeds={() => setNeedsOpen(true)}
          onChanges={() => setChanges({ title: project?.name || "Workspace" })}
          onLayout={() => setModal({ type: "layout" })}
          onYaml={() => setModal({ type: "yaml" })}
          onSettings={() => setModal({ type: "settings" })}
          onRecovery={() => setModal({ type: "recovery" })}
          onPage={setPage}
          refresh={refresh}
          notify={notify}
        />
      )}
      <div className="app-middle">
        <nav className="rail" aria-label="Main navigation">
          <button
            className={page === "workspace" ? "active" : ""}
            title="Workspace"
            aria-label="Workspace"
            onClick={() => setPage("workspace")}
          >
            <PanelsTopLeft size={19} />
          </button>
          <button
            className={page === "tasks" ? "active" : ""}
            title="Tasks"
            aria-label="Tasks"
            onClick={() => setPage("tasks")}
          >
            <ListTodo size={19} />
          </button>
          <button
            className={page === "graph" ? "active" : ""}
            title="Connections"
            aria-label="Connections"
            onClick={() => setPage("graph")}
          >
            <Network size={19} />
          </button>
          <button
            className={page === "activity" ? "active" : ""}
            title="Search activity"
            aria-label="Search activity"
            onClick={() => setPage("activity")}
          >
            <Search size={19} />
          </button>
          <span className="spacer" />
          <button
            title="Recovery center"
            aria-label="Recovery center"
            onClick={() => setModal({ type: "recovery" })}
          >
            <ShieldCheck size={19} />
            {recovery.length > 0 && <i />}
          </button>
          <button
            title="Settings"
            aria-label="Settings"
            onClick={() => setModal({ type: "settings" })}
          >
            <Settings size={18} />
          </button>
          <span className="user-avatar">I</span>
        </nav>
        {sidebar && (
          <aside className="sidebar">
            <div className="sidebar-heading">
              PROJECTS
              <button
                title="New project"
                aria-label="New project"
                onClick={() => setModal({ type: "project" })}
              >
                <Plus size={14} />
              </button>
            </div>
            <div className="project-list">
              {data?.projects.map((p) => (
                <button
                  className={
                    "project-item " + (p.id === project?.id ? "active" : "")
                  }
                  key={p.id}
                  onClick={() => {
                    setProjectId(p.id);
                    setMaximized("");
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setProjectMenu({
                      x: e.clientX,
                      y: e.clientY,
                      projectId: p.id,
                    });
                  }}
                  onKeyDown={(e) => {
                    if (
                      e.key === "ContextMenu" ||
                      (e.key === "F10" && e.shiftKey)
                    ) {
                      e.preventDefault();
                      setProjectMenu({
                        ...menuPosition(e.currentTarget),
                        projectId: p.id,
                      });
                    }
                  }}
                >
                  <FolderOpen size={15} />
                  <span>{p.name}</span>
                  <ChevronDown size={12} />
                </button>
              ))}
            </div>
            <div className="root-path" title={project?.root}>
              {project?.root || "Connecting to local service…"}
            </div>
            <div className="sidebar-heading section-heading">
              TERMINALS
              <span>
                {
                  sessions.filter((s) => !s.agentId && !s.activity?.provider)
                    .length
                }
              </span>
              <button
                aria-label="New terminal"
                title="New terminal"
                onClick={() =>
                  focusGroup &&
                  setModal({
                    type: "new",
                    groupId: focusGroup.id,
                    kind: "terminal",
                  })
                }
              >
                <Plus size={13} />
              </button>
            </div>
            <div className="session-list">
              {sessions
                .filter((s) => !s.agentId && !s.activity?.provider)
                .map((s) => (
                  <button key={s.id} onClick={() => showSession(s)}>
                    <Terminal size={13} />
                    <span>{s.title}</span>
                    {data &&
                      (() => {
                        const state = sessionActivity(s, undefined, data);
                        return (
                          <span
                            className={"session-activity " + state.kind}
                            title={state.detail}
                          >
                            {state.label}
                          </span>
                        );
                      })()}
                  </button>
                ))}
            </div>
            <div className="sidebar-heading section-heading">
              AGENTS<span>{agents.length + observedAgents.length}</span>
              <button
                aria-label="New agent"
                title="New agent"
                onClick={() =>
                  focusGroup &&
                  setModal({
                    type: "new",
                    groupId: focusGroup.id,
                    kind: "agent",
                  })
                }
              >
                <Plus size={13} />
              </button>
            </div>
            <div className="session-list">
              {agents.map((a) => (
                <button
                  key={a.id}
                  onClick={() => {
                    const s = sessions.find((s) => s.id === a.terminalId);
                    if (s) showSession(s);
                  }}
                >
                  <Bot size={13} />
                  <span>{a.name}</span>
                  {data &&
                    (() => {
                      const state = sessionActivity(
                        sessions.find((s) => s.id === a.terminalId),
                        a,
                        data,
                      );
                      return (
                        <span
                          className={"session-activity " + state.kind}
                          title={state.detail}
                        >
                          {state.label}
                        </span>
                      );
                    })()}
                </button>
              ))}
              {observedAgents.map((s) => {
                const state = sessionActivity(s, undefined, data!);
                return (
                  <button key={s.id} onClick={() => showSession(s)}>
                    <Bot size={13} />
                    <span>
                      {PROVIDER_LABELS[s.activity?.provider || ""] || s.title}{" "}
                      · {s.title}
                    </span>
                    <span
                      className={"session-activity " + state.kind}
                      title={state.detail}
                    >
                      {state.label}
                    </span>
                  </button>
                );
              })}
            </div>
            <button
              className="sidebar-add"
              onClick={() =>
                focusGroup &&
                setModal({ type: "new", groupId: focusGroup.id, kind: "agent" })
              }
            >
              <Plus size={13} />
              Add an agent
            </button>
            <div className="sidebar-bottom">
              <button
                className="recovery-card"
                onClick={() => setModal({ type: "recovery" })}
              >
                <ShieldCheck size={17} />
                <div>
                  <strong>
                    {recovery.length
                      ? `${recovery.length} sessions to review`
                      : "Recovery & saved input"}
                  </strong>
                  <small>
                    {
                      (data?.promptBackups || []).filter(
                        (b) =>
                          b.projectId === project?.id &&
                          b.status === "needs-review",
                      ).length
                    }{" "}
                    saved prompts need review
                  </small>
                </div>
                <ChevronRight size={13} />
              </button>
              <button
                className="palette-trigger"
                onClick={() => setModal({ type: "palette" })}
              >
                <Command size={13} />
                Command palette<kbd>Ctrl ⇧ P</kbd>
              </button>
            </div>
          </aside>
        )}
        <main>
          <div className="workspace-heading">
            <button
              aria-label="Toggle project sidebar"
              title="Toggle sidebar"
              onClick={() => setSidebar(!sidebar)}
            >
              <PanelLeftClose size={16} />
            </button>
            <span className="breadcrumb">
              Workspace
              <ChevronRight size={12} />
            </span>
            <h1>{project?.name || "TermSanity"}</h1>
            <span className="spacer" />
            <button
              className="compact-button"
              title="Choose, build, and save workspace layouts"
              onClick={() => setModal({ type: "layout" })}
            >
              <LayoutGrid size={13} />
              Layout
            </button>
            <button
              className="compact-button"
              title="Export or import layout and connections"
              onClick={() => setModal({ type: "yaml" })}
            >
              <FileText size={13} />
              YAML
            </button>
            <button
              className="primary small"
              onClick={() =>
                focusGroup &&
                setModal({
                  type: "new",
                  groupId: focusGroup.id,
                  kind: "terminal",
                })
              }
            >
              <Plus size={13} />
              New tab<kbd>Ctrl T</kbd>
            </button>
          </div>
          <div className="workspace-nav">
            <div>
              {[
                ["workspace", "Workspace"],
                ["search", "Search"],
                ["tasks", "Tasks"],
                ["graph", "Connections"],
                ["activity", "Activity"],
              ].map(([id, label]) => (
                <button
                  key={id}
                  className={page === id ? "active" : ""}
                  onClick={() => setPage(id)}
                >
                  {label}
                  {id === "tasks" && data && (
                    <span>
                      {
                        data.tasks.filter(
                          (t) =>
                            t.projectId === project?.id &&
                            !["completed", "cancelled"].includes(t.status),
                        ).length
                      }
                    </span>
                  )}
                </button>
              ))}
            </div>
            <span className="spacer" />
            {page === "workspace" && (
              <>
                <span className="layout-hint">Drag tabs between panes</span>
                <button
                  title="Add a split pane"
                  aria-label="Add a split pane"
                  onClick={() => focusGroup && split(focusGroup.id, "row")}
                >
                  <Columns2 size={14} />
                </button>
              </>
            )}
          </div>
          {!data || !layout || !common ? (
            <div className="boot">
              <div className="boot-spinner" />
              <h2>Connecting your workspace</h2>
              <p>{bootError || "Starting the independent local service…"}</p>
              <button onClick={() => void refresh()}>Retry connection</button>
            </div>
          ) : (
            <div
              className={
                "workspace-canvas " + (page !== "workspace" ? "full-page" : "")
              }
            >
              {page === "workspace" ? (
                maximized || detached ? (
                  renderLayout(
                    allGroups.find((g) => g.id === (maximized || detached)) ||
                      focusGroup!,
                  )
                ) : (
                  renderLayout(layout)
                )
              ) : page === "search" && data && project ? (
                <SearchPage
                  data={data}
                  project={project}
                  notify={notify}
                  onOpenSession={showSession}
                  onSettings={() => setModal({ type: "settings" })}
                  refresh={refresh}
                />
              ) : page === "tasks" ? (
                <TasksPane {...common} />
              ) : page === "graph" ? (
                <GraphPane {...common} />
              ) : (
                <EventsPane {...common} />
              )}
            </div>
          )}
        </main>
      </div>
      {tabMenu && (
        <>
          <div className="dismiss-menu" onClick={() => setTabMenu(null)} />
          <div
            className="dropdown context-menu"
            role="menu"
            style={{ left: tabMenu.x, top: tabMenu.y }}
            onKeyDown={menuKeys(() => setTabMenu(null))}
          >
            <div className="menu-label">{tabMenu.tab.title.toUpperCase()}</div>
            <button
              autoFocus
              onClick={() => {
                setModal({
                  type: "rename",
                  tab: tabMenu.tab,
                  groupId: tabMenu.groupId,
                });
                setTabMenu(null);
              }}
            >
              <FileText size={13} />
              Rename tab
            </button>
            <button
              onClick={() => {
                closeTab(tabMenu.groupId, tabMenu.tab.id);
                setTabMenu(null);
              }}
            >
              <X size={13} />
              Close view
            </button>
          </div>
        </>
      )}
      {projectMenu &&
        (() => {
          const target = data?.projects.find(
            (p) => p.id === projectMenu.projectId,
          );
          if (!target) return null;
          return (
            <>
              <div
                className="dismiss-menu"
                onClick={() => setProjectMenu(null)}
              />
              <div
                className="dropdown context-menu"
                role="menu"
                style={{ left: projectMenu.x, top: projectMenu.y }}
                onKeyDown={menuKeys(() => setProjectMenu(null))}
              >
                <div className="menu-label">{target.name.toUpperCase()}</div>
                {projectMenu.confirm ? (
                  <div className="menu-confirm">
                    <p>
                      Delete <strong>{target.name}</strong> and its tabs, tasks,
                      notes and history? Running terminals in it are stopped.
                    </p>
                    <div>
                      <button
                        className="danger"
                        onClick={() => {
                          const pid = target.id;
                          setProjectMenu(null);
                          void deleteProject(pid);
                        }}
                      >
                        Delete project
                      </button>
                      <button
                        onClick={() =>
                          setProjectMenu({ ...projectMenu, confirm: false })
                        }
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    {kinds.map(([kind, label], index) => (
                      <button
                        key={kind}
                        autoFocus={index === 0}
                        onClick={() => openProjectTool(target.id, kind)}
                      >
                        <Plus size={13} />
                        {label}
                      </button>
                    ))}
                    <div className="menu-label">PROJECT</div>
                    <button
                      onClick={() => {
                        setProjectMenu(null);
                        void duplicateProject(target.id);
                      }}
                    >
                      <FileText size={13} />
                      Duplicate project
                    </button>
                    <button
                      className="danger"
                      onClick={() =>
                        setProjectMenu({ ...projectMenu, confirm: true })
                      }
                    >
                      <X size={13} />
                      Delete project…
                    </button>
                  </>
                )}
              </div>
            </>
          );
        })()}
      <footer className="statusbar">
        {connected && (
          <span title="Running terminal sessions in this project. Closing this window leaves them running.">
            <Terminal size={11} />
            {live} running terminal{live === 1 ? "" : "s"}
          </span>
        )}
        {recovery.length > 0 && (
          <button onClick={() => setModal({ type: "recovery" })}>
            <AlertTriangle size={11} />
            {recovery.length} need review
          </button>
        )}
        <span className="spacer" />
        <span className="status-root">{project?.root}</span>
        <button
          aria-label="Keyboard shortcuts"
          title="Keyboard shortcuts"
          onClick={() => setModal({ type: "settings" })}
        >
          <Command size={12} />
        </button>
      </footer>
      {toast && (
        <div className="toast" role="status">
          <Check size={15} />
          <span>{toast}</span>
          <button
            aria-label="Dismiss notification"
            onClick={() => setToast("")}
          >
            <X size={13} />
          </button>
        </div>
      )}
      {needsOpen && project && data && (
        <NeedsYou
          data={data}
          project={project}
          close={() => setNeedsOpen(false)}
          notify={notify}
          showSession={showSession}
          refresh={refresh}
        />
      )}
      {changes && project && data && (
        <ChangeSummary
          projectId={project.id}
          agentId={changes.agentId}
          title={changes.title}
          close={() => setChanges(null)}
          notify={notify}
        />
      )}
      {modal?.type === "layout" && project && data && layout && (
        <LayoutDialog
          current={layout}
          projectId={project.id}
          savedLayouts={(data.savedLayouts || []).filter(
            (s) => s.projectId === project.id,
          )}
          onArrange={(arrangement) => {
            changeLayout((node) => arrangeLayout(node, arrangement));
            setMaximized("");
            setPage("workspace");
          }}
          onRestore={(saved) => {
            changeLayout((node) => restoreLayout(saved, node));
            setMaximized("");
            setPage("workspace");
          }}
          onClose={() => setModal(null)}
          refresh={refresh}
          notify={notify}
        />
      )}
      {modal && modal.type !== "layout" && project && data && (
        <Dialog
          key={modal.type}
          modal={modal}
          close={() => setModal(null)}
          data={data}
          project={project}
          notify={notify}
          addTab={addTab}
          changeLayout={changeLayout}
          refresh={refresh}
          setPage={setPage}
          setModal={setModal}
          focusGroup={focusGroup}
          showSession={showSession}
          onProjectOpen={(id) => {
            setProjectId(id);
            setPage("workspace");
            setMaximized("");
          }}
        />
      )}
    </div>
  );
}
function StableGroup({
  node,
  render,
}: {
  node: Group;
  render: (p: { node: Group }) => React.ReactNode;
}) {
  return render({ node });
}
function Divider({
  direction,
  ratio,
  onChange,
}: {
  direction: string;
  ratio: number;
  onChange: (n: number) => void;
}) {
  return (
    <div
      role="separator"
      aria-label="Resize panes"
      aria-orientation={direction === "row" ? "vertical" : "horizontal"}
      aria-valuenow={Math.round(ratio * 100)}
      tabIndex={0}
      className={"divider " + direction}
      onKeyDown={(e) => {
        if (
          ["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"].includes(e.key)
        ) {
          e.preventDefault();
          onChange(
            ratio + (["ArrowLeft", "ArrowUp"].includes(e.key) ? -0.03 : 0.03),
          );
        }
      }}
      onPointerDown={(e) => {
        e.preventDefault();
        const el = e.currentTarget;
        const rect = el.parentElement!.getBoundingClientRect();
        el.setPointerCapture(e.pointerId);
        let value = ratio;
        const move = (event: PointerEvent) => {
          value = Math.max(
            0.15,
            Math.min(
              0.85,
              direction === "row"
                ? (event.clientX - rect.left) / rect.width
                : (event.clientY - rect.top) / rect.height,
            ),
          );
          const parent = el.parentElement!;
          (parent.children[0] as HTMLElement).style.flex = `${value} 1 0`;
          (parent.children[2] as HTMLElement).style.flex = `${1 - value} 1 0`;
        };
        const end = () => {
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", end);
          el.removeEventListener("pointercancel", end);
          onChange(value);
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", end);
        el.addEventListener("pointercancel", end);
      }}
    >
      <span />
    </div>
  );
}
function AppServerPane({
  agent: a,
  data,
  project,
  notify,
  handoff,
}: {
  agent: Agent;
  data: Snapshot;
  project: Project;
  notify: (s: string) => void;
  handoff: (s: string, source: string) => void;
}) {
  const tasks = data.tasks.filter((t) => t.assigneeId === a.id),
    events = data.events.filter((e) => e.target === a.id);
  return (
    <div className="appserver-pane">
      <div className="subtle-bar">
        <span>
          <Bot size={13} /> Codex App Server · structured events
        </span>
        <select
          aria-label="Agent orchestration mode"
          value={a.mode}
          onChange={(e) =>
            void rpc("agent.mode", { id: a.id, mode: e.target.value }).catch(
              (e) => notify(e.message),
            )
          }
        >
          {["paused", "orchestrated", "human_takeover", "read_only"].map(
            (mode) => (
              <option key={mode} value={mode}>
                {mode.replaceAll("_", " ")}
              </option>
            ),
          )}
        </select>
      </div>
      <ApprovalCards data={data} project={project} notify={notify} />
      <div className="appserver-header">
        <span className="planning-glyph">
          <Bot size={22} />
        </span>
        <h2>{a.name}</h2>
        <p>
          {a.mode === "orchestrated"
            ? "Accepting queued tasks in order."
            : "Task delivery is paused. Select Orchestrated to start queued tasks."}
        </p>
        <button
          className="primary"
          onClick={() =>
            handoff("", `User-authored instruction · target ${a.id}`)
          }
        >
          <Plus size={14} />
          Assign a task
        </button>
        {a.nativeSessionId && (
          <>
            <small>Thread: {a.nativeSessionId}</small>
            <button
              className="quiet"
              disabled={tasks.some((t) => t.status === "running")}
              onClick={() =>
                void rpc("agent.newThread", { id: a.id }).catch((e) =>
                  notify(e.message),
                )
              }
            >
              Start a new conversation (keep previous history)
            </button>
          </>
        )}
      </div>
      <div className="agent-event-list">
        {events.map((e) => (
          <div key={e.id}>
            <small>{e.type}</small>
            <pre>{e.text}</pre>
          </div>
        ))}
      </div>
      <div className="pane-foot">
        {tasks.filter((t) => t.status === "queued").length} queued ·{" "}
        {tasks.filter((t) => t.status === "running").length} running · workspace
        sandbox
      </div>
    </div>
  );
}

type DialogProps = {
  modal: Exclude<NewDialog, { type: "layout" }>;
  close: () => void;
  data: Snapshot;
  project: Project;
  notify: (s: string) => void;
  addTab: (
    gid: string,
    kind: PaneKind,
    title?: string,
    subjectId?: string,
  ) => Tab;
  changeLayout: (fn: (n: Layout) => Layout) => void;
  refresh: () => Promise<void>;
  setPage: (s: string) => void;
  setModal: (m: NewDialog) => void;
  focusGroup: Group | undefined;
  showSession: (s: Session) => void;
  onProjectOpen: (id: string) => void;
};
function Dialog(props: DialogProps) {
  const {
    modal: m,
    close,
    data,
    project,
    notify,
    addTab,
    changeLayout,
    refresh,
    setPage,
    setModal,
    focusGroup,
    showSession,
    onProjectOpen,
  } = props;
  // New tabs open where the focused shell actually is (OSC 7 sends the live
  // cwd), which is what "open here" means in a terminal workspace.
  const inheritedCwd = (() => {
    if (m.type !== "new" || !focusGroup) return "";
    const tab = focusGroup.tabs.find((t) => t.id === focusGroup.active);
    const session = tab?.subjectId
      ? data.sessions.find((s) => s.id === tab.subjectId)
      : undefined;
    return session?.lastCwd || session?.cwd || "";
  })();
  const [name, setName] = useState(m.type === "rename" ? m.tab.title : ""),
    [root, setRoot] = useState(inheritedCwd || project.root),
    [kind, setKind] = useState<PaneKind>(
      m.type === "new" ? m.kind : "terminal",
    ),
    [profile, setProfile] = useState("powershell"),
    [exe, setExe] = useState(""),
    [args, setArgs] = useState("[]"),
    [provider, setProvider] = useState("codex"),
    [adapter, setAdapter] = useState("cli"),
    [cliAutomation, setCliAutomation] = useState(
      !!project.cliAutomationDefault,
    ),
    [cliArgs, setCliArgs] = useState(JSON.stringify(CODEX_DEFAULT_ARGS)),
    [readyPattern, setReadyPattern] = useState(""),
    [text, setText] = useState(m.type === "handoff" ? m.text : ""),
    [targets, setTargets] = useState<string[]>(
      m.type === "handoff" && m.source.includes(" · target ")
        ? [m.source.split(" · target ")[1]]
        : [],
    ),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [query, setQuery] = useState(""),
    [yaml, setYaml] = useState(""),
    [preview, setPreview] = useState<any>(null),
    [auto, setAuto] = useState(false),
    [mcpAgent, setMcpAgent] = useState("");
  const idempotency = useRef(uid());
  const agents = data.agents.filter((a) => a.projectId === project.id);
  const formRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    const el = formRef.current;
    const focusable = () => [
      ...(el?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input, textarea, select, [tabindex="0"]',
      ) || []),
    ];
    (
      el?.querySelector<HTMLElement>("input:not([type=checkbox]),textarea") ||
      focusable()[0]
    )?.focus();
    const trap = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const items = focusable();
      if (!items.length) return;
      if (e.shiftKey && document.activeElement === items[0]) {
        e.preventDefault();
        items.at(-1)?.focus();
      } else if (!e.shiftKey && document.activeElement === items.at(-1)) {
        e.preventDefault();
        items[0]?.focus();
      }
    };
    el?.addEventListener("keydown", trap);
    return () => {
      el?.removeEventListener("keydown", trap);
      previous?.focus();
    };
  }, []);
  useEffect(() => {
    if (m.type === "settings" && isTauri())
      void invoke<boolean>("autostart_status")
        .then(setAuto)
        .catch(() => {});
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
  async function chooseFolder() {
    if (isTauri()) {
      const path = await open({
        directory: true,
        multiple: false,
        defaultPath: root,
      });
      if (path) setRoot(path as string);
    } else
      notify(
        "Enter an absolute folder path. Native folder picker is available in the desktop app.",
      );
  }
  async function create() {
    if (m.type !== "new") return;
    if (!["terminal", "agent"].includes(kind)) {
      addTab(m.groupId, kind, name || undefined);
      close();
      return;
    }
    const executables: Record<string, string> = {
      powershell: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
      windows: "powershell.exe",
      cmd: "cmd.exe",
      wsl: "wsl.exe",
      ssh: "ssh.exe",
    };
    const customArgs =
      profile === "custom" ||
      profile === "ssh" ||
      (kind === "agent" && provider === "generic")
        ? JSON.parse(args)
        : [];
    const session = await rpc<Session>("session.create", {
      projectId: project.id,
      title:
        name.trim() ||
        (kind === "agent"
          ? `${provider[0].toUpperCase() + provider.slice(1)} agent`
          : profile === "powershell"
            ? "PowerShell"
            : profile === "windows"
              ? "Windows PowerShell"
              : profile.toUpperCase()),
      cwd: root,
      executable:
        profile === "custom" || (kind === "agent" && provider === "generic")
          ? exe
          : executables[profile],
      args: customArgs,
      recovery: kind === "agent" ? "prompt" : "relaunch",
      provider: kind === "agent" ? provider : undefined,
      adapter: kind === "agent" ? adapter : undefined,
      cliAutomation: kind === "agent" ? cliAutomation : undefined,
      cliArgs: kind === "agent" ? JSON.parse(cliArgs) : undefined,
      cliReadyPattern:
        kind === "agent" && readyPattern ? readyPattern : undefined,
    });
    await refresh();
    addTab(m.groupId, kind, session.title, session.id);
    close();
    if (kind !== "agent" || adapter !== "app-server")
      void rpc(kind === "agent" ? "session.launchAgent" : "session.start", {
        id: session.id,
      }).catch((e) => notify(e.message));
  }
  const titles = {
    new: "Add to this pane",
    project: "Open a project",
    settings: "Workspace settings",
    recovery: "Recovery center",
    palette: "Command palette",
    handoff: "Review task handoff",
    yaml: "Workspace YAML",
    rename: "Rename tab",
  };
  const commands = [
    {
      label: "Arrange workspace",
      shortcut: "",
      icon: LayoutGrid,
      run: () => setModal({ type: "layout" }),
    },
    {
      label: "New terminal",
      shortcut: "Ctrl T",
      icon: Terminal,
      run: () =>
        focusGroup &&
        setModal({ type: "new", groupId: focusGroup.id, kind: "terminal" }),
    },
    {
      label: "New AI agent",
      shortcut: "",
      icon: Bot,
      run: () =>
        focusGroup &&
        setModal({ type: "new", groupId: focusGroup.id, kind: "agent" }),
    },
    {
      label: "Split pane side by side",
      shortcut: "",
      icon: Columns2,
      run: () => {
        if (focusGroup)
          changeLayout((n) =>
            updateGroup(n, focusGroup.id, (g) => ({
              id: uid(),
              type: "split",
              direction: "row",
              ratio: 0.5,
              children: [g, group()],
            })),
          );
        close();
      },
    },
    {
      label: "Open project",
      shortcut: "",
      icon: FolderOpen,
      run: () => setModal({ type: "project" }),
    },
    {
      label: "Search activity",
      shortcut: "Ctrl ⇧ F",
      icon: Search,
      run: () => {
        setPage("activity");
        close();
      },
    },
    {
      label: "Connections graph",
      shortcut: "",
      icon: Network,
      run: () => {
        setPage("graph");
        close();
      },
    },
    {
      label: "Task board",
      shortcut: "",
      icon: ListTodo,
      run: () => {
        setPage("tasks");
        close();
      },
    },
    {
      label: "Recovery center",
      shortcut: "",
      icon: ShieldCheck,
      run: () => setModal({ type: "recovery" }),
    },
    {
      label: "Export / import YAML",
      shortcut: "",
      icon: FileText,
      run: () => setModal({ type: "yaml" }),
    },
    {
      label: "Settings",
      shortcut: "",
      icon: Settings,
      run: () => setModal({ type: "settings" }),
    },
  ];
  return (
    <div
      className="modal-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        ref={formRef}
        className={
          "dialog " +
          (["recovery", "yaml", "settings"].includes(m.type) ? "wide" : "") +
          " " +
          (m.type === "palette" ? "palette" : "")
        }
        role="dialog"
        aria-modal="true"
        aria-labelledby="dialog-title"
      >
        <div className="dialog-header">
          <h2 id="dialog-title">{titles[m.type]}</h2>
          <button aria-label="Close dialog" onClick={close}>
            <X size={17} />
          </button>
        </div>
        <div className="dialog-body">
          {m.type === "palette" ? (
            <>
              <div className="palette-search">
                <Search size={17} />
                <input
                  autoFocus
                  aria-label="Search commands"
                  placeholder="What would you like to do?"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <kbd>Esc</kbd>
              </div>
              <div className="command-list">
                {commands
                  .filter((c) =>
                    c.label.toLowerCase().includes(query.toLowerCase()),
                  )
                  .map((c) => (
                    <button key={c.label} onClick={c.run}>
                      <c.icon size={16} />
                      <span>{c.label}</span>
                      <kbd>{c.shortcut}</kbd>
                    </button>
                  ))}
              </div>
            </>
          ) : null}
          {m.type === "new" && (
            <>
              <p className="dialog-intro">
                Each pane has its own tabs. Add as many views as you need, then
                drag them between panes.
              </p>
              <div className="kind-picker">
                {kinds.map(([k, label]) => {
                  const Icon = icons[k];
                  return (
                    <button
                      className={kind === k ? "active" : ""}
                      key={k}
                      onClick={() => setKind(k)}
                    >
                      <Icon size={17} />
                      {label}
                    </button>
                  );
                })}
              </div>
              <label className="field">
                Tab name
                <input
                  autoFocus
                  placeholder={
                    kind === "agent"
                      ? "e.g. Backend agent"
                      : "Optional display name"
                  }
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              {["terminal", "agent"].includes(kind) && (
                <>
                  {kind === "agent" && (
                    <div className="form-row">
                      <label className="field">
                        Provider
                        <select
                          aria-label="Provider"
                          value={provider}
                          onChange={(e) => {
                            setProvider(e.target.value);
                            setCliArgs(
                              e.target.value === "codex"
                                ? JSON.stringify(CODEX_DEFAULT_ARGS)
                                : "[]",
                            );
                            if (e.target.value === "generic")
                              setProfile("custom");
                            if (e.target.value !== "codex") setAdapter("cli");
                          }}
                        >
                          <option value="codex">Codex</option>
                          <option value="claude">Claude Code</option>
                          <option value="opencode">opencode</option>
                          <option value="freebuff">Freebuff</option>
                          <option value="generic">Generic CLI</option>
                        </select>
                      </label>
                      <label className="field">
                        Interface
                        <select
                          aria-label="Interface"
                          value={adapter}
                          onChange={(e) => setAdapter(e.target.value)}
                        >
                          <option value="cli">Interactive terminal</option>
                          {provider === "codex" && (
                            <option value="app-server">
                              App Server · structured tasks
                            </option>
                          )}
                        </select>
                      </label>
                    </div>
                  )}
                  {adapter === "cli" && kind !== "agent" && (
                    <label className="field">
                      Shell profile
                      <select
                        aria-label="Shell profile"
                        value={profile}
                        onChange={(e) => setProfile(e.target.value)}
                      >
                        <option value="powershell">PowerShell 7</option>
                        <option value="windows">Windows PowerShell</option>
                        <option value="cmd">Command Prompt</option>
                        <option value="wsl">WSL</option>
                        <option value="ssh">SSH</option>
                        <option value="custom">Custom executable</option>
                      </select>
                    </label>
                  )}
                  {profile === "custom" &&
                    (kind !== "agent" || provider === "generic") && (
                      <label className="field">
                        Executable path
                        <input
                          value={exe}
                          onChange={(e) => setExe(e.target.value)}
                          placeholder="C:\path\to\program.exe"
                        />
                      </label>
                    )}
                  {["custom", "ssh"].includes(profile) &&
                    (kind !== "agent" || provider === "generic") && (
                      <label className="field">
                        Arguments (JSON array)
                        <input
                          value={args}
                          onChange={(e) => setArgs(e.target.value)}
                          placeholder={'["user@hostname"]'}
                        />
                      </label>
                    )}
                  {kind === "agent" && adapter === "cli" && (
                    <>
                      <label className="toggle-field">
                        <input
                          type="checkbox"
                          checked={cliAutomation}
                          onChange={(e) => setCliAutomation(e.target.checked)}
                        />
                        <span>
                          Automatic CLI delivery
                          <small>
                            Use this instance as a receiving agent. Switch back
                            to manual at any time.
                          </small>
                        </span>
                      </label>
                      <details className="cli-options">
                        <summary>CLI launch options</summary>
                        {provider !== "generic" ? (
                          <label className="field">
                            CLI arguments (JSON array)
                            <input
                              aria-label="CLI arguments"
                              value={cliArgs}
                              onChange={(e) => setCliArgs(e.target.value)}
                              placeholder={'["resume", "--last"]'}
                            />
                          </label>
                        ) : (
                          <label className="field">
                            Ready prompt pattern (regular expression)
                            <input
                              value={readyPattern}
                              onChange={(e) => setReadyPattern(e.target.value)}
                              placeholder="^❯\\s*"
                            />
                            <small>
                              Custom CLIs must support bracketed paste.
                              Completion requires a hook or returning to this
                              prompt.
                            </small>
                          </label>
                        )}
                      </details>
                    </>
                  )}
                  <label className="field">
                    Working directory
                    <div className="path-field">
                      <input
                        value={root}
                        onChange={(e) => setRoot(e.target.value)}
                      />
                      <button
                        aria-label="Choose working directory"
                        onClick={() => void chooseFolder()}
                      >
                        <FolderOpen size={16} />
                      </button>
                    </div>
                    {inheritedCwd && (
                      <span className="cwd-hint">
                        {root === inheritedCwd
                          ? "Opens where this pane's terminal is now"
                          : "Starting in the project folder"}
                        {root !== inheritedCwd && (
                          <button
                            type="button"
                            onClick={() => setRoot(inheritedCwd)}
                          >
                            Open here instead
                          </button>
                        )}
                      </span>
                    )}
                  </label>
                  {kind === "agent" && (
                    <div className="info-box">
                      <Bot size={16} />
                      <span>
                        {adapter === "cli"
                          ? `Launches ${provider === "generic" ? "your custom CLI" : provider} directly. Automatic delivery pastes and submits prompts one at a time. Switch to Manual CLI for approvals, login, or direct interaction; the process keeps running.`
                          : "Codex must be installed and signed in. Starts paused. Orchestrated mode runs queued tasks, with command approvals sent back to you."}
                      </span>
                    </div>
                  )}
                </>
              )}
            </>
          )}
          {m.type === "project" && (
            <>
              <p className="dialog-intro">
                A project keeps its own terminals, nested tabs, tasks, and
                conversation references.
              </p>
              <label className="field">
                Project name
                <input
                  autoFocus
                  value={name}
                  placeholder="My project"
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label className="field">
                Project folder
                <div className="path-field">
                  <input
                    value={root}
                    onChange={(e) => setRoot(e.target.value)}
                  />
                  <button
                    aria-label="Browse project folder"
                    onClick={() => void chooseFolder()}
                  >
                    <FolderOpen size={16} />
                  </button>
                </div>
              </label>
            </>
          )}
          {m.type === "rename" && (
            <label className="field">
              Tab title
              <input
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && name.trim()) {
                    changeLayout((n) =>
                      updateGroup(n, m.groupId, (g) => ({
                        ...g,
                        tabs: g.tabs.map((t) =>
                          t.id === m.tab.id ? { ...t, title: name } : t,
                        ),
                      })),
                    );
                    close();
                  }
                }}
              />
            </label>
          )}
          {m.type === "handoff" && (
            <>
              <p className="dialog-intro">
                Review the exact instruction and choose its recipients. A
                durable task is created for each agent.
              </p>
              <label className="field">
                Instruction
                <textarea
                  className="handoff-text"
                  autoFocus
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              </label>
              <div className="provenance">
                <FileText size={13} />
                {m.source}
              </div>
              <label className="field">Send to</label>
              <div className="recipient-list">
                {agents.map((a) => (
                  <label key={a.id}>
                    <input
                      type="checkbox"
                      checked={targets.includes(a.id)}
                      onChange={(e) =>
                        setTargets(
                          e.target.checked
                            ? [...targets, a.id]
                            : targets.filter((id) => id !== a.id),
                        )
                      }
                    />
                    <Bot size={16} />
                    <span>
                      {a.name}
                      <small>
                        {a.provider} ·{" "}
                        {a.adapter === "app-server"
                          ? a.mode
                          : a.mode === "orchestrated"
                            ? "automatic CLI delivery"
                            : "manual CLI · queue held"}
                      </small>
                    </span>
                  </label>
                ))}
              </div>
            </>
          )}
          {m.type === "recovery" && (
            <>
              <div className="recovery-explanation">
                <ShieldCheck size={24} />
                <div>
                  <strong>Your processes live outside the window.</strong>
                  <p>
                    Closing or crashing this UI leaves terminal hosts running.
                    After a Windows restart, shells can relaunch; commands are
                    never replayed. Review interrupted tasks before retrying.
                  </p>
                </div>
              </div>
              {(data.promptBackups || []).some(
                (b) =>
                  b.projectId === project.id && b.status === "needs-review",
              ) && (
                <div className="saved-input-review">
                  <h3>Recovered prompts</h3>
                  {data.promptBackups
                    .filter(
                      (b) =>
                        b.projectId === project.id &&
                        b.status === "needs-review",
                    )
                    .map((b) => (
                      <details key={b.id}>
                        <summary>
                          {
                            data.sessions.find((s) => s.id === b.sessionId)
                              ?.title
                          }{" "}
                          ·{" "}
                          {b.kind === "queued"
                            ? "Tab-queued follow-up"
                            : b.kind === "draft"
                              ? "Unsent draft"
                              : "Submitted input"}
                        </summary>
                        <pre>{b.text}</pre>
                        <p>{b.detail}</p>
                        <button
                          onClick={() =>
                            void navigator.clipboard
                              .writeText(b.text)
                              .then(() => notify("Saved input copied"))
                              .catch((e) => notify(e.message))
                          }
                        >
                          <Copy size={13} />
                          Copy recovered text
                        </button>
                      </details>
                    ))}
                </div>
              )}
              <div className="recovery-table">
                {data.sessions
                  .filter((s) => s.projectId === project.id)
                  .map((s) => (
                    <div key={s.id}>
                      <span
                        className={
                          "dot " +
                          (s.state === "running"
                            ? "green"
                            : ["error", "interrupted"].includes(s.state)
                              ? "yellow"
                              : "")
                        }
                      />
                      <div>
                        <strong>{s.title}</strong>
                        <small>
                          {s.state} · {s.lastCwd || s.cwd}
                        </small>
                      </div>
                      <select
                        aria-label={`Recovery policy for ${s.title}`}
                        value={s.recovery}
                        onChange={(e) =>
                          void act(async () => {
                            await rpc("session.update", {
                              id: s.id,
                              recovery: e.target.value,
                            });
                            await refresh();
                          })
                        }
                      >
                        <option value="relaunch">Relaunch shell</option>
                        <option value="prompt">Ask me</option>
                        <option value="never">Leave stopped</option>
                      </select>
                      <button
                        onClick={() => {
                          showSession(s);
                          close();
                        }}
                      >
                        View
                      </button>
                      {s.state !== "running" && (
                        <button
                          title="Start fresh shell"
                          aria-label={`Start ${s.title}`}
                          onClick={() =>
                            void act(async () => {
                              await rpc("session.start", { id: s.id });
                              await refresh();
                            })
                          }
                        >
                          <Play size={13} />
                        </button>
                      )}
                    </div>
                  ))}
              </div>
              <div className="info-box">
                Agent CLIs require deliberate resume. Recorded output
                reconstructs the display, not process memory.
              </div>
            </>
          )}
          {m.type === "settings" && (
            <>
              <AppearanceSection data={data} notify={notify} refresh={refresh} />
              <NotificationsSection
                data={data}
                notify={notify}
                refresh={refresh}
              />
              <div className="settings-section">
                <h3>Recovery & storage</h3>
                <p>
                  Workspace database, bounded output replay, and service logs
                  live here:
                </p>
                <code className="data-path">{data.service.dataDir}</code>
                <div className="settings-actions">
                  <button
                    onClick={() =>
                      void act(async () => {
                        const file = await rpc<string>("backup");
                        notify("Consistent SQLite backup saved: " + file);
                      })
                    }
                  >
                    <Download size={14} />
                    Back up database
                  </button>
                  <button onClick={() => setModal({ type: "recovery" })}>
                    <ShieldCheck size={14} />
                    Recovery policies
                  </button>
                  <button
                    title="Copy a version, runtime and log summary for troubleshooting"
                    onClick={() =>
                      void act(async () => {
                        const text = await rpc<string>("diagnostics");
                        await navigator.clipboard.writeText(text);
                        notify("Diagnostics copied to the clipboard.");
                      })
                    }
                  >
                    <Copy size={14} />
                    Copy diagnostics
                  </button>
                </div>
                {isTauri() && (
                  <label className="toggle-field">
                    <input
                      type="checkbox"
                      checked={auto}
                      onChange={(e) => {
                        const enabled = e.target.checked;
                        void act(async () => {
                          await invoke("set_autostart", { enabled });
                          setAuto(enabled);
                        });
                      }}
                    />
                    <span>
                      Start the background service when I sign in
                      <small>
                        Restores eligible shells without opening the UI.
                      </small>
                    </span>
                  </label>
                )}
              </div>
              <div className="settings-section">
                <h3>CLI agent default for this project</h3>
                <label className="toggle-field">
                  <input
                    type="checkbox"
                    aria-label="Automatic CLI delivery by default"
                    disabled={busy}
                    checked={cliAutomation}
                    onChange={(e) => {
                      const value = e.target.checked;
                      setCliAutomation(value);
                      void act(async () => {
                        try {
                          await rpc("project.update", {
                            id: project.id,
                            cliAutomationDefault: value,
                          });
                          await refresh();
                        } catch (error) {
                          setCliAutomation(!value);
                          throw error;
                        }
                      });
                    }}
                  />
                  <span>
                    Automatic delivery for new CLI agents
                    <small>
                      Saved in this project. Each instance has its own
                      Auto-deliver switch; existing instances keep their mode.
                    </small>
                  </span>
                </label>
              </div>
              <div className="settings-section">
                <h3>Keyboard & controls</h3>
                <div className="shortcut-row">
                  <span>New tab in focused pane</span>
                  <kbd>Ctrl T</kbd>
                </div>
                <div className="shortcut-row">
                  <span>Command palette</span>
                  <kbd>Ctrl ⇧ P</kbd>
                </div>
                <div className="shortcut-row">
                  <span>Search activity / focused terminal</span>
                  <kbd>Ctrl ⇧ F</kbd>
                </div>
                <div className="shortcut-row">
                  <span>Switch nested tab</span>
                  <kbd>Alt 1…9</kbd>
                </div>
                <div className="shortcut-row">
                  <span>Next / previous tab</span>
                  <kbd>Ctrl Tab · Ctrl ⇧ Tab</kbd>
                </div>
                <div className="shortcut-row">
                  <span>Move focus between panes</span>
                  <kbd>Ctrl Alt ← → ↑ ↓</kbd>
                </div>
                <div className="shortcut-row">
                  <span>Rename focused tab / open tab menu</span>
                  <kbd>F2 · ⇧ F10</kbd>
                </div>
                <div className="shortcut-row">
                  <span>Terminal text size</span>
                  <kbd>Ctrl + · Ctrl − · Ctrl 0</kbd>
                </div>
                <div className="shortcut-row">
                  <span>Copy / paste in terminal</span>
                  <kbd>Ctrl ⇧ C / V</kbd>
                </div>
                <div className="shortcut-row">
                  <span>Agent composer</span>
                  <kbd>Enter · ⇧ Enter · Ctrl Enter</kbd>
                </div>
                <p>
                  Enter sends a prompt; Shift+Enter adds a line; Ctrl+Enter
                  holds it in the workspace queue. Right-click, double-click or
                  press F2 on a tab to rename it, and Shift+F10 opens the same
                  menu without a mouse. Drag tabs between panes to move them.
                  Drag a divider to resize; arrow keys work when it is focused.
                </p>
              </div>
              <div className="settings-section">
                <h3>Agent tools via MCP</h3>
                <p>
                  A scoped credential lets an agent use durable tasks and
                  messages. Draw directed connections to grant permissions.
                  Rotating a credential revokes the previous one.
                </p>
                <div className="settings-actions">
                  <select
                    aria-label="MCP agent"
                    value={mcpAgent || agents[0]?.id || ""}
                    onChange={(e) => setMcpAgent(e.target.value)}
                  >
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                  <button
                    disabled={!agents.length}
                    onClick={() =>
                      void act(async () => {
                        const config = await rpc("agent.token", {
                          id: mcpAgent || agents[0].id,
                        });
                        await navigator.clipboard.writeText(
                          JSON.stringify(
                            {
                              mcpServers: {
                                termsanity: {
                                  type: "http",
                                  url: config.url,
                                  headers: {
                                    Authorization: "Bearer " + config.token,
                                  },
                                },
                              },
                            },
                            null,
                            2,
                          ),
                        );
                        notify(
                          "Scoped MCP JSON copied. Store it privately in your CLI configuration.",
                        );
                      })
                    }
                  >
                    <Copy size={14} />
                    Rotate &amp; copy MCP JSON
                  </button>
                </div>
              </div>
              <RetentionSection data={data} notify={notify} refresh={refresh} />
              <PrivacySection data={data} notify={notify} refresh={refresh} />
              <ChatSourcesSection
                data={data}
                notify={notify}
                refresh={refresh}
              />
              <div className="settings-section">
                <h3>Local by default</h3>
                <p>
                  No cloud account is needed for shells, notes, and logs. Agent
                  CLIs use your own provider credentials. Planning references
                  open in your browser. API billing is separate from ChatGPT
                  subscriptions.
                </p>
                <p>
                  Terminal output replay is bounded to 512 KiB per session.
                  Recognized token patterns are redacted; output may still
                  contain sensitive information. Keystrokes are not recorded.
                </p>
              </div>
            </>
          )}
          {m.type === "yaml" && (
            <>
              <p className="dialog-intro">
                Export this workspace, or import a layout and connections into
                the same project. Sessions and agent identities must already
                exist.
              </p>
              <div className="settings-actions">
                <button
                  onClick={() =>
                    void act(async () => {
                      setYaml(
                        await rpc("yaml.export", { projectId: project.id }),
                      );
                      setPreview(null);
                    })
                  }
                >
                  <Download size={14} />
                  Load current export
                </button>
                <button
                  disabled={!yaml}
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(yaml)
                      .then(() => notify("Workspace YAML copied"))
                  }
                >
                  <Copy size={14} />
                  Copy YAML
                </button>
                <button
                  disabled={!yaml}
                  onClick={() => {
                    const url = URL.createObjectURL(
                      new Blob([yaml], { type: "application/yaml" }),
                    );
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = project.name + ".yaml";
                    a.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                  }}
                >
                  <Download size={14} />
                  Save file
                </button>
              </div>
              <textarea
                className="yaml-editor"
                aria-label="Workspace YAML"
                value={yaml}
                placeholder="Load an export, or paste workspace YAML here…"
                onChange={(e) => {
                  setYaml(e.target.value);
                  setPreview(null);
                }}
              />
              {preview && (
                <div className="info-box">
                  Ready to update {preview.name}: replace its pane layout and{" "}
                  {preview.connections} directed connections. Existing sessions
                  stay in place.
                </div>
              )}
            </>
          )}
          {error && (
            <div className="form-error" role="alert">
              <AlertTriangle size={14} />
              {error}
            </div>
          )}
        </div>
        {m.type !== "palette" && (
          <div className="dialog-footer">
            <button onClick={close}>
              {["settings", "recovery"].includes(m.type) ? "Done" : "Cancel"}
            </button>
            <span className="spacer" />
            {m.type === "new" && (
              <button
                className="primary"
                disabled={busy || (profile === "custom" && !exe.trim())}
                onClick={() => void act(create)}
              >
                <Plus size={14} />
                {busy
                  ? "Creating…"
                  : "Add " + (kind === "agent" ? "agent" : "tab")}
              </button>
            )}
            {m.type === "project" && (
              <button
                className="primary"
                disabled={busy || !name.trim() || !root.trim()}
                onClick={() =>
                  void act(async () => {
                    const created = await rpc<Project>("project.create", {
                      name,
                      root,
                    });
                    await refresh();
                    onProjectOpen(created.id);
                    const first = groups(created.layout)[0];
                    close();
                    // The project starts empty; the first tool is the user's pick.
                    if (first)
                      setModal({
                        type: "new",
                        groupId: first.id,
                        kind: "terminal",
                      });
                  })
                }
              >
                <FolderOpen size={14} />
                Create workspace
              </button>
            )}
            {m.type === "rename" && (
              <button
                className="primary"
                disabled={!name.trim()}
                onClick={() => {
                  changeLayout((n) =>
                    updateGroup(n, m.groupId, (g) => ({
                      ...g,
                      tabs: g.tabs.map((t) =>
                        t.id === m.tab.id ? { ...t, title: name } : t,
                      ),
                    })),
                  );
                  if (m.tab.subjectId)
                    void rpc("session.update", {
                      id: m.tab.subjectId,
                      title: name,
                    }).catch((e) => notify(e.message));
                  close();
                }}
              >
                Save title
              </button>
            )}
            {m.type === "handoff" && (
              <button
                className="primary"
                disabled={busy || !text.trim() || !targets.length}
                onClick={() =>
                  void act(async () => {
                    await Promise.all(
                      targets.map((assigneeId) =>
                        rpc("task.create", {
                          projectId: project.id,
                          assigneeId,
                          instructions: text,
                          idempotencyKey: idempotency.current + assigneeId,
                          source: m.source,
                        }),
                      ),
                    );
                    notify(
                      `${targets.length} task${targets.length === 1 ? "" : "s"} queued with provenance`,
                    );
                    close();
                  })
                }
              >
                <ArrowUpRight size={14} />
                {busy
                  ? "Queuing…"
                  : `Queue ${targets.length || ""} task${targets.length === 1 ? "" : "s"}`}
              </button>
            )}
            {m.type === "yaml" && (
              <button
                className="primary"
                disabled={busy || !yaml}
                onClick={() =>
                  void act(async () => {
                    if (!preview)
                      setPreview(await rpc("yaml.preview", { yaml }));
                    else {
                      await rpc("yaml.import", {
                        yaml,
                        revision: preview.revision,
                      });
                      await refresh();
                      notify("Layout and connections imported");
                      close();
                    }
                  })
                }
              >
                {preview ? "Apply reviewed import" : "Preview import"}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
