import { invoke, isTauri } from "@tauri-apps/api/core";
type Listener = (message: any) => void;
let credentials: { port: number; token: string } | undefined;
let socket: WebSocket | undefined;
let reconnect: ReturnType<typeof setTimeout> | undefined;
let closed = false;
let delay = 500;
let generation = 0;
const listeners = new Set<Listener>();
const topics = new Map<string, number>();
let bootstrapping: Promise<{ port: number; token: string }> | undefined;
export const onMessage = (fn: Listener) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
const emit = (m: any) =>
  listeners.forEach((l) => {
    try {
      l(m);
    } catch (e) {
      console.error("A workspace event handler failed", e);
    }
  });
function bootstrap() {
  if (bootstrapping) return bootstrapping;
  const request = fetchBootstrap();
  bootstrapping = request;
  const complete = () => {
    if (bootstrapping === request) bootstrapping = undefined;
  };
  void request.then(complete, complete);
  return request;
}
async function fetchBootstrap() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const pending = isTauri()
      ? invoke("bootstrap")
      : fetch("/__bootstrap", {
          cache: "no-store",
          signal: AbortSignal.timeout(20000),
        }).then((response) => response.json());
    const value: any = await Promise.race([
      Promise.resolve(pending),
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                "The terminal service did not start in time. Retry connection.",
              ),
            ),
          22000,
        );
      }),
    ]);
    if (
      !Number.isInteger(value?.port) ||
      value.port < 1 ||
      value.port > 65535 ||
      typeof value?.token !== "string" ||
      !/^[a-f0-9]{64}$/i.test(value.token)
    )
      throw new Error(
        "The local service returned invalid connection details. Retry connection.",
      );
    return value;
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error));
  } finally {
    if (timer) clearTimeout(timer);
  }
}
export async function connect() {
  closed = false;
  // An explicit newer connection attempt must supersede stale discovery.
  // Concurrent HTTP requests within the same attempt still share bootstrap.
  if (generation) bootstrapping = undefined;
  const attempt = ++generation;
  if (reconnect) {
    clearTimeout(reconnect);
    reconnect = undefined;
  }
  const previous = socket;
  socket = undefined;
  previous?.close();
  try {
    const c = await bootstrap();
    if (attempt !== generation || closed) return;
    credentials = c;
    const current = new WebSocket(`ws://127.0.0.1:${c.port}`);
    socket = current;
    const timer = setTimeout(() => {
      if (current === socket) current.close();
    }, 8000);
    let stableTimer: ReturnType<typeof setTimeout> | undefined;
    current.onopen = () => {
      if (current === socket)
        current.send(JSON.stringify({ type: "auth", token: c.token }));
    };
    current.onmessage = (e) => {
      if (current !== socket || attempt !== generation) return;
      let m: any;
      try {
        m = JSON.parse(e.data);
        if (
          !m ||
          typeof m !== "object" ||
          Array.isArray(m) ||
          typeof m.type !== "string"
        )
          throw new Error();
      } catch {
        clearTimeout(timer);
        current.close();
        return;
      }
      if (m.type === "ready") {
        clearTimeout(timer);
        stableTimer = setTimeout(() => {
          if (current === socket) delay = 500;
        }, 10000);
        topics.forEach((_, id) => send({ type: "subscribe", id }));
        emit({ type: "connection", connected: true });
      }
      emit(m);
    };
    current.onclose = () => {
      clearTimeout(timer);
      clearTimeout(stableTimer);
      if (current !== socket || attempt !== generation) return;
      socket = undefined;
      retry();
    };
    current.onerror = () => current.close();
  } catch (e: any) {
    if (attempt !== generation || closed) return;
    emit({ type: "connection", connected: false, message: e.message });
    retry();
  }
}
export function disconnect() {
  closed = true;
  credentials = undefined;
  bootstrapping = undefined;
  generation++;
  if (reconnect) clearTimeout(reconnect);
  reconnect = undefined;
  const previous = socket;
  socket = undefined;
  previous?.close();
}
function retry() {
  // A dropped output stream does not invalidate a healthy HTTP controller.
  // Drafts and workspace actions can still save while the socket reconnects.
  emit({ type: "connection", connected: false });
  if (!closed && !reconnect)
    reconnect = setTimeout(
      () => {
        reconnect = undefined;
        void connect();
      },
      (delay = Math.min(delay * 1.5, 8000)),
    );
}
export function send(message: any) {
  if (socket?.readyState === WebSocket.OPEN)
    socket.send(JSON.stringify(message));
}
export function subscribe(id: string) {
  const count = topics.get(id) || 0;
  topics.set(id, count + 1);
  if (!count) send({ type: "subscribe", id });
  return () => {
    const count = (topics.get(id) || 1) - 1;
    if (count > 0) topics.set(id, count);
    else {
      topics.delete(id);
      send({ type: "unsubscribe", id });
    }
  };
}
export async function rpc<T = any>(
  method: string,
  params: any = {},
): Promise<T> {
  const c = credentials || (await bootstrap());
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${c.port}/rpc`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${c.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ method, params }),
      signal: AbortSignal.timeout(method === "tab.move" ? 600000 : 20000),
    });
  } catch {
    if (credentials === c) credentials = undefined;
    throw new Error(
      "The service did not respond. Wait for reconnection, then retry the action.",
    );
  }
  if (res.status === 401) {
    credentials = undefined;
    throw new Error("The connection credentials changed. Retry the action.");
  }
  let body: any;
  try {
    body = await res.json();
  } catch {
    throw new Error(
      "The service returned an unreadable response. Retry after reconnecting.",
    );
  }
  if (!res.ok)
    throw Object.assign(
      new Error(
        typeof body.error === "string"
          ? body.error
          : "The service could not complete this action",
      ),
      { status: res.status },
    );
  return body.result;
}
export async function openExternal(url: string) {
  const parsed = new URL(url);
  if (!["https:", "http:"].includes(parsed.protocol))
    throw new Error("Use an http or https URL");
  if (isTauri()) await invoke("open_external", { url: parsed.href });
  else window.open(parsed.href, "_blank", "noopener,noreferrer");
}
