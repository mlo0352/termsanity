import { join, resolve } from "node:path";
import { mkdirSync } from "node:fs";
import type { Project } from "../src/types";
import type { Store } from "./storage";
import { makeProject } from "./seed";
import { relatedProjects } from "../src/project-tree";
export { relatedProjects };

export function ensureScratchpad(store: Store, dir: string): Project {
  const existing = store.all<Project>("project").find((p) => p.scratch);
  if (existing) return existing;
  const root = join(resolve(dir), "scratch", "workspace");
  mkdirSync(root, { recursive: true });
  return makeProject(store, "Scratchpad", root, true);
}

export function validateParent(
  store: Store,
  id: string,
  parentId?: string | null,
) {
  if (!parentId) return;
  const seen = new Set([id]);
  let parent: Project | undefined = store.get<Project>("project", parentId);
  for (let depth = 0; parent; depth++) {
    if (parent.scratch) throw new Error("Scratchpad stays outside projects");
    if (seen.has(parent.id)) throw new Error("A project cannot contain itself");
    if (depth >= 12) throw new Error("Maximum sub-project depth reached");
    seen.add(parent.id);
    parent = parent.parentId
      ? store.get<Project>("project", parent.parentId)
      : undefined;
  }
}
