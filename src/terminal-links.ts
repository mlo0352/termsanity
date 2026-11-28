import type { IBufferRange, Terminal } from "@xterm/xterm";
import { WebLinksAddon } from "@xterm/addon-web-links";

export type TerminalLinkMenu = { uri: string; x: number; y: number };
export function webLink(uri: string) {
  try {
    const url = new URL(uri);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/** Both detected URLs and OSC 8 links use the same activation and menu policy. */
export function terminalLinks(
  term: Terminal,
  element: HTMLElement,
  open: (uri: string) => void,
  menu: (link: TerminalLinkMenu | null) => void,
) {
  type Link = { uri: string; range: IBufferRange };
  let hovered: Link | undefined;
  const clear = () => {
    hovered = undefined;
    element.removeAttribute("title");
  };
  const hover = (_event: MouseEvent, uri: string, range: IBufferRange) => {
    clear();
    if (!webLink(uri)) return;
    hovered = { uri, range };
    element.title = `Ctrl+click to open · Right-click for link actions\n${uri}`;
  };
  const activate = (event: MouseEvent, uri: string) => {
    event.preventDefault();
    if (event.button === 0 && (event.ctrlKey || event.metaKey) && webLink(uri))
      open(uri);
  };
  term.options.linkHandler = { activate, hover, leave: clear };
  const addon = new WebLinksAddon(activate, { hover, leave: clear });
  term.loadAddon(addon);
  const at = (event: MouseEvent, link = hovered) => {
    if (!link) return;
    const bounds = element
      .querySelector(".xterm-screen")
      ?.getBoundingClientRect();
    if (
      !bounds?.width ||
      !bounds.height ||
      event.clientX < bounds.left ||
      event.clientX >= bounds.right ||
      event.clientY < bounds.top ||
      event.clientY >= bounds.bottom
    )
      return;
    const x =
      Math.floor(((event.clientX - bounds.left) * term.cols) / bounds.width) +
      1;
    const y =
      Math.floor(((event.clientY - bounds.top) * term.rows) / bounds.height) +
      term.buffer.active.viewportY +
      1;
    const { start, end } = link.range;
    if (
      y < start.y ||
      y > end.y ||
      (y === start.y && x < start.x) ||
      (y === end.y && x > end.x)
    )
      return;
    return link.uri;
  };
  // Consume link actions before xterm can forward mouse reports to a CLI.
  let pressed: Link | undefined;
  let contextTarget: Link | undefined;
  // Link actions do not need the input lease. Avoid the ordinary pointer-focus
  // handler resizing/redrawing the CLI before the subsequent mouse events.
  const pointer = (event: PointerEvent) => {
    if (
      at(event) &&
      (event.button === 2 ||
        (event.button === 0 && (event.ctrlKey || event.metaKey)))
    )
      event.stopImmediatePropagation();
  };
  const down = (event: MouseEvent) => {
    pressed = undefined;
    contextTarget = undefined;
    const uri = at(event);
    if (
      uri &&
      (event.button === 2 ||
        (event.button === 0 && (event.ctrlKey || event.metaKey)))
    ) {
      pressed = hovered;
      if (event.button === 2) contextTarget = pressed;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  const up = (event: MouseEvent) => {
    const downLink = pressed;
    const uri = at(event, hovered || downLink);
    pressed = undefined;
    if (
      !downLink &&
      (!uri ||
        !(
          event.button === 2 ||
          (event.button === 0 && (event.ctrlKey || event.metaKey))
        ))
    )
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (
      event.button === 0 &&
      (event.ctrlKey || event.metaKey) &&
      uri &&
      uri === downLink?.uri
    )
      open(uri);
  };
  const context = (event: MouseEvent) => {
    const uri = at(event, hovered || contextTarget);
    contextTarget = undefined;
    if (!uri) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    menu({ uri, x: event.clientX, y: event.clientY });
  };
  element.addEventListener("pointerdown", pointer, true);
  element.addEventListener("mousedown", down, true);
  element.addEventListener("mouseup", up, true);
  element.addEventListener("contextmenu", context, true);
  const scroll = term.onScroll(() => {
    clear();
    menu(null);
  });
  const resize = term.onResize(() => {
    clear();
    menu(null);
  });
  return () => {
    element.removeEventListener("pointerdown", pointer, true);
    element.removeEventListener("mousedown", down, true);
    element.removeEventListener("mouseup", up, true);
    element.removeEventListener("contextmenu", context, true);
    scroll.dispose();
    resize.dispose();
    addon.dispose();
    clear();
  };
}
