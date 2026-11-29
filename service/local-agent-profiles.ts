import { join, isAbsolute } from "node:path";
import { existsSync } from "node:fs";
import { z } from "zod";
import { readJSON } from "./common";

const profile = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,60}$/),
  name: z.string().min(1).max(80),
  executable: z.string().min(1).max(2048),
  args: z.array(z.string().max(2048)).max(50),
  resumeArgs: z.array(z.string().max(2048)).max(10),
  protocol: z.literal("jsonl-chat-v1"),
});
export type LocalAgentProfile = z.infer<typeof profile>;
/** Machine-local, explicitly installed adapters. Never serialized in a project export. */
export function localAgentProfiles(dir: string): LocalAgentProfile[] {
  const value = readJSON(join(dir, "local-agent-profiles.json"));
  const parsed = z
    .array(profile)
    .max(30)
    .safeParse(value || []);
  if (!parsed.success)
    throw new Error(
      "Local agent profiles are invalid; check local-agent-profiles.json",
    );
  if (new Set(parsed.data.map((p) => p.id)).size !== parsed.data.length)
    throw new Error("Local agent profile IDs must be unique");
  return parsed.data.filter(
    (p) => isAbsolute(p.executable) && existsSync(p.executable),
  );
}
export function localAgentProfile(dir: string, id: string) {
  const value = localAgentProfiles(dir).find((p) => p.id === id);
  if (!value)
    throw new Error(
      "This machine does not have the selected local agent adapter installed. Install it before opening this chat.",
    );
  return value;
}
