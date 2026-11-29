export type ConversationLink = {
  id: string;
  projectId: string;
  sessionId: string;
  nativeId: string;
  provider: string;
  firstSeenAt: string;
  lastSeenAt: string;
  source: string;
  cwd?: string;
  epoch?: string;
};
export type NativeConversation = {
  nativeId: string;
  provider: string;
  title: string;
  cwd: string;
  preview: string;
  createdAt?: string;
  updatedAt?: string;
  archived?: boolean;
  source?: string;
  active?: boolean;
  resumable?: boolean;
  resumeDetail?: string;
};
export type ConversationList = {
  recorded: (ConversationLink & { title?: string; preview?: string })[];
  found: NativeConversation[];
  more: boolean;
  available: boolean;
  current?: string;
};
