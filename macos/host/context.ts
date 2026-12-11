import { readdir } from "node:fs/promises";
import path from "node:path";

const excluded = new Set([".git", "node_modules", "dist", "build"]);

export const workspaceContextItems = async (
  root: string
): Promise<string[]> => {
  const files: string[] = [];
  let visited = 0;
  const visit = async (folder: string): Promise<void> => {
    if (visited >= 5000 || files.length >= 5000) {
      return;
    }
    const entries = await readdir(path.join(root, folder), {
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (visited >= 5000 || files.length >= 5000) {
        break;
      }
      if (excluded.has(entry.name)) {
        continue;
      }
      visited += 1;
      const relative = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        // oxlint-disable-next-line no-await-in-loop -- sequential traversal enforces a global 5000-file cap
        await visit(relative);
      } else if (entry.isFile()) {
        files.push(relative.split(path.sep).join("/"));
      }
    }
  };
  await visit("");
  const items = new Set<string>();
  for (const file of files) {
    const parts = file.split("/");
    for (let index = 1; index < parts.length; index += 1) {
      items.add(`${parts.slice(0, index).join("/")}/`);
    }
    items.add(file);
  }
  return [...items].toSorted((a, b) => a.localeCompare(b));
};
