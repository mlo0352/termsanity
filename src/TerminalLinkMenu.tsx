import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Copy, ExternalLink } from "lucide-react";
import type { TerminalLinkMenu as Link } from "./terminal-links";

export default function TerminalLinkMenu({
  link,
  close,
  open,
  copy,
}: {
  link: Link;
  close: (focusTerminal?: boolean) => void;
  open: () => void;
  copy: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [point, setPoint] = useState({ x: link.x, y: link.y });
  useLayoutEffect(() => {
    const bounds = ref.current!.getBoundingClientRect();
    setPoint({
      x: Math.max(8, Math.min(link.x, window.innerWidth - bounds.width - 8)),
      y: Math.max(8, Math.min(link.y, window.innerHeight - bounds.height - 8)),
    });
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const dismiss = () => close();
    window.addEventListener("blur", dismiss);
    window.addEventListener("resize", dismiss);
    return () => {
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("resize", dismiss);
    };
  }, [link]);
  return createPortal(
    <>
      <div
        className="dismiss-menu"
        onPointerDown={() => close()}
        onContextMenu={(e) => {
          e.preventDefault();
          close();
        }}
      />
      <div
        ref={ref}
        className="dropdown context-menu terminal-link-menu"
        role="menu"
        aria-label="Terminal link actions"
        style={{ left: point.x, top: point.y }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape" || e.key === "Tab") {
            e.preventDefault();
            close(true);
          }
          if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
            e.preventDefault();
            const buttons = [
              ...e.currentTarget.querySelectorAll<HTMLButtonElement>("button"),
            ];
            const i = buttons.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            buttons[
              e.key === "Home"
                ? 0
                : e.key === "End"
                  ? buttons.length - 1
                  : (i + (e.key === "ArrowDown" ? 1 : buttons.length - 1)) %
                    buttons.length
            ]?.focus();
          }
        }}
      >
        <div className="terminal-link-target" title={link.uri}>
          {link.uri}
        </div>
        <button role="menuitem" onClick={open}>
          <ExternalLink size={14} />
          Open link<kbd>Ctrl+click</kbd>
        </button>
        <button role="menuitem" onClick={copy}>
          <Copy size={14} />
          Copy link address
        </button>
      </div>
    </>,
    document.body,
  );
}
