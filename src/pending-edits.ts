const pending = new Set<() => Promise<unknown>>();
export function registerPendingEdit(flush: () => Promise<unknown>) {
  pending.add(flush);
  return () => {
    pending.delete(flush);
  };
}
export async function flushPendingEdits() {
  await Promise.all([...pending].map((flush) => flush()));
}
