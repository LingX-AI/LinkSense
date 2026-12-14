import {
  imageUnderstandingDescriptionSchema,
  type ImageUnderstandingDescription,
  type ImageUnderstandingSnapshot,
} from "@linksense/shared"
import pLimit from "p-limit"
import { z } from "zod"

import {
  createAssetReferenceId,
  normalizeAssetUri,
} from "./asset-processor.js"
import {
  assertDoclingDocumentContract,
  doclingImageBearingCollections,
} from "./docling-document-contract.js"
import {
  DOCLING_HYBRID_IMAGE_PLACEHOLDER,
  type HybridChunk,
  type HybridChunkResult,
} from "./docling-hybrid.js"
import { KnowledgeProcessingError } from "./errors.js"
import type { ImageUnderstandingClient } from "./image-understanding-client.js"
import type { ResolvedImageUnderstandingRuntime } from "../system/image-understanding-settings.js"
import { cl100kTokenEstimator } from "./token-estimator.js"

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u)
const assetReferenceSchema = z.string().uuid()

const projectedImageSchema = z.strictObject({
  selfRef: z.string().min(1),
  sourceUri: z.string().min(1),
  assetReferenceId: assetReferenceSchema,
  pageNumber: z.number().int().positive().nullable(),
  headings: z.array(z.string()),
  captions: z.array(z.string()),
  childChunkIndex: z.number().int().nonnegative(),
  description: imageUnderstandingDescriptionSchema.nullable(),
})

const projectedChunkSchema = z.strictObject({
  chunkIndex: z.number().int().nonnegative(),
  text: z.string().min(1),
  rawText: z.string().min(1),
  numTokens: z.number().int().positive(),
  headings: z.array(z.string()),
  captions: z.array(z.string()),
  docItems: z.array(z.string().min(1)).min(1),
  pageNumbers: z.array(z.number().int().positive()),
  metadata: z.record(z.string(), z.unknown()),
})

export const imageProjectionSchema = z
  .strictObject({
    filename: z.string().min(1),
    configDigest: sha256Schema,
    images: z.array(projectedImageSchema),
    chunks: z.array(projectedChunkSchema).min(1),
  })
  .superRefine((projection, context) => {
    for (const [index, chunk] of projection.chunks.entries()) {
      if (chunk.chunkIndex !== index) {
        context.addIssue({
          code: "custom",
          path: ["chunks", index, "chunkIndex"],
          message: "invalid projected chunk order",
        })
      }
    }
    const selfRefs = projection.images.map((image) => image.selfRef)
    if (new Set(selfRefs).size !== selfRefs.length) {
      context.addIssue({
        code: "custom",
        path: ["images"],
        message: "image self refs must be unique",
      })
    }
  })

export type ImageProjection = z.infer<typeof imageProjectionSchema>

export type ImageProjectionAsset = {
  assetReferenceId: string
  safeSha256: string
  bytes: Buffer
}

