import type { PaneKind } from "./types";
export type TemplateTab = {
  kind: PaneKind;
  label?: string;
  provider?: "codex" | "claude" | "opencode" | "freebuff" | "free-pi";
  shell?: "powershell" | "cmd";
  browser?: "chrome" | "edge";
};
export type TemplateLayout =
  | { type: "group"; tabs: TemplateTab[]; active: number }
  | {
      type: "split";
      direction: "row" | "column";
      ratio: number;
      children: [TemplateLayout, TemplateLayout];
    };
export type WorkspaceTemplate = {
  format: "termsanity.workspace-template";
  version: 1;
  name: string;
  layout: TemplateLayout;
};
export type TemplatePreview = {
  name: string;
  digest: string;
  panes: number;
  tabs: number;
  agents: number;
  browsers: number;
  providers: string[];
};
