import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  Copy,
  Download,
  FolderOpen,
  Upload,
  LayoutTemplate,
} from "lucide-react";
import { rpc } from "./api";
import UtilityDialog from "./UtilityDialog";
import type { Project } from "./types";
import type {
  WorkspaceTemplate,
  TemplateLayout,
  TemplatePreview,
} from "./template-types";

function Preview({ layout }: { layout: TemplateLayout }) {
  if (layout.type === "split")
    return (
      <div className={"template-mini-split " + layout.direction}>
        {layout.children.map((child, i) => (
          <div
            key={i}
            style={{ flex: i === 0 ? layout.ratio : 1 - layout.ratio }}
          >
            <Preview layout={child} />
          </div>
        ))}
      </div>
    );
  return (
    <div className="template-mini-pane">
      {layout.tabs.length ? (
        layout.tabs.slice(0, 5).map((tab, i) => (
          <span key={i} className={i === layout.active ? "active" : ""}>
            {tab.label || (tab.provider ? tab.provider + " agent" : tab.kind)}
          </span>
        ))
      ) : (
        <span>Empty pane</span>
      )}
      {layout.tabs.length > 5 && <small>+{layout.tabs.length - 5} tabs</small>}
    </div>
  );
}
export default function WorkspaceTemplates({
  project,
  close,
  notify,
  created,
}: {
  project?: Project;
  close: () => void;
  notify: (text: string) => void;
  created: (project: Project) => Promise<void>;
}) {
  const [mode, setMode] = useState<"use" | "share">("use"),
    [starters, setStarters] = useState<WorkspaceTemplate[]>([]),
    [text, setText] = useState(""),
    [definition, setDefinition] = useState<WorkspaceTemplate | null>(null),
    [preview, setPreview] = useState<TemplatePreview | null>(null),
    [root, setRoot] = useState(""),
    [name, setName] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [shareName, setShareName] = useState("Workspace template"),
    [labels, setLabels] = useState(false),
    [exported, setExported] = useState<{
      text: string;
      preview: TemplatePreview;
      converted: number;
    } | null>(null);
  const file = useRef<HTMLInputElement>(null),
    request = useRef(crypto.randomUUID());
  useEffect(() => {
    void rpc<WorkspaceTemplate[]>("template.starters")
      .then(setStarters)
      .catch((e) => setError(e.message));
  }, []);
  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function review(value = text) {
    const result = await rpc<TemplatePreview>("template.preview", {
      text: value,
    });
    setPreview(result);
    setDefinition(JSON.parse(value));
    setName(result.name);
    request.current = crypto.randomUUID();
  }
  function edit(value: string) {
    setText(value);
    setPreview(null);
    setDefinition(null);
    setError("");
  }
  async function folder() {
    if (!isTauri()) {
      notify("Enter the absolute working folder path.");
      return;
    }
    const selected = await open({
      directory: true,
      multiple: false,
      title: "Choose the new workspace folder",
    });
    if (selected) setRoot(selected as string);
  }
  async function create() {
    if (!preview) return;
    const result = await rpc<Project>("template.import", {
      text,
      root,
      name,
      digest: preview.digest,
      requestId: request.current,
    });
    await created(result);
    close();
  }
  async function exportCurrent() {
    if (!project) return;
    setExported(
      await rpc("template.export", {
        projectId: project.id,
        name: shareName,
        includeLabels: labels,
      }),
    );
  }
  async function saveCurrent() {
    if (!exported) return;
    if (isTauri()) {
      const path = await save({
        defaultPath: "termsanity-workspace.json",
        filters: [
          { name: "TermSanity workspace template", extensions: ["json"] },
        ],
      });
      if (path) {
        await rpc("template.saveFile", { path, text: exported.text });
        notify("Workspace template saved.");
      }
    } else {
      const url = URL.createObjectURL(
        new Blob([exported.text], { type: "application/json" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = "termsanity-workspace.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }
  return (
    <UtilityDialog title="Workspace templates" close={close}>
      <div
        className="utility-tabs"
        role="tablist"
        aria-label="Template actions"
      >
        <button
          role="tab"
          aria-selected={mode === "use"}
          onClick={() => setMode("use")}
        >
          Use a template
        </button>
        <button
          role="tab"
          aria-selected={mode === "share"}
          onClick={() => setMode("share")}
        >
          Share this workspace
        </button>
      </div>
      {mode === "use" ? (
        <>
          <p className="dialog-intro">
            Choose a starting arrangement, or load a template someone shared.
            Pick a working folder for the new workspace.
          </p>
          <div className="template-starters">
            {starters.map((starter) => (
              <button
                key={starter.name}
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const value = JSON.stringify(starter, null, 2);
                    edit(value);
                    await review(value);
                  })
                }
              >
                <LayoutTemplate size={17} />
                <strong>{starter.name}</strong>
              </button>
            ))}
          </div>
          <div className="settings-actions">
            <button disabled={busy} onClick={() => file.current?.click()}>
              <Upload size={14} />
              Load template file
            </button>
            <button
              disabled={busy || !text.trim()}
              onClick={() => void act(() => review())}
            >
              Review template
            </button>
          </div>
          <input
            ref={file}
            type="file"
            accept=".json,application/json"
            aria-label="Template file"
            hidden
            onChange={(e) => {
              const selected = e.target.files?.[0];
              if (!selected) return;
              if (selected.size > 262144) {
                setError("Templates must be smaller than 256 KiB.");
                return;
              }
              void selected
                .text()
                .then(edit)
                .catch(() => setError("The template file could not be read."));
              e.target.value = "";
            }}
          />
          <details className="template-json">
            <summary>Template JSON</summary>
            <textarea
              aria-label="Template JSON"
              value={text}
              rows={7}
              maxLength={262144}
              onChange={(e) => edit(e.target.value)}
              placeholder="Paste a TermSanity workspace template here…"
            />
          </details>
          {preview && definition && (
            <>
              <div
                className="template-layout-preview"
                role="img"
                aria-label="Template layout preview"
              >
                <Preview layout={definition.layout} />
              </div>
              <p className="template-counts">
                {preview.panes} pane{preview.panes === 1 ? "" : "s"} ·{" "}
                {preview.tabs} tabs · {preview.agents} agent
                {preview.agents === 1 ? "" : "s"}
              </p>
              <p className="template-policy">
                Terminals, agents and browsers start stopped. Commands,
                conversations and connections are not copied. Language tools
                wait until you open them.
              </p>
              <div className="form-row">
                <label className="field">
                  Workspace name
                  <input
                    aria-label="Template workspace name"
                    maxLength={80}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <label className="field">
                  Working folder
                  <div className="path-field">
                    <input
                      aria-label="Template working folder"
                      value={root}
                      onChange={(e) => setRoot(e.target.value)}
                      placeholder="Choose an existing project folder"
                    />
                    <button
                      aria-label="Choose template working folder"
                      onClick={() => void act(folder)}
                    >
                      <FolderOpen size={16} />
                    </button>
                  </div>
                </label>
              </div>
              <div className="settings-actions">
                <button
                  className="primary"
                  disabled={busy || !root.trim() || !name.trim()}
                  onClick={() => void act(create)}
                >
                  {busy ? "Creating…" : "Create workspace"}
                </button>
              </div>
            </>
          )}
        </>
      ) : (
        <>
          <p className="dialog-intro">
            Share the pane arrangement and tool choices. Private workspace data,
            launch paths, custom commands, provider credentials and permissions
            are excluded.
          </p>
          <label className="field">
            Template name
            <input
              aria-label="Shared template name"
              value={shareName}
              maxLength={80}
              onChange={(e) => {
                setShareName(e.target.value);
                setExported(null);
              }}
            />
          </label>
          <label className="toggle-field">
            <input
              type="checkbox"
              checked={labels}
              onChange={(e) => {
                setLabels(e.target.checked);
                setExported(null);
              }}
            />
            <span>
              Include tab names
              <small>
                Names can contain project-specific information. Off by default.
              </small>
            </span>
          </label>
          <div className="settings-actions">
            <button
              disabled={busy || !project || !shareName.trim()}
              onClick={() => void act(exportCurrent)}
            >
              <Download size={14} />
              Prepare template
            </button>
          </div>
          {exported && (
            <>
              <p className="template-counts">
                {exported.preview.panes} panes · {exported.preview.tabs} tabs.{" "}
                {exported.converted
                  ? `${exported.converted} custom tools become standard terminal slots.`
                  : ""}
              </p>
              <textarea
                aria-label="Shared template JSON"
                readOnly
                rows={10}
                value={exported.text}
              />
              <div className="settings-actions">
                <button
                  onClick={() =>
                    void act(async () => {
                      await navigator.clipboard.writeText(exported.text);
                      notify("Shareable workspace template copied.");
                    })
                  }
                >
                  <Copy size={14} />
                  Copy template
                </button>
                <button onClick={() => void act(saveCurrent)}>
                  <Download size={14} />
                  Save template…
                </button>
              </div>
            </>
          )}
        </>
      )}
      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
    </UtilityDialog>
  );
}
