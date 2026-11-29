export type PaneKind =
  | "terminal"
  | "agent"
  | "chat"
  | "logs"
  | "events"
  | "tasks"
  | "graph"
  | "notes"
  | "browser"
  | "test"
  | "diagnostics";
export type BrowserKind = "chrome" | "edge";
export type BrowserShot = { id: string; path: string; url: string; at: string };
export type BrowserDownload = {
  id: string;
  name: string;
  url: string;
  path: string;
  state: "inProgress" | "completed" | "canceled";
  receivedBytes: number;
  totalBytes: number;
};
export type BrowserAssets = {
  shots: BrowserShot[];
  downloads: BrowserDownload[];
  chooser?: { token: string; multiple: boolean };
};
export type Browser = {
  id: string;
  projectId: string;
  name: string;
  browser: BrowserKind;
  /** Profile this pane owns, under the workspace data folder. */
  profileDir: string;
  /** Optional existing Chrome/Edge profile folder to run on instead. */
  userDataDir?: string;
  /** Run that profile's extensions. Off by default: they see every page. */
  extensions?: boolean;
  agentic: boolean;
  agentId?: string;
  /** Sites an agent may open. Empty means the pane is not restricted yet. */
  hosts?: string[];
  url: string;
  /** Display scale the browser renders at, so screencast text stays sharp. */
  scale?: number;
  state: "starting" | "running" | "stopped" | "error";
  pid?: number;
  error?: string;
  detail?: string;
};
export type TestScript = {
  name: string;
  manager: "npm" | "pnpm" | "yarn" | "bun";
  command: string;
};
export type TestRun = {
  id: string;
  projectId: string;
  script: string;
  command: string;
  state: "running" | "passed" | "failed" | "stopped" | "error";
  exitCode?: number;
  startedAt: string;
  finishedAt?: string;
  /** Captured stdout and stderr; only the tail of a huge run is kept. */
  output: string;
  truncated: boolean;
  error?: string;
  pid?: number;
};
export type Diagnostic = {
  path: string;
  line: number;
  column: number;
  severity: "error" | "warning" | "info" | "hint";
  message: string;
  source?: string;
  code?: string;
};
export type CodeLocation = {
  path: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
};
export type CodeSymbol = CodeLocation & {
  name: string;
  kind: string;
  children: CodeSymbol[];
};
export type CodeHover = CodeLocation & { text: string };
export type DiagnosticFile = {
  path: string;
  relative: string;
  diagnostics: Diagnostic[];
};
export type LspServerInfo = {
  language: string;
  label: string;
  origin: string;
  state: "starting" | "ready" | "error";
  detail: string;
  diagnostics: number;
};
export type LspStatus = {
  state: "starting" | "scanning" | "ready" | "missing" | "error";
  detail: string;
  servers: LspServerInfo[];
  missing: { language: string; label: string; reason: string }[];
  files: number;
  diagnostics: number;
  scannedAt?: string;
  scanning?: { done: number; total: number };
};
export type ProjectDiagnostics = {
  status: LspStatus;
  files: DiagnosticFile[];
  totals: { error: number; warning: number; info: number; hint: number };
  truncated: boolean;
};
export type Tab = {
  id: string;
  kind: PaneKind;
  title: string;
  subjectId?: string;
  deferred?: boolean;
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
  testRunOnOpen?: boolean;
  smokeScript?: string;
  cliAutomationDefault?: boolean;
  id: string;
  name: string;
  root: string;
  layout: Layout;
  revision: number;
  notes: string;
  graphPositions?: Record<string, { x: number; y: number }>;
  /**
   * A scratchpad is a project whose folder belongs to TermSanity instead of
   * being chosen. Its tabs can be moved into a real project, which migrates
   * their files out of the data folder.
   */
  scratch?: boolean;
  parentId?: string;
};
export type Session = {
  conversationCount?: number;
  conversationNotice?: string;
  identityWarning?: string;
  conversation?: {
    nativeId: string;
    provider: string;
    verifiedAt?: string;
    selectedAt?: string;
  };
  resumeRequest?: {
    nativeId: string;
    at: string;
    state: "requested" | "confirmed" | "mismatch";
  };
  recoveryNotice?: {
    id: string;
    at: string;
    detail: string;
    nativeId?: string;
    acknowledgedAt?: string;
  };
  everLaunched?: boolean;
  tools?: {
    state: "configured" | "connected" | "unsupported" | "error";
    detail: string;
    version?: string;
    connectedAt?: string;
    lastCall?: { name: string; at: string };
  };
  cliArgs?: string[];
  terminalFontSize?: number | null;
  compactTerminal?: boolean;
  activity?: CliActivity;
  launch?: "codex" | "claude" | "opencode" | "freebuff" | "free-pi" | "generic";
  localProfileId?: string;
  newConversation?: { previousId?: string; at: string };
  cli?: CliStatus;
  id: string;
  projectId: string;
  title: string;
  executable: string;
  args: string[];
  cwd: string;
  lastCwd?: string;
  /** Folder created and owned for this tab; independent of a shell's cd. */
  workspaceFolder?: string;
  moveNotice?: string;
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
  provider?:
    "codex" | "claude" | "opencode" | "freebuff" | "free-pi" | "generic";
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
  status:
    | "queued"
    | "submitted"
    | "sent"
    | "completed"
    | "needs-review"
    | "dismissed";
  createdAt: string;
  detail?: string;
  textUncertain?: boolean;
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
  provider:
    "codex" | "claude" | "opencode" | "freebuff" | "free-pi" | "generic";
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
  conversationId?: string;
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
  mcp: { burst: number; perMinute: number };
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
  conversationId?: string;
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
  notes?: { id: string; projectId: string; text: string }[];
  workspaceMoves?: {
    id: string;
    projectId: string;
    fromProject: string;
    source: string;
    destination: string;
    phase: string;
    error?: string;
  }[];
  deliveries: Delivery[];
  messages: AgentMessage[];
  savedLayouts: SavedLayout[];
  browsers: Browser[];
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
