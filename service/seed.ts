import { randomUUID as id } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Group, Tab } from "../src/types";
import type { Store } from "./storage";
export function makeProject(store: Store, name: string, root: string) {
  if (!existsSync(root) || !statSync(root).isDirectory())
    throw new Error("Project folder does not exist or is not a directory");
  const projectId = id();
  const tab = (kind: Tab["kind"], title: string, subjectId?: string): Tab => ({
    id: id(),
    kind,
    title,
    subjectId,
  });
  const group = (tabs: Tab[]): Group => ({
    id: id(),
    type: "group",
    tabs,
    active: tabs[0]?.id || "",
  });
  const shell = join(
    process.env.ProgramFiles || "C:\\Program Files",
    "PowerShell",
    "7",
    "pwsh.exe",
  );
  const executable = existsSync(shell) ? shell : "powershell.exe";
  const terminalId = id();
  store.put("session", {
    id: terminalId,
    projectId,
    title: "PowerShell",
    executable,
    args: [],
    cwd: root,
    state: "stopped",
    recovery: "relaunch",
  });
  const layout = group([tab("terminal", "PowerShell", terminalId)]);
  const project = {
    id: projectId,
    name,
    root,
    layout,
    revision: 0,
    notes: "",
    cliAutomationDefault: false,
  };
  store.put("project", project);
  store.event(projectId, "project.created", `Created ${name} at ${root}`);
  return project;
}