export async function buildImageProjection(input: {
  filename: string
  doclingJson: unknown
  originalSha256: string
  hybrid: HybridChunkResult
  assets: readonly ImageProjectionAsset[]
  snapshot: ImageUnderstandingSnapshot
  runtime: ResolvedImageUnderstandingRuntime | null
  client: ImageUnderstandingClient
  concurrency: number
  projectionMaximumTokens: number
  signal?: AbortSignal
  onProgress?: (completed: number, total: number) => Promise<void> | void
}): Promise<ImageProjection> {
  assertDoclingDocumentContract(input.doclingJson)
  const collected = collectImageContexts(
    input.doclingJson,
    input.hybrid.chunks,
  )
  const contexts = collected.contexts
  const inventory = mapAssets(
    input.originalSha256,
    collected.candidates,
    input.assets,
  )
  const descriptions = new Map<string, ImageUnderstandingDescription>()

  if (input.snapshot.enabled && contexts.length > 0) {
    if (input.runtime === null) {
      throw new KnowledgeProcessingError(
        "KNOWLEDGE_IMAGE_MODEL_CONFIGURATION_CHANGED",
      )
    }
    const limit = pLimit(assertConcurrency(input.concurrency))
    const failed = new AbortController()
    const signal = input.signal
      ? AbortSignal.any([input.signal, failed.signal])
      : failed.signal
    let completed = 0
    const tasks = contexts.map((context) =>
      limit(async () => {
        try {
          assertNotAborted(signal)
          const asset = inventory.get(context.selfRef)
          if (!asset) throw invalidPosition()
          const description = await input.client.describe(
            {
              image: asset.bytes,
              pageNumber: context.pageNumber,
              headings: context.headings,
              captions: context.captions,
              nearbyText: nearbyText(
                input.hybrid.chunks[context.childChunkIndex]!,
              ),
            },
            input.runtime!,
            signal,
          )
          descriptions.set(
            context.selfRef,
            imageUnderstandingDescriptionSchema.parse(description),
          )
          completed += 1
          await input.onProgress?.(completed, contexts.length)
        } catch (error) {
          failed.abort()
          throw error
        }
      }),
    )
    try {
      await Promise.all(tasks)
    } catch (error) {
      failed.abort()
      await Promise.allSettled(tasks)
      throw error
    }
  }

  const byChunk = new Map<number, ImageContext[]>()
  for (const context of contexts) {
    const items = byChunk.get(context.childChunkIndex) ?? []
    items.push(context)
    byChunk.set(context.childChunkIndex, items)
  }

  const chunks = input.hybrid.chunks.map((chunk) =>
    projectChunk(
      chunk,
      byChunk.get(chunk.chunkIndex) ?? [],
      inventory,
      descriptions,
      input.projectionMaximumTokens,
    ),
  )
  return imageProjectionSchema.parse({
    filename: input.filename,
    configDigest: input.snapshot.config_digest,
    images: contexts.map((context) => ({
      selfRef: context.selfRef,
      sourceUri: context.sourceUri,
      assetReferenceId: inventory.get(context.selfRef)!.assetReferenceId,
      pageNumber: context.pageNumber,
      headings: context.headings,
      captions: context.captions,
      childChunkIndex: context.childChunkIndex,
      description: descriptions.get(context.selfRef) ?? null,
    })),
    chunks,
  })
}

type ImageContext = {
  selfRef: string
  sourceUri: string
  pageNumber: number | null
  headings: string[]
  captions: string[]
  childChunkIndex: number
}

type ImageCandidate = Pick<
  ImageContext,
  "selfRef" | "sourceUri" | "pageNumber"
> & {
  contentLayer: string
}

type CollectedImageContexts = {
  candidates: ImageCandidate[]
  contexts: ImageContext[]
}

function collectImageContexts(
  document: Record<string, unknown>,
  chunks: readonly HybridChunk[],
): CollectedImageContexts {
  const candidates: ImageCandidate[] = []
  for (const collection of doclingImageBearingCollections()) {
    const value = Reflect.get(document, collection.propertyName)
    if (value === undefined) continue
    let entries: Array<[string, unknown]>
    if (collection.containerKind === "array" && Array.isArray(value)) {
      entries = value.map((entry, index) => [String(index), entry])
    } else if (collection.containerKind === "record" && isRecord(value)) {
      entries = Object.entries(value)
    } else {
      throw invalidPosition()
    }
    for (const [location, rawItem] of entries) {
      if (!isRecord(rawItem)) throw invalidPosition()
      const image = Reflect.get(rawItem, "image")
      if (image === undefined || image === null) continue
      if (!isRecord(image) || typeof image.uri !== "string") {
        throw invalidPosition()
      }
      const fallback = `#/${escapePointer(collection.propertyName)}/${escapePointer(location)}`
      const rawSelfRef = Reflect.get(rawItem, "self_ref")
      if (rawSelfRef !== undefined && typeof rawSelfRef !== "string") {
        throw invalidPosition()
      }
      const rawContentLayer = Reflect.get(rawItem, "content_layer")
      if (
        rawContentLayer !== undefined &&
        typeof rawContentLayer !== "string"
      ) {
        throw invalidPosition()
      }
      candidates.push({
        selfRef: rawSelfRef ?? fallback,
        sourceUri: normalizeAssetUri(image.uri),
        pageNumber: extractPageNumber(rawItem),
        contentLayer: rawContentLayer ?? "body",
      })
    }
  }

  const seen = new Set<string>()
  const exactChunks = new Map<string, HybridChunk>()
  const unchunkedBody: ImageCandidate[] = []
  for (const candidate of candidates) {
    if (seen.has(candidate.selfRef)) throw invalidPosition()
    seen.add(candidate.selfRef)
    const matches = chunks.filter((chunk) =>
      chunk.docItems.includes(candidate.selfRef),
    )
    if (matches.length > 1) throw invalidPosition()
    if (matches.length === 0) {
      if (candidate.contentLayer === "body") unchunkedBody.push(candidate)
      continue
    }
    exactChunks.set(candidate.selfRef, matches[0]!)
  }

  const recovery = recoverUnchunkedBodyImages(
    document,
    candidates,
    exactChunks,
    unchunkedBody,
    chunks,
  )
  const contexts: ImageContext[] = []
  for (const candidate of recovery.orderedCandidates) {
    const chunk =
      exactChunks.get(candidate.selfRef) ??
      recovery.recoveredChunks.get(candidate.selfRef)
    if (!chunk) continue
    contexts.push({
      selfRef: candidate.selfRef,
      sourceUri: candidate.sourceUri,
      pageNumber: candidate.pageNumber ?? chunk.pageNumbers[0] ?? null,
      headings: [...chunk.headings],
      captions: [...chunk.captions],
      childChunkIndex: chunk.chunkIndex,
    })
  }
  return { candidates, contexts }
}

