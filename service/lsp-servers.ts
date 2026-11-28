import { existsSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";

export type LspLanguage = "typescript" | "python" | "rust";

export type ServerSpec = {
  language: LspLanguage;
  label: string;
  /** TypeScript's own server speaks its own protocol; the rest speak LSP. */
  protocol: "lsp" | "tsserver";
  /** The script or executable to run. */
  file: string;
  args: string[];
  extensions: string[];
  /** Where this came from, so the pane can explain why it is available. */
  origin: string;
};

export type MissingServer = {
  language: LspLanguage;
  label: string;
  reason: string;
};

export type Detected = { servers: ServerSpec[]; missing: MissingServer[] };

const TS_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];

/** A PATH lookup that respects the Windows shim extensions. */
export function whichOnPath(name: string): string | undefined {
  const extensions =
    process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of (process.env.PATH || "").split(delimiter)) {
    if (!dir) continue;
    for (const extension of extensions) {
      const candidate = join(dir, name + extension);
      try {
        if (statSync(candidate).isFile()) return candidate;
      } catch {}
    }
  }
  return undefined;
}

/**
 * TypeScript has no standalone LSP binary: it ships a language service that
 * runs on Node. The project's copy comes first because its version is the one
 * its code expects; the copy shipped with TermSanity is the fallback so a
 * project without node_modules still gets diagnostics.
 */
export function typescriptCandidates(
  root: string,
  appRoots: string[] = [],
): { file: string; origin: string }[] {
  return [
    {
      file: join(root, "node_modules", "typescript", "lib", "tsserver.js"),
      origin: "this project",
    },
    ...appRoots.flatMap((appRoot) => [
      {
        file: join(appRoot, "typescript", "lib", "tsserver.js"),
        origin: "bundled with TermSanity",
      },
      {
        file: join(appRoot, "node_modules", "typescript", "lib", "tsserver.js"),
        origin: "TermSanity's workspace",
      },
    ]),
  ];
}

export function detectServers(
  root: string,
  appRoots: string[] = [],
  lookup: (name: string) => string | undefined = whichOnPath,
): Detected {
  const servers: ServerSpec[] = [];
  const missing: MissingServer[] = [];

  const typescript = typescriptCandidates(root, appRoots).find((c) =>
    existsSync(c.file),
  );
  if (typescript)
    servers.push({
      language: "typescript",
      label: "TypeScript",
      protocol: "tsserver",
      file: typescript.file,
      args: [],
      extensions: TS_EXTENSIONS,
      origin: typescript.origin,
    });
  else
    missing.push({
      language: "typescript",
      label: "TypeScript",
      reason:
        "No TypeScript in this project and none bundled. Run npm install -D typescript in the project.",
    });

  const pyright = lookup("pyright-langserver");
  if (pyright)
    servers.push({
      language: "python",
      label: "Python",
      protocol: "lsp",
      file: pyright,
      args: ["--stdio"],
      extensions: [".py"],
      origin: "on PATH",
    });
  else
    missing.push({
      language: "python",
      label: "Python",
      reason:
        "pyright-langserver is not on PATH. Install it with npm install -g pyright.",
    });

  const rust = lookup("rust-analyzer");
  if (rust)
    servers.push({
      language: "rust",
      label: "Rust",
      protocol: "lsp",
      file: rust,
      args: [],
      extensions: [".rs"],
      origin: "on PATH",
    });
  else
    missing.push({
      language: "rust",
      label: "Rust",
      reason:
        "rust-analyzer is not on PATH. Install it with rustup component add rust-analyzer.",
    });

  return { servers, missing };
}

/**
 * npm's global binaries are `.cmd` shims on Windows, which cannot be spawned
 * without a shell. TypeScript always runs on the runtime's own Node binary.
 */
export function spawnParts(spec: ServerSpec): { file: string; args: string[] } {
  if (spec.protocol === "tsserver")
    return {
      file: process.execPath,
      args: [spec.file, "--disableAutomaticTypingAcquisition"],
    };
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(spec.file))
    return {
      file: process.env.ComSpec || "cmd.exe",
      args: [
        "/d",
        "/s",
        "/c",
        [spec.file, ...spec.args].map((part) => `"${part}"`).join(" "),
      ],
    };
  return { file: spec.file, args: spec.args };
}
