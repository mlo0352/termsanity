import type { Project } from "./types";

/** Projects may communicate along their ancestry, never through scratchpad. */
export function relatedProjects(projects: Project[], a: string, b: string) {
  if (a === b) return true;
  const byId = new Map(projects.map((p) => [p.id, p]));
  if (byId.get(a)?.scratch || byId.get(b)?.scratch) return false;
  const ancestor = (child: string, parent: string) => {
    const seen = new Set<string>();
    while (byId.get(child)?.parentId && !seen.has(child)) {
      seen.add(child);
      child = byId.get(child)!.parentId!;
      if (child === parent) return true;
    }
    return false;
  };
  return ancestor(a, b) || ancestor(b, a);
}

export function projectTrail(projects: Project[], id: string): string {
  const names: string[] = [],
    seen = new Set<string>();
  let p = projects.find((p) => p.id === id);
  while (p && !seen.has(p.id)) {
    seen.add(p.id);
    names.unshift(p.name);
    p = projects.find((parent) => parent.id === p!.parentId);
  }
  return names.join(" / ");
}