type RecoveredImageAssignments = {
  recoveredChunks: ReadonlyMap<string, HybridChunk>
  orderedCandidates: readonly ImageCandidate[]
}

/**
 * Some Hybrid results retain image placeholders but omit the corresponding
 * picture docItems. Recovery requires both Docling body ownership evidence and
 * reading-order evidence; storage order and placeholder counts alone are not
 * sufficient to associate an image with a chunk.
 */
function recoverUnchunkedBodyImages(
  document: Record<string, unknown>,
  candidates: readonly ImageCandidate[],
  exactChunks: ReadonlyMap<string, HybridChunk>,
  unchunkedBody: readonly ImageCandidate[],
  chunks: readonly HybridChunk[],
): RecoveredImageAssignments {
  const recoveredChunks = new Map<string, HybridChunk>()
  if (unchunkedBody.length === 0) {
    return { recoveredChunks, orderedCandidates: candidates }
  }

  const candidateRefs = new Set(candidates.map((candidate) => candidate.selfRef))
  const hierarchy = readDoclingBodyHierarchy(document, candidateRefs)
  const bodyCandidates = candidates.filter((candidate) =>
    candidate.contentLayer === "body",
  )
  if (
    bodyCandidates.some(
      (candidate) => !hierarchy.positions.has(candidate.selfRef),
    )
  ) {
    throw invalidPosition()
  }

  const readingOrder = bodyCandidates.sort(
    (left, right) =>
      hierarchy.positions.get(left.selfRef)! -
      hierarchy.positions.get(right.selfRef)!,
  )
  const remainingCandidates = candidates.filter(
    (candidate) => candidate.contentLayer !== "body",
  )
  const unchunkedRefs = new Set(
    unchunkedBody.map((candidate) => candidate.selfRef),
  )

  for (const chunk of chunks) {
    const hasExactImage = chunk.docItems.some((selfRef) =>
      exactChunks.has(selfRef),
    )
    const rawCount = countPlaceholders(chunk.rawText)
    const textCount = countPlaceholders(chunk.text)
    if (hasExactImage || rawCount === 0) continue
    if (rawCount !== textCount) throw invalidPosition()

    const evidence = new Set<string>()
    for (const docItem of chunk.docItems) {
      const descendants = hierarchy.descendantCandidates.get(docItem)
      if (!descendants) throw invalidPosition()
      for (const selfRef of descendants) {
        if (exactChunks.has(selfRef) || evidence.has(selfRef)) {
          throw invalidPosition()
        }
        if (unchunkedRefs.has(selfRef)) evidence.add(selfRef)
      }
    }
    const orderedEvidence = [...evidence].sort(
      (left, right) =>
        hierarchy.positions.get(left)! - hierarchy.positions.get(right)!,
    )
    if (orderedEvidence.length !== rawCount) throw invalidPosition()
    for (const selfRef of orderedEvidence) {
      if (recoveredChunks.has(selfRef)) throw invalidPosition()
      recoveredChunks.set(selfRef, chunk)
    }
  }
  if (recoveredChunks.size !== unchunkedBody.length) throw invalidPosition()

  const nextExactChunkIndexes = new Array<number | null>(readingOrder.length)
  let nextExactChunkIndex: number | null = null
  for (let index = readingOrder.length - 1; index >= 0; index -= 1) {
    nextExactChunkIndexes[index] = nextExactChunkIndex
    const exact = exactChunks.get(readingOrder[index]!.selfRef)
    if (exact) nextExactChunkIndex = exact.chunkIndex
  }

  let previousExactChunkIndex: number | null = null
  for (const [index, candidate] of readingOrder.entries()) {
    const exact = exactChunks.get(candidate.selfRef)
    if (exact) {
      previousExactChunkIndex = exact.chunkIndex
      continue
    }
    if (!unchunkedRefs.has(candidate.selfRef)) continue
    const chunk = recoveredChunks.get(candidate.selfRef)
    if (!chunk) throw invalidPosition()
    const next = nextExactChunkIndexes[index] ?? null
    if (
      (previousExactChunkIndex !== null &&
        chunk.chunkIndex <= previousExactChunkIndex) ||
      (next !== null && chunk.chunkIndex >= next)
    ) {
      throw invalidPosition()
    }
  }

  return {
    recoveredChunks,
    orderedCandidates: [...readingOrder, ...remainingCandidates],
  }
}

