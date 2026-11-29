import { isTauri } from "@tauri-apps/api/core";
import type { PointerEvent } from "react";
type TabDrag = { tabId: string; projectId: string };
let drag: (TabDrag & { moved: boolean }) | undefined;
let suppressUntil = 0;
export const suppressTabClick = () => Date.now() < suppressUntil;
export function takeTabDrag() {
  if (!drag?.moved) return;
  const value = drag;
  drag = undefined;
  suppressUntil = Date.now() + 250;
  return value;
}
export function beginTabDrag(event: PointerEvent, value: TabDrag) {
  if (
    !isTauri() ||
    event.button !== 0 ||
    (event.target as Element).closest("button")
  )
    return;
  const x = event.clientX,
    y = event.clientY;
  drag = { ...value, moved: false };
  let hovered: Element | null = null;
  const move = (e: globalThis.PointerEvent) => {
    if (!drag) return;
    if (Math.hypot(e.clientX - x, e.clientY - y) > 6) drag.moved = true;
    if (!drag.moved) return;
    e.preventDefault();
    document.documentElement.classList.add("tab-pointer-dragging");
    hovered?.classList.remove("pointer-drop-target");
    hovered =
      document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest(
          "[data-tab-target], [data-testid=pane-group], [data-project-id]",
        ) || null;
    hovered?.classList.add("pointer-drop-target");
  };
  const end = () => {
    if (drag?.moved) suppressUntil = Date.now() + 250;
    drag = undefined;
    hovered?.classList.remove("pointer-drop-target");
    document.documentElement.classList.remove("tab-pointer-dragging");
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", end);
    document.removeEventListener("pointercancel", end);
  };
  document.addEventListener("pointermove", move, { passive: false });
  document.addEventListener("pointerup", end);
  document.addEventListener("pointercancel", end);
}
