import { useState, type DragEvent } from "react";
import { rpc } from "./api";
import type { Attachment } from "./types";

/** Absolute path Tauri exposes for a dropped file, when it exposes one. */
export function pathOf(file: File) {
  const candidate = (file as any).path || (file as any).webkitRelativePath;
  return typeof candidate === "string" && /^(?:[a-zA-Z]:[\\/]|\\\\|\/)/.test(candidate)
    ? candidate
    : "";
}

export function quotePath(path: string) {
  return /\s/.test(path) ? `"${path}"` : path;
}

export async function saveAttachment(file: File): Promise<Attachment> {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read that file"));
    reader.readAsDataURL(file);
  });
  return rpc<Attachment>("attachment.save", {
    name: file.name || "screenshot.png",
    data,
  });
}

/**
 * Turn a dropped or pasted file into something a CLI agent can open.
 * Screenshots are copied into the data folder because the webview does not
 * always reveal the original path; real files keep their own path.
 */
export async function attachmentForFile(file: File): Promise<Attachment> {
  const path = pathOf(file);
  if (path)
    return {
      path,
      name: file.name || path.split(/[\\/]/).pop() || path,
      kind: file.type.startsWith("image/") ? "image" : "file",
    };
  return saveAttachment(file);
}

export async function clipboardImage() {
  try {
    const items = await navigator.clipboard.read();
    for (const item of items)
      for (const type of item.types)
        if (type.startsWith("image/")) {
          const blob = await item.getType(type);
          const ext = type.split("/")[1] || "png";
          return new File([blob], `screenshot.${ext}`, { type });
        }
  } catch {
    // Clipboard image access can be denied; the caller explains the fallback.
  }
  return null;
}

export function insertText(
  value: string,
  start: number,
  end: number,
  insert: string,
) {
  const before = value.slice(0, start);
  const after = value.slice(end);
  const spacer = before && !/\s$/.test(before) ? " " : "";
  return {
    text: before + spacer + insert + after,
    caret: before.length + spacer.length + insert.length,
  };
}

/** HTML5 file drop. Tauri keeps drag-drop enabled for tabs, so this is ours. */
export function useFileDrop(onFiles: (files: File[]) => void) {
  const [dragging, setDragging] = useState(false);
  return {
    dragging,
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      setDragging(true);
    },
    onDragLeave: () => setDragging(false),
    onDrop: (e: DragEvent) => {
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      setDragging(false);
      onFiles([...e.dataTransfer.files]);
    },
  };
}
