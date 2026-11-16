import { join } from "node:path";
import { readJSON } from "./common";
import type { Session } from "../src/types";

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

export function stripAnsi(text: string) {
  return text
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b[()][A-Za-z0-9]/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
}

/**
 * Search every terminal's bounded replay buffer, live or on disk. Terminal
 * output is the one archive users cannot reconstruct, so it is searchable
 * without depending on the agent-specific chat index.
 */
export function searchOutput(
  dir: string,
  sessions: Session[],
  buffers: Map<string, { data: string; seq: number }>,
  query: string,
  options: { projectId?: string; limit?: number; perSession?: number } = {},
): { hits: OutputHit[]; scanned: number; sessions: number } {
  const q = query.trim().toLowerCase();
  const limit = Math.max(1, Math.min(200, options.limit || 60));
  const perSession = Math.max(1, Math.min(20, options.perSession || 6));
  const hits: OutputHit[] = [];
  let scanned = 0;
  const relevant = sessions.filter(
    (s) => !options.projectId || s.projectId === options.projectId,
  );
  for (const session of relevant) {
    const live = buffers.get(session.id);
    const stored = live
      ? undefined
      : readJSON(join(dir, "hosts", session.id + ".output.json"));
    const data = String(live?.data ?? stored?.data ?? "");
    if (!data) continue;
    scanned++;
    const plain = stripAnsi(data);
    const lines = plain.split(/\r?\n/);
    let found = 0;
    for (let i = 0; i < lines.length && found < perSession; i++) {
      if (!q || !lines[i].toLowerCase().includes(q)) continue;
      found++;
      hits.push({
        sessionId: session.id,
        projectId: session.projectId,
        title: session.title,
        line: i + 1,
        text: lines[i].trim().slice(0, 500),
        before: (lines[i - 1] || "").trim().slice(0, 240),
        after: (lines[i + 1] || "").trim().slice(0, 240),
        live: !!live,
      });
      if (hits.length >= limit) break;
    }
    if (hits.length >= limit) break;
  }
  return { hits, scanned, sessions: scanned };
}
