import { randomUUID as id } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import type { Group } from "../src/types";
import type { Store } from "./storage";
/**
 * A new project starts as one empty pane. Opening a shell or an agent is the
 * user's first choice, not a default this function makes for them.
 */
export function makeProject(
  store: Store,
  name: string,
  root: string,
  scratch = false,
) {
  if (!existsSync(root) || !statSync(root).isDirectory())
    throw new Error("Project folder does not exist or is not a directory");
  const projectId = id();
  const layout: Group = { id: id(), type: "group", tabs: [], active: "" };
  const project = {
    id: projectId,
    name,
    root,
    layout,
    revision: 0,
    notes: "",
    cliAutomationDefault: false,
    scratch: scratch || undefined,
  };
  store.put("project", project);
  store.event(projectId, "project.created", `Created ${name} at ${root}`);
  return project;
}
