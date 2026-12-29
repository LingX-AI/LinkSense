import { z } from "zod";

export const imagePreviewMimeTypeSchema = z.enum([
  "image/png",
  "image/jpeg",
  "image/webp",
]);
export const MAX_IMAGE_PREVIEW_BYTES = 25 * 1024 * 1024;

export const harnessImageRequestSchema = z.strictObject({
  conversationId: z.uuid(),
  turnId: z.uuid(),
  workspaceRelativePath: z.string().min(1).max(2_000).refine(path =>
    !path.includes("\0") && !path.includes("\\") && !path.includes(":") &&
    path.split("/").every(part => !!part && part !== ".." && part !== "." && part !== ".linksense")),
});
export const harnessImageResultSchema = z.strictObject({
  file_id: z.uuid(),
  mimeType: imagePreviewMimeTypeSchema,
  data: z.string().min(4).max(Math.ceil(MAX_IMAGE_PREVIEW_BYTES / 3) * 4),
});
export type HarnessImageRequest = z.infer<typeof harnessImageRequestSchema>;
export type HarnessImageResult = z.infer<typeof harnessImageResultSchema>;

export const imagePreviewRegistrationSchema = z.strictObject({
  conversationId: z.uuid(),
  turnId: z.string().min(1).max(240),
  workspaceRelativePath: z.string().min(1).max(2_000),
  displayName: z.string().min(1).max(260),
  mimeType: imagePreviewMimeTypeSchema,
});

export const imagePreviewRegistrationResultSchema = z.strictObject({
  file_id: z.uuid(),
});

export type ImagePreviewRegistration = z.infer<
  typeof imagePreviewRegistrationSchema
>;