type DoclingBodyHierarchy = {
  positions: ReadonlyMap<string, number>
  descendantCandidates: ReadonlyMap<string, readonly string[]>
}

function readDoclingBodyHierarchy(
  document: Record<string, unknown>,
  candidateRefs: ReadonlySet<string>,
): DoclingBodyHierarchy {
  const positions = new Map<string, number>()
  const descendantCandidates = new Map<string, readonly string[]>()
  const visited = new Set<string>()
  let position = 0

  const traverse = (selfRef: string, expectedParent: string): readonly string[] => {
    if (visited.has(selfRef)) throw invalidPosition()
    visited.add(selfRef)
    const node = resolveDoclingNode(document, selfRef)
    if (readDoclingRef(Reflect.get(node, "parent")) !== expectedParent) {
      throw invalidPosition()
    }
    positions.set(selfRef, position)
    position += 1

    const descendants: string[] = candidateRefs.has(selfRef) ? [selfRef] : []
    const children = Reflect.get(node, "children")
    if (!Array.isArray(children)) throw invalidPosition()
    for (const child of children) {
      const childRef = readDoclingRef(child)
      descendants.push(...traverse(childRef, selfRef))
    }
    descendantCandidates.set(selfRef, descendants)
    return descendants
  }

  const body = resolveDoclingNode(document, "#/body")
  const children = Reflect.get(body, "children")
  if (!Array.isArray(children)) throw invalidPosition()
  for (const child of children) {
    traverse(readDoclingRef(child), "#/body")
  }
  return { positions, descendantCandidates }
}

function resolveDoclingNode(
  document: Record<string, unknown>,
  selfRef: string,
): Record<string, unknown> {
  if (!selfRef.startsWith("#/")) throw invalidPosition()
  let current: unknown = document
  for (const rawToken of selfRef.slice(2).split("/")) {
    const token = rawToken.replaceAll("~1", "/").replaceAll("~0", "~")
    if (Array.isArray(current)) {
      if (!/^\d+$/u.test(token)) throw invalidPosition()
      const index = Number(token)
      if (!Number.isSafeInteger(index) || index >= current.length) {
        throw invalidPosition()
      }
      current = current[index]
    } else {
      if (!isRecord(current) || !Object.hasOwn(current, token)) {
        throw invalidPosition()
      }
      current = Reflect.get(current, token)
    }
  }
  if (!isRecord(current) || Reflect.get(current, "self_ref") !== selfRef) {
    throw invalidPosition()
  }
  return current
}

function readDoclingRef(value: unknown): string {
  if (!isRecord(value) || typeof value.$ref !== "string") {
    throw invalidPosition()
  }
  return value.$ref
}

function mapAssets(
  originalSha256: string,
  candidates: readonly ImageCandidate[],
  assets: readonly ImageProjectionAsset[],
): Map<string, ImageProjectionAsset> {
  const byReference = new Map(
    assets.map((asset) => [
      assetReferenceSchema.parse(asset.assetReferenceId),
      {
        ...asset,
        safeSha256: sha256Schema.parse(asset.safeSha256),
      },
    ]),
  )
  if (byReference.size !== assets.length) throw invalidPosition()
  const used = new Set<string>()
  const result = new Map<string, ImageProjectionAsset>()
  for (const candidate of candidates) {
    const matches = assets.filter(
      (asset) =>
        createAssetReferenceId({
          originalSha256,
          sourceUri: candidate.sourceUri,
          safeSha256: asset.safeSha256,
        }) === asset.assetReferenceId,
    )
    if (matches.length !== 1) throw invalidPosition()
    const match = matches[0]!
    result.set(candidate.selfRef, match)
    used.add(match.assetReferenceId)
  }
  if (used.size !== assets.length) throw invalidPosition()
  return result
}

