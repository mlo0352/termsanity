import { invoke, isTauri } from "@tauri-apps/api/core";
type Listener = (message: any) => void;
let credentials: { port: number; token: string } | undefined;
let socket: WebSocket | undefined;
let reconnect: ReturnType<typeof setTimeout> | undefined;
let closed = false;
let delay = 500;
const listeners = new Set<Listener>();
const topics = new Map<string, number>();
export const onMessage = (fn: Listener) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
const emit = (m: any) => listeners.forEach((l) => l(m));
async function bootstrap() {
  credentials = isTauri()
    ? await invoke("bootstrap")
    : await (await fetch("/__bootstrap", { cache: "no-store" })).json();
  if (!credentials?.port) throw new Error("The local service is starting.");
  return credentials;
}
export async function connect() {
  closed = false;
  try {
    const c = await bootstrap();
    socket = new WebSocket(`ws://127.0.0.1:${c.port}`);
    socket.onopen = () =>
      socket?.send(JSON.stringify({ type: "auth", token: c.token }));
    socket.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === "ready") {
        delay = 500;
        topics.forEach((_, id) => send({ type: "subscribe", id }));
        emit({ type: "connection", connected: true });
      }
      emit(m);
    };
    socket.onclose = () => retry();
    socket.onerror = () => socket?.close();
  } catch (e: any) {
    emit({ type: "connection", connected: false, message: e.message });
    retry();
  }
}
function retry() {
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
  topics.set(id, (topics.get(id) || 0) + 1);
  send({ type: "subscribe", id });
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
  const res = await fetch(`http://127.0.0.1:${c.port}/rpc`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${c.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ method, params }),
    signal: AbortSignal.timeout(20000),
  });
  const body = await res.json();
  if (!res.ok)
    throw Object.assign(
      new Error(body.error || "The service could not complete this action"),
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
