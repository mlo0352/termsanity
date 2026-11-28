import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
export function within(root: string, file: string) {
  const rel = relative(root, file);
  return (
    rel === "" ||
    (!rel.startsWith(".." + (process.platform === "win32" ? "\\" : "/")) &&
      rel !== ".." &&
      !isAbsolute(rel))
  );
}
/** Check lexical and real paths so a junction cannot escape a project's scope. */
export function projectFile(root: string, path: string) {
  const file = resolve(root, path);
  if (!within(resolve(root), file))
    throw new Error("The file must be inside this project");
  const actual = realpathSync(file);
  if (!within(realpathSync(root), actual) || !statSync(actual).isFile())
    throw new Error("The file must be a regular file inside this project");
  return actual;
}