function projectChunk(
  chunk: HybridChunk,
  contexts: readonly ImageContext[],
  inventory: ReadonlyMap<string, ImageProjectionAsset>,
  descriptions: ReadonlyMap<string, ImageUnderstandingDescription>,
  maximumTokens: number,
): HybridChunk {
  if (contexts.length === 0) return { ...chunk }
  const documentedSelfRefs = chunk.docItems.filter((selfRef) =>
    contexts.some((context) => context.selfRef === selfRef),
  )
  const imageSelfRefs =
    documentedSelfRefs.length === 0
      ? contexts.map((context) => context.selfRef)
      : documentedSelfRefs
  if (
    imageSelfRefs.length !== contexts.length ||
    countPlaceholders(chunk.rawText) !== contexts.length ||
    countPlaceholders(chunk.text) !== contexts.length
  ) {
    throw invalidPosition()
  }
  const ordered = imageSelfRefs.map((selfRef) => {
    const context = contexts.find((item) => item.selfRef === selfRef)
    const asset = inventory.get(selfRef)
    if (!context || !asset) throw invalidPosition()
    return createMarkdown(context, asset, descriptions.get(selfRef) ?? null)
  })
  const rawText = replacePlaceholders(chunk.rawText, ordered)
  const text = replacePlaceholders(chunk.text, ordered)
  const tokens = cl100kTokenEstimator.count(text)
  if (tokens > maximumTokens) {
    throw new KnowledgeProcessingError(
      "KNOWLEDGE_DOCUMENT_STRUCTURE_INVALID",
    )
  }
  return {
    ...chunk,
    rawText,
    text,
    numTokens: Math.max(1, tokens),
  }
}

function createMarkdown(
  context: ImageContext,
  asset: ImageProjectionAsset,
  description: ImageUnderstandingDescription | null,
): string {
  const page = context.pageNumber === null ? null : `第 ${context.pageNumber} 页`
  const caption = context.captions.map(cleanInline).filter(Boolean).join("；")
  const alt = cleanAlt(
    description?.description ||
      caption ||
      (page === null ? "文档图片" : `文档图片（${page}）`),
  )
  return `![${alt}](kb-asset://${asset.assetReferenceId})`
}

function extractPageNumber(item: Record<string, unknown>): number | null {
  const provenance = Reflect.get(item, "prov")
  if (!Array.isArray(provenance) || provenance.length === 0) return null
  const pages = provenance
    .map((entry) =>
      isRecord(entry) && Number.isSafeInteger(entry.page_no)
        ? Number(entry.page_no)
        : null,
    )
    .filter((page): page is number => page !== null && page > 0)
  const unique = [...new Set(pages)]
  if (unique.length > 1) throw invalidPosition()
  return unique[0] ?? null
}

function nearbyText(chunk: HybridChunk): string {
  return chunk.rawText
    .replaceAll(DOCLING_HYBRID_IMAGE_PLACEHOLDER, "")
    .trim()
    .slice(0, 4_000)
}

function countPlaceholders(value: string): number {
  return value.split(DOCLING_HYBRID_IMAGE_PLACEHOLDER).length - 1
}

function replacePlaceholders(value: string, replacements: readonly string[]): string {
  let index = 0
  const result = value.replaceAll(
    DOCLING_HYBRID_IMAGE_PLACEHOLDER,
    () => replacements[index++] ?? "",
  )
  if (index !== replacements.length) throw invalidPosition()
  return result
}

function cleanAlt(value: string): string {
  return cleanInline(value).replaceAll("[", "\\[").replaceAll("]", "\\]")
}

function cleanInline(value: string): string {
  return value.replace(/\s+/gu, " ").trim().slice(0, 500)
}

function escapePointer(value: string): string {
  return value.replaceAll("~", "~0").replaceAll("/", "~1")
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function assertConcurrency(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 16) {
    throw invalidPosition()
  }
  return value
}

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new KnowledgeProcessingError("KNOWLEDGE_PROCESSING_CANCELLED")
  }
}

function invalidPosition(): KnowledgeProcessingError {
  return new KnowledgeProcessingError("KNOWLEDGE_IMAGE_POSITION_INVALID")
}
