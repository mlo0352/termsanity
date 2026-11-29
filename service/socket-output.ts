/** Serialize writes so a legitimate reconnect replay cannot trip backpressure. */
export function createSocketSender(
  options: { maxBytes?: number; timeoutMs?: number } = {},
) {
  const queues = new WeakMap<
    any,
    {
      items: string[];
      bytes: number;
      writing: boolean;
      timer?: ReturnType<typeof setTimeout>;
    }
  >();
  const limit = options.maxBytes ?? 128 * 1024 * 1024;
  const timeout = options.timeoutMs ?? 20000;
  return function send(ws: any, value: any) {
    if (ws.readyState !== 1) return;
    let q = queues.get(ws);
    if (!q) {
      q = { items: [], bytes: 0, writing: false };
      queues.set(ws, q);
      ws.once("close", () => {
        clearTimeout(q!.timer);
        q!.items.length = 0;
        q!.bytes = 0;
      });
    }
    const text = JSON.stringify(value);
    const bytes = Buffer.byteLength(text);
    if (q.bytes + bytes > limit) {
      ws.close(1013, "Output queue exceeded its limit");
      return;
    }
    q.items.push(text);
    q.bytes += bytes;
    function drain() {
      if (q!.writing || ws.readyState !== 1 || !q!.items.length) return;
      q!.writing = true;
      const next = q!.items.shift()!;
      q!.timer = setTimeout(
        () => ws.close(1013, "Output write stalled"),
        timeout,
      );
      q!.timer.unref?.();
      ws.send(next, (error?: Error) => {
        clearTimeout(q!.timer);
        q!.bytes -= Buffer.byteLength(next);
        q!.writing = false;
        if (error) {
          ws.close();
          return;
        }
        // Yield between replays so input, auth and other sockets keep moving.
        if (q!.items.length) setImmediate(drain);
      });
    }
    drain();
  };
}
