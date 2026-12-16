import { createHash } from "node:crypto";

const hues = [0, 35, 60, 120, 180, 225, 285] as const;

export const projectHue = (projectRoot: string): number => {
  const hash = createHash("sha256")
    .update(projectRoot)
    .digest()
    .readUInt32BE(0);
  return hues[hash % hues.length] ?? 0;
};
