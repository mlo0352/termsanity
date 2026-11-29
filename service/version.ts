// Single source of truth for the version reported by the service, MCP server,
// provider client info, and the desktop UI. Keep package.json, Cargo.toml and
// tauri.conf.json in step with this value; scripts/check-version.mjs enforces it.
export const VERSION = "0.2.25";
