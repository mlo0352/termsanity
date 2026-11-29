import { randomUUID, createHash } from "node:crypto";
import { join, isAbsolute } from "node:path";
import { writeFileSync, renameSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { Store, redact } from "./storage";
import { makeProject } from "./seed";
import { directory, shellProfiles } from "./environment";
import type {
  Layout,
  Project,
  Session,
  Agent,
  Browser,
  PaneKind,
} from "../src/types";
import type {
  TemplateLayout,
  TemplateTab,
  WorkspaceTemplate,
  TemplatePreview,
} from "../src/template-types";
const kinds = [
  "terminal",
  "agent",
  "chat",
  "logs",
  "events",
  "tasks",
  "graph",
  "notes",
  "browser",
  "test",
  "diagnostics",
] as const;
const providers = [
  "codex",
  "claude",
  "opencode",
  "freebuff",
  "free-pi",
] as const;
const tab = z
  .object({
    kind: z.enum(kinds),
    label: z.string().min(1).max(120).optional(),
    provider: z.enum(providers).optional(),
    shell: z.enum(["powershell", "cmd"]).optional(),
    browser: z.enum(["chrome", "edge"]).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if ((value.kind === "agent") !== !!value.provider)
      ctx.addIssue({
        code: "custom",
        message: "Agent tabs need a supported provider.",
      });
    if (value.shell && value.kind !== "terminal")
      ctx.addIssue({
        code: "custom",
        message: "Shell profiles only belong to terminals.",
      });
    if (value.browser && value.kind !== "browser")
      ctx.addIssue({
        code: "custom",
        message: "Browser types only belong to browser panes.",
      });
  });
const layout: z.ZodType<TemplateLayout> = z.lazy(() =>
  z.union([
    z
      .object({
        type: z.literal("group"),
        tabs: z.array(tab).max(100),
        active: z.number().int().min(0),
      })
      .strict()
      .refine((g) => g.active < Math.max(1, g.tabs.length)),
    z
      .object({
        type: z.literal("split"),
        direction: z.enum(["row", "column"]),
        ratio: z.number().min(0.1).max(0.9),
        children: z.tuple([layout, layout]),
      })
      .strict(),
  ]),
);
const schema = z
  .object({
    format: z.literal("termsanity.workspace-template"),
    version: z.literal(1),
    name: z.string().trim().min(1).max(80),
    layout,
  })
  .strict();
function limits(root: any) {
  const pending = [{ node: root, depth: 0 }];
  let panes = 0,
    tabs = 0,
    nodes = 0;
  while (pending.length) {
    const { node, depth } = pending.pop()!;
    if (++nodes > 63 || depth > 12)
      throw new Error("Templates support up to 32 panes and 12 nested splits.");
    if (node?.type === "group") {
      panes++;
      tabs += Array.isArray(node.tabs) ? node.tabs.length : 0;
    }
    if (node?.type === "split" && Array.isArray(node.children)) {
      if (node.children.length !== 2)
        throw new Error("Each split needs two panes.");
      for (const child of node.children)
        pending.push({ node: child, depth: depth + 1 });
    }
    if (tabs > 256 || panes > 32)
      throw new Error("Templates support up to 32 panes and 256 tabs.");
  }
}
export function parseTemplate(text: string): WorkspaceTemplate {
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > 256 * 1024)
    throw new Error("Templates must be smaller than 256 KiB.");
  let value: any;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(
      "Choose a TermSanity template JSON file, or paste its contents.",
    );
  }
  if (value?.format !== "termsanity.workspace-template" || value.version !== 1)
    throw new Error("This is not a supported TermSanity workspace template.");
  limits(value.layout);
  const result = schema.safeParse(value);
  if (!result.success)
    throw new Error(
      "Invalid template. Only supported tools, layout and optional labels are accepted. Commands, paths and permissions cannot be imported.",
    );
  return result.data;
}
export function previewTemplate(text: string): TemplatePreview {
  const template = parseTemplate(text);
  let panes = 0,
    tabs = 0,
    agents = 0,
    browsers = 0;
  const names = new Set<string>();
  const walk = (node: TemplateLayout) => {
    if (node.type === "split") {
      node.children.forEach(walk);
      return;
    }
    panes++;
    tabs += node.tabs.length;
    for (const t of node.tabs) {
      if (t.kind === "agent") {
        agents++;
        names.add(t.provider!);
      }
      if (t.kind === "browser") browsers++;
    }
  };
  walk(template.layout);
  return {
    name: template.name,
    digest: createHash("sha256").update(JSON.stringify(template)).digest("hex"),
    panes,
    tabs,
    agents,
    browsers,
    providers: [...names],
  };
}
const titles: Record<PaneKind, string> = {
  terminal: "Terminal",
  agent: "Agent",
  chat: "Planning",
  logs: "Logs",
  events: "Activity",
  tasks: "Tasks",
  graph: "Connections",
  notes: "Notes",
  browser: "Browser",
  test: "Tests",
  diagnostics: "Problems",
};
export function exportTemplate(
  store: Store,
  projectId: string,
  name: string,
  includeLabels = false,
) {
  const project = store.get<Project>("project", projectId);
  let converted = 0;
  const transform = (node: Layout): TemplateLayout => {
    if (node.type === "split")
      return {
        type: "split",
        direction: node.direction,
        ratio: node.ratio,
        children: node.children.map(transform) as [
          TemplateLayout,
          TemplateLayout,
        ],
      };
    const tabs = node.tabs.map((t) => {
      const result: TemplateTab = { kind: t.kind };
      if (includeLabels) result.label = redact(t.title).slice(0, 120);
      if (t.kind === "agent") {
        const session = t.subjectId
          ? store.get<Session>("session", t.subjectId)
          : undefined;
        const agent = session?.agentId
          ? store.get<Agent>("agent", session.agentId)
          : undefined;
        if (agent && providers.includes(agent.provider as any))
          result.provider = agent.provider as TemplateTab["provider"];
        else {
          result.kind = "terminal";
          converted++;
        }
      }
      if (result.kind === "terminal") {
        const session = t.subjectId
          ? store.get<Session>("session", t.subjectId)
          : undefined;
        result.shell = /(?:^|[\\/])cmd(?:\.exe)?$/i.test(
          session?.executable || "",
        )
          ? "cmd"
          : "powershell";
        if (
          t.kind !== "agent" &&
          session &&
          !/(?:^|[\\/])(?:cmd|pwsh|powershell)(?:\.exe)?$/i.test(
            session.executable,
          )
        )
          converted++;
      }
      if (result.kind === "browser") {
        const browser = t.subjectId
          ? store.get<Browser>("browser", t.subjectId)
          : undefined;
        result.browser = browser?.browser || "edge";
      }
      return result;
    });
    return {
      type: "group",
      tabs,
      active: Math.max(
        0,
        node.tabs.findIndex((t) => t.id === node.active),
      ),
    };
  };
  const definition: WorkspaceTemplate = {
    format: "termsanity.workspace-template",
    version: 1,
    name: name.trim() || "Workspace template",
    layout: transform(project.layout),
  };
  const text = JSON.stringify(definition, null, 2) + "\n";
  return { text, preview: previewTemplate(text), converted };
}
export function importTemplate(
  store: Store,
  dir: string,
  p: {
    text: string;
    root: string;
    name?: string;
    digest: string;
    requestId: string;
  },
) {
  const preview = previewTemplate(p.text);
  if (preview.digest !== p.digest)
    throw new Error("The template changed after review. Preview it again.");
  if (!isAbsolute(p.root) || !directory(p.root))
    throw new Error(
      "Choose an existing absolute working folder for the new workspace.",
    );
  const template = parseTemplate(p.text),
    shell = shellProfiles(),
    mainShell =
      shell.find((s) => s.id === "powershell")?.executable || "powershell.exe";
  return store.transaction(() => {
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([preview.digest, p.root, p.name || template.name]))
      .digest("hex");
    const previous = store.db
      .prepare(
        "SELECT json FROM resources WHERE kind='template-request' AND id=?",
      )
      .get(p.requestId) as any;
    if (previous) {
      const record = JSON.parse(previous.json);
      if (record.fingerprint !== fingerprint)
        throw new Error(
          "This import request was already used. Review the template again.",
        );
      return store.get<Project>("project", record.targetId);
    }
    const project = makeProject(store, p.name?.trim() || template.name, p.root);
    const convert = (node: TemplateLayout): Layout => {
      if (node.type === "split")
        return {
          id: randomUUID(),
          type: "split",
          direction: node.direction,
          ratio: node.ratio,
          children: node.children.map(convert) as [Layout, Layout],
        };
      const tabs = node.tabs.map((t) => {
        const id = randomUUID(),
          title =
            t.label ||
            (t.kind === "agent" ? `${t.provider} agent` : titles[t.kind]);
        let subjectId: string | undefined;
        if (t.kind === "terminal" || t.kind === "agent") {
          subjectId = randomUUID();
          const agentId = t.kind === "agent" ? randomUUID() : undefined;
          store.put("session", {
            id: subjectId,
            projectId: project.id,
            title,
            cwd: p.root,
            executable:
              t.shell === "cmd"
                ? shell.find((s) => s.id === "cmd")?.executable || "cmd.exe"
                : mainShell,
            args: [],
            state: "stopped",
            recovery: "prompt",
            agentId,
            ...(t.provider ? { provider: t.provider, adapter: "cli" } : {}),
          });
          if (agentId)
            store.put("agent", {
              id: agentId,
              projectId: project.id,
              name: title,
              provider: t.provider,
              terminalId: subjectId,
              role: "",
              mode: "human_takeover",
              adapter: "cli",
            });
        }
        if (t.kind === "browser") {
          subjectId = randomUUID();
          store.put("browser", {
            id: subjectId,
            projectId: project.id,
            name: title,
            browser: t.browser || "edge",
            profileDir: join(dir, "browsers", subjectId),
            url: "about:blank",
            state: "stopped",
            agentic: false,
            extensions: false,
            hosts: [],
          });
        }
        if (t.kind === "logs") {
          subjectId = randomUUID();
          store.put("log", { id: subjectId, projectId: project.id, path: "" });
        }
        return {
          id,
          kind: t.kind,
          title,
          ...(subjectId ? { subjectId } : {}),
          ...(t.kind === "diagnostics" ? { deferred: true } : {}),
        };
      });
      return {
        id: randomUUID(),
        type: "group",
        tabs,
        active: tabs[node.active]?.id || "",
      };
    };
    const result = {
      ...project,
      layout: convert(template.layout),
      testRunOnOpen: false,
      cliAutomationDefault: false,
    };
    store.put("project", result);
    store.put("template-request", {
      id: p.requestId,
      projectId: "",
      fingerprint,
      targetId: project.id,
    });
    store.event(
      project.id,
      "template.imported",
      "Created a workspace from a reviewed template. Tools are stopped; no commands or connections were imported.",
    );
    return result;
  });
}
const group = (tabs: TemplateTab[]): TemplateLayout => ({
  type: "group",
  tabs,
  active: 0,
});
export const STARTER_TEMPLATES: WorkspaceTemplate[] = [
  {
    format: "termsanity.workspace-template",
    version: 1,
    name: "Shell & notes",
    layout: group([{ kind: "terminal" }, { kind: "notes" }]),
  },
  {
    format: "termsanity.workspace-template",
    version: 1,
    name: "Agent workbench",
    layout: {
      type: "split",
      direction: "row",
      ratio: 0.55,
      children: [
        group([{ kind: "terminal" }, { kind: "test" }, { kind: "notes" }]),
        group([
          { kind: "agent", provider: "codex", label: "Builder" },
          { kind: "agent", provider: "codex", label: "Reviewer" },
        ]),
      ],
    },
  },
  {
    format: "termsanity.workspace-template",
    version: 1,
    name: "Development desk",
    layout: {
      type: "split",
      direction: "row",
      ratio: 0.65,
      children: [
        group([{ kind: "terminal" }, { kind: "test" }]),
        {
          type: "split",
          direction: "column",
          ratio: 0.6,
          children: [
            group([
              { kind: "agent", provider: "codex" },
              { kind: "diagnostics" },
            ]),
            group([{ kind: "logs" }, { kind: "notes" }]),
          ],
        },
      ],
    },
  },
];
export function saveTemplateFile(path: string, text: string) {
  parseTemplate(text);
  if (
    !isAbsolute(path) ||
    !path.toLowerCase().endsWith(".json") ||
    !directory(dirname(path))
  )
    throw new Error("Choose a JSON file in an existing folder.");
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporary, text, { flag: "wx", mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    try {
      unlinkSync(temporary);
    } catch {}
  }
  return true;
}
