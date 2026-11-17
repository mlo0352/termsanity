export type PaneKind =
  | "terminal"
  | "agent"
  | "chat"
  | "logs"
  | "events"
  | "tasks"
  | "graph"
  | "notes";
export type Tab = {
  id: string;
  kind: PaneKind;
  title: string;
  subjectId?: string;
};
export type Group = { id: string; type: "group"; tabs: Tab[]; active: string };
export type Split = {
  id: string;
  type: "split";
  direction: "row" | "column";
  ratio: number;
  children: [Layout, Layout];
};
export type Layout = Group | Split;
export type SavedLayout = {
  id: string;
  projectId: string;
  name: string;
  layout: Layout;
  updatedAt: string;
};
export type Project = {
  cliAutomationDefault?: boolean;
  id: string;
  name: string;
  root: string;
  layout: Layout;
  revision: number;
  notes: string;
  graphPositions?: Record<string, { x: number; y: number }>;
};
export type Session = {
  cliArgs?: string[];
  activity?: CliActivity;
  launch?: "codex" | "claude" | "opencode" | "freebuff" | "generic";
  cli?: CliStatus;
  id: string;
  projectId: string;
  title: string;
  executable: string;
  args: string[];
  cwd: string;
  lastCwd?: string;
  state: string;
  recovery: "relaunch" | "prompt" | "never";
  agentId?: string;
  restarted?: boolean;
  error?: string;
  pid?: number;
  owner?: string;
  exitCode?: number;
};
export type CliActivity = {
  provider?: "codex" | "claude" | "opencode" | "freebuff" | "generic";
  state: "working" | "idle" | "attention" | "unknown";
  detail: string;
  observedAt: string;
  protectedInput: boolean;
};
export type PromptBackup = {
  id: string;
  projectId: string;
  sessionId: string;
  text: string;
  kind: "queued" | "submitted" | "draft";
  status: "queued" | "submitted" | "completed" | "needs-review" | "dismissed";
  createdAt: string;
  detail?: string;
};
export type ComposerDraft = {
  id: string;
  projectId: string;
  text: string;
  attachments?: Attachment[];
  requestId: string;
  updatedAt: string;
};
export type Agent = {
  cliReadyPattern?: string;
  id: string;
  projectId: string;
  name: string;
  provider: "codex" | "claude" | "opencode" | "freebuff" | "generic";
  terminalId: string;
  role: string;
  mode: "human_takeover" | "orchestrated" | "paused" | "read_only";
  nativeSessionId?: string;
  adapter?: "cli" | "app-server";
  state?: string;
};
export type Task = {
  requester?: string;
  deliveryId?: string;
  id: string;
  projectId: string;
  assigneeId: string;
  instructions: string;
  status: string;
  createdAt: string;
  source: string;
  result?: string;
};
export type CliStatus = {
  version: 1;
  epoch: string;
  state:
    | "starting"
    | "ready"
    | "busy"
    | "attention"
    | "draft"
    | "unknown"
    | "exited";
  detail: string;
  automation: boolean;
  processKind: "shell" | "agent-cli";
  activeDeliveryId?: string;
};
export type Delivery = {
  id: string;
  projectId: string;
  agentId: string;
  kind: "task" | "message";
  taskId?: string;
  messageId?: string;
  text: string;
  actor: string;
  status:
    | "queued"
    | "sending"
    | "delivered"
    | "completed"
    | "failed"
    | "uncertain"
    | "cancelled";
  createdAt: string;
  order: number;
  hostEpoch?: string;
  error?: string;
  result?: string;
  deliveredAt?: string;
  completedAt?: string;
};
export type AgentMessage = {
  id: string;
  projectId: string;
  to: string;
  source: string;
  text: string;
  createdAt: string;
  status: Delivery["status"];
  deliveryId: string;
  reply?: string;
};
export type Event = {
  seq: number;
  id: string;
  projectId: string;
  type: string;
  actor: string;
  target?: string;
  taskId?: string;
  text: string;
  at: string;
};
export type ChatNote = {
  id: string;
  projectId: string;
  text: string;
  url?: string;
  source: string;
  at: string;
};
export type Edge = {
  id: string;
  source: string;
  target: string;
  capabilities: string[];
};
export type ThemeMode = "dark" | "light" | "system";
export type Settings = {
  theme: ThemeMode;
  notifications: {
    enabled: boolean;
    toast: boolean;
    sound: boolean;
    soundPath: string;
    soundRepeat: number;
    autoOpenNeedsYou: boolean;
    channels: { push: boolean; email: boolean; sms: boolean };
    email: string;
    phone: string;
  };
  terminal: { fontSize: number };
  retention: { days: number; chatDays: number };
  chatIndex: { enabled: boolean; sources: Record<string, boolean> };
  privacy: { requirePassword: boolean };
};
export type VaultStatus = { configured: boolean; unlocked: boolean };
export type Attachment = {
  path: string;
  name: string;
  kind: "image" | "file";
};
export type OutboxItem = {
  id: string;
  projectId: string;
  sessionId: string;
  text: string;
  attachments: Attachment[];
  status: "queued" | "sending" | "sent" | "interrupted" | "dismissed";
  createdAt: string;
  updatedAt: string;
  error?: string;
};
export type OutputHit = {
  sessionId: string;
  projectId: string;
  title: string;
  line: number;
  text: string;
  before: string;
  after: string;
  live: boolean;
};
export type ChatHit = {
  id: string;
  source: string;
  sourceName: string;
  path: string;
  title: string;
  at: string;
  snippet: string;
  score: number;
};
export type ChatSourceInfo = {
  id: string;
  name: string;
  available: boolean;
  roots: string[];
  documents: number;
};
export type SummaryFile = {
  path: string;
  status: string;
  added: number | null;
  removed: number | null;
};
export type ChangeSummary = {
  available: boolean;
  reason?: string;
  root: string;
  branch?: string;
  ahead?: number;
  behind?: number;
  files: SummaryFile[];
  untracked: number;
  insertions: number;
  deletions: number;
  dirty: boolean;
  head?: string;
};
export type Snapshot = {
  settings: Settings;
  vault: VaultStatus;
  outbox: OutboxItem[];
  nativeDrafts: {
    id: string;
    projectId: string;
    text: string;
    updatedAt: string;
  }[];
  promptBackups: PromptBackup[];
  composerDrafts: ComposerDraft[];
  deliveries: Delivery[];
  messages: AgentMessage[];
  savedLayouts: SavedLayout[];
  projects: Project[];
  sessions: Session[];
  agents: Agent[];
  tasks: Task[];
  events: Event[];
  chats: ChatNote[];
  edges: Edge[];
  logs: { id: string; projectId: string; path: string }[];
  approvals: {
    id: string;
    agentId: string;
    projectId: string;
    text: string;
    at: string;
  }[];
  service: { pid: number; startedAt: string; dataDir: string };
};
