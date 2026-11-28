import type { Store } from "./storage";
import { z } from "zod";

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
    // Reserved channels. Present so the UI can show the roadmap honestly;
    // nothing is delivered off this machine until they are implemented.
    channels: { push: boolean; email: boolean; sms: boolean };
    email: string;
    phone: string;
  };
  terminal: {
    // Terminal font size in points. Shared by every pane in the workspace.
    fontSize: number;
  };
  retention: {
    // 0 keeps history forever.
    days: number;
    chatDays: number;
  };
  chatIndex: {
    enabled: boolean;
    sources: Record<string, boolean>;
  };
  privacy: {
    requirePassword: boolean;
  };
};

export const DEFAULT_SETTINGS: Settings = {
  mcp: { burst: 20, perMinute: 120 },
  theme: "system",
  notifications: {
    enabled: true,
    toast: true,
    sound: false,
    soundPath: "",
    soundRepeat: 1,
    autoOpenNeedsYou: true,
    channels: { push: false, email: false, sms: false },
    email: "",
    phone: "",
  },
  terminal: { fontSize: 12.5 },
  retention: { days: 0, chatDays: 0 },
  chatIndex: { enabled: true, sources: {} },
  privacy: { requirePassword: false },
};

type Deep<T> = { [K in keyof T]?: T[K] extends object ? Deep<T[K]> : T[K] };
export const settingsPatchSchema = z
  .object({
    theme: z.enum(["dark", "light", "system"]).optional(),
    terminal: z
      .object({ fontSize: z.number().min(8).max(22).optional() })
      .strict()
      .optional(),
    notifications: z
      .object({
        enabled: z.boolean().optional(),
        toast: z.boolean().optional(),
        sound: z.boolean().optional(),
        soundPath: z.string().max(4096).optional(),
        soundRepeat: z.number().int().min(1).max(5).optional(),
        autoOpenNeedsYou: z.boolean().optional(),
        channels: z
          .object({
            push: z.boolean().optional(),
            email: z.boolean().optional(),
            sms: z.boolean().optional(),
          })
          .strict()
          .optional(),
        email: z.string().max(200).optional(),
        phone: z.string().max(40).optional(),
      })
      .strict()
      .optional(),
    retention: z
      .object({
        days: z.number().int().min(0).max(3650).optional(),
        chatDays: z.number().int().min(0).max(3650).optional(),
      })
      .strict()
      .optional(),
    chatIndex: z
      .object({
        enabled: z.boolean().optional(),
        sources: z
          .record(
            z
              .string()
              .regex(/^[a-z][a-z0-9_-]{0,63}$/)
              .refine(
                (k) => !["constructor", "prototype", "__proto__"].includes(k),
              ),
            z.boolean(),
          )
          .refine((v) => Object.keys(v).length <= 128)
          .optional(),
      })
      .strict()
      .optional(),
    privacy: z
      .object({ requirePassword: z.boolean().optional() })
      .strict()
      .optional(),
    mcp: z
      .object({
        burst: z.number().int().min(1).max(200).optional(),
        perMinute: z.number().int().min(1).max(2000).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export function mergeSettings(
  base: Settings,
  patch: Deep<Settings> | undefined,
): Settings {
  if (!patch) return base;
  patch = settingsPatchSchema.parse(patch);
  const next: any = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      typeof (base as any)[key] === "object"
    )
      next[key] = { ...(base as any)[key], ...(value as any) };
    else next[key] = value;
  }
  next.notifications = {
    ...base.notifications,
    ...patch.notifications,
    channels: {
      ...base.notifications.channels,
      ...patch.notifications?.channels,
    },
  };
  return next as Settings;
}

export function loadSettings(store: Store): Settings {
  const row = store.db
    .prepare(
      "SELECT json FROM resources WHERE kind='settings' AND id='settings'",
    )
    .get() as any;
  if (!row) return structuredClone(DEFAULT_SETTINGS);
  try {
    const saved = JSON.parse(row.json);
    let result = structuredClone(DEFAULT_SETTINGS);
    // Recover valid preferences individually. One damaged value cannot make
    // the complete settings object (and the UI reading it) unusable.
    const visit = (defaults: any, value: any, path: string[] = []) => {
      if (
        defaults &&
        typeof defaults === "object" &&
        Object.keys(defaults).length
      ) {
        for (const name of Object.keys(defaults))
          visit(defaults[name], value?.[name], [...path, name]);
      } else if (value !== undefined) {
        let patch: any = value;
        for (const name of [...path].reverse()) patch = { [name]: patch };
        const valid = settingsPatchSchema.safeParse(patch);
        if (valid.success) result = mergeSettings(result, valid.data);
      }
    };
    visit(DEFAULT_SETTINGS, saved);
    return result;
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export function saveSettings(store: Store, patch: Deep<Settings>): Settings {
  const next = mergeSettings(loadSettings(store), patch);
  store.put("settings", { id: "settings", projectId: "", ...next });
  return next;
}
