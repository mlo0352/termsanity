export type SetupCheck = {
  id: string;
  name: string;
  group: "core" | "shell" | "agent" | "project";
  status: "ready" | "missing" | "error";
  required: boolean;
  detail: string;
  path?: string;
  version?: string;
  url?: string;
  managed?: boolean;
};
export type ShellProfile = {
  id: string;
  label: string;
  executable?: string;
  available: boolean;
};
export type SetupReport = {
  version: string;
  at: string;
  ready: boolean;
  checks: SetupCheck[];
  shells: ShellProfile[];
};
export type InstallJob = {
  id: string;
  tool: "codex";
  state: "installing" | "ready" | "failed" | "cancelled" | "interrupted";
  phase: string;
  version?: string;
  startedAt: string;
  updatedAt: string;
  detail: string;
  output: string;
};
