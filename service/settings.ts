import type { Store } from "./storage";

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
  theme: "dark",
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

export function mergeSettings(
  base: Settings,
  patch: Deep<Settings> | undefined,
): Settings {
  if (!patch) return base;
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
  return next as Settings;
}

export function loadSettings(store: Store): Settings {
  const row = store.db
    .prepare("SELECT json FROM resources WHERE kind='settings' AND id='settings'")
    .get() as any;
  if (!row) return structuredClone(DEFAULT_SETTINGS);
  try {
    return mergeSettings(
      structuredClone(DEFAULT_SETTINGS),
      JSON.parse(row.json),
    );
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export function saveSettings(store: Store, patch: Deep<Settings>): Settings {
  const next = mergeSettings(loadSettings(store), patch);
  store.put("settings", { id: "settings", projectId: "", ...next });
  return next;
}
