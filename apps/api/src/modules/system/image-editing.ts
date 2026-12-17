import {
  imageEditingFailureDetailsSchema,
  imageEditingLimits,
  type ImageGenerationProvider,
  type ImageGenerationRequest,
} from "@linksense/shared"
import sharp, { type Metadata } from "sharp"

import { AppError } from "../../lib/errors.js"
import { detectSafeRasterImage } from "../../lib/safe-raster-image.js"

type InputImage = NonNullable<ImageGenerationRequest["input_images"]>[number]

const maxReferences = imageEditingLimits.maxImages

type UrlInput =
  | { field: "image_url" | "input_image"; maxReferences: 1 }
  | { field: "image_urls" | "reference_images" | "input_images"; maxReferences: number }

type ImageInputProtocol =
  | { provider: "openai" | "openai_compatible"; maxReferences: number; maskField: "mask" | null }
  | { provider: "google_gemini" | "alibaba_bailian" | "stability"; maxReferences: number }
  | ({ provider: "fal" | "together" | "replicate" } & UrlInput)

export type ImageReferenceFields = Partial<Record<UrlInput["field"], string | string[]>>

function qwenReferenceLimit(model: string): number | undefined {
  if (/^qwen-image(?:-plus|-max)?$/iu.test(model)) return 0
  if (/^qwen-image-(?:edit|2\.0|3\.0)(?:-|$)/iu.test(model)) return 3
  return undefined
}

// Protocols define the normal wire shape, including for gateway aliases.
// Only documented constraints or different wire fields need an override.
function imageInputProtocol(provider: ImageGenerationProvider, model: string): ImageInputProtocol {
  switch (provider) {
    case "openai":
    case "openai_compatible":
      return {
        provider,
        maxReferences: model === "dall-e-3" ? 0 : model === "dall-e-2" ? 1 : qwenReferenceLimit(model) ?? maxReferences,
        maskField: /^(?:gpt-image-|chatgpt-image-)/u.test(model) ? "mask" : null,
      }
    case "google_gemini":
      return { provider, maxReferences: model.startsWith("imagen-") ? 0 : maxReferences }
    case "alibaba_bailian":
      return { provider, maxReferences: qwenReferenceLimit(model) ?? maxReferences }
    case "fal":
      if (["fal-ai/flux-pro/kontext", "fal-ai/flux-pro/kontext/max", "fal-ai/flux-kontext/dev",
        "fal-ai/flux/dev/image-to-image"].includes(model)) {
        return { provider, field: "image_url", maxReferences: 1 }
      }
      return {
        provider, field: "image_urls",
        maxReferences: /^fal-ai\/(?:flux\/(?:dev|schnell)|flux-pro(?:\/v1\.1)?|flux-2(?:\/pro)?|nano-banana)$/u.test(model)
          ? 0 : maxReferences,
      }
    case "replicate":
      if (/^black-forest-labs\/flux-kontext-(?:pro|max|dev)$/u.test(model)) {
        return { provider, field: "input_image", maxReferences: 1 }
      }
      return {
        provider, field: "input_images",
        maxReferences: /^black-forest-labs\/flux-(?:schnell|pro|1\.1-pro)$/u.test(model) ? 0 : maxReferences,
      }
    case "together":
      if (/^black-forest-labs\/FLUX\.1-kontext-(?:pro|max|dev)$/u.test(model)) {
        return { provider, field: "image_url", maxReferences: 1 }
      }
      return {
        provider, field: "reference_images",
        maxReferences: /^black-forest-labs\/FLUX\.1(?:\.1)?-(?:schnell|dev|pro)$/u.test(model) ? 0 : maxReferences,
      }
    case "stability":
      return { provider, maxReferences: 0 }
  }
}

export type PreparedImageInput =
  | { provider: "openai" | "openai_compatible"; edit: FormData | null }
  | { provider: "google_gemini"; parts: { inlineData: { mimeType: string; data: string } }[] }
  | { provider: "alibaba_bailian"; content: { image: string }[] }
  | { provider: "fal" | "replicate" | "together"; fields: ImageReferenceFields }
  | { provider: "stability" }

