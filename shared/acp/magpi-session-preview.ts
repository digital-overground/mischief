const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const magpiSessionPreview = (
  meta: unknown
): { preview?: string; previewRole?: "user" | "assistant" } => {
  if (!isRecord(meta) || !isRecord(meta.magPiAcp)) {
    return {};
  }
  const value = meta.magPiAcp;
  return typeof value.preview === "string" &&
    value.preview.length <= 160 &&
    (value.previewRole === "user" || value.previewRole === "assistant")
    ? { preview: value.preview, previewRole: value.previewRole }
    : {};
};