/** Resolve once, then pass only the checked wire representation to the chosen adapter. */
export async function prepareImageInput(
  provider: ImageGenerationProvider,
  model: string,
  request: Pick<ImageGenerationRequest, "input_images" | "mask">,
  signal: AbortSignal,
): Promise<PreparedImageInput> {
  const protocol = imageInputProtocol(provider, model)
  const images = request.input_images ?? []
  const maskField = "maskField" in protocol ? protocol.maskField : null
  const limit = Math.min(maxReferences, protocol.maxReferences)
  if (images.length > limit || (request.mask && !maskField)) {
    throw new AppError("IMAGE_GENERATION_EDIT_UNSUPPORTED", imageEditingFailureDetailsSchema.parse({
      edit_reason: limit === 0 ? "editing_unsupported" : images.length > limit ? "too_many_references" : "mask_unsupported",
      max_input_images: limit,
    }))
  }
  if (images.length) await validateImageFiles(images, request.mask, signal)
  signal.throwIfAborted()
  switch (protocol.provider) {
    case "openai":
    case "openai_compatible": {
      if (!images.length) return { provider: protocol.provider, edit: null }
      const edit = new FormData()
      for (const [index, image] of images.entries()) {
        edit.append("image[]", imageBlob(image), `input-${index}.${image.mime_type.split("/")[1]}`)
      }
      if (request.mask && maskField) edit.set(maskField, imageBlob(request.mask), "mask.png")
      return { provider: protocol.provider, edit }
    }
    case "google_gemini":
      return { provider: protocol.provider, parts: images.map((image) => ({ inlineData: { mimeType: image.mime_type, data: image.data_base64 } })) }
    case "alibaba_bailian":
      return { provider: protocol.provider, content: images.map((image) => ({ image: inputImageDataUrl(image) })) }
    case "fal":
    case "replicate":
    case "together": {
      const { provider, field } = protocol
      if (!images.length) return { provider, fields: {} }
      if (field === "image_url" || field === "input_image") {
        const [only] = images
        if (images.length !== 1 || !only) throw new AppError("IMAGE_GENERATION_EDIT_UNSUPPORTED")
        return { provider, fields: { [field]: inputImageDataUrl(only) } }
      }
      return { provider, fields: { [field]: images.map(inputImageDataUrl) } }
    }
    case "stability":
      return { provider: protocol.provider }
  }
}

function imageBlob(image: InputImage): Blob {
  return new Blob([Buffer.from(image.data_base64, "base64")], { type: image.mime_type })
}

async function validateImageFiles(images: InputImage[], maskImage: InputImage | undefined, signal: AbortSignal): Promise<void> {
  try {
    let totalBytes = 0
    const inspect = async (image: InputImage, requireTransparency = false): Promise<Metadata> => {
      const bytes = Buffer.from(image.data_base64, "base64")
      totalBytes += bytes.length
      if (bytes.length > imageEditingLimits.maxImageBytes || totalBytes > imageEditingLimits.maxTotalBytes ||
        bytes.toString("base64") !== image.data_base64 || detectSafeRasterImage(bytes) !== image.mime_type) {
        throw new Error("invalid image bytes")
      }
      const imageReader = sharp(bytes, { limitInputPixels: imageEditingLimits.maxPixels })
      const metadata = await imageReader.metadata()
      if (!metadata.width || !metadata.height || (metadata.pages ?? 1) > 1) throw new Error("invalid image dimensions")
      // Decode before forwarding: a valid header alone does not establish a usable image.
      const stats = await imageReader.stats()
      if (requireTransparency && stats.isOpaque) throw new Error("mask_has_no_editable_region")
      return metadata
    }
    const originals: Metadata[] = []
    for (const image of images) {
      signal.throwIfAborted()
      originals.push(await inspect(image))
    }
    if (maskImage) {
      signal.throwIfAborted()
      const mask = await inspect(maskImage, true)
      if (maskImage.mime_type !== "image/png" || !mask.hasAlpha ||
        mask.width !== originals[0]?.width || mask.height !== originals[0]?.height) {
        throw new Error("invalid edit mask")
      }
    }
  } catch {
    signal.throwIfAborted()
    throw new AppError("IMAGE_GENERATION_INPUT_INVALID")
  }
}

function inputImageDataUrl(image: InputImage): string {
  return `data:${image.mime_type};base64,${image.data_base64}`
}
