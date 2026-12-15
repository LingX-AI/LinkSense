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
  rawTextFromContext: z.literal(true).optional(),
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
                collected.chunks[context.childChunkIndex]!,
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

  const markdown = new Map<string, string>()
  for (const context of contexts) {
    markdown.set(
      context.selfRef,
      createMarkdown(
        context,
        inventory.get(context.selfRef)!,
        descriptions.get(context.selfRef) ?? null,
      ),
    )
  }

  const chunks = collected.chunks.map((chunk) =>
    projectChunk(
      chunk,
      collected.slots[chunk.chunkIndex]!,
      markdown,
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
  chunks: HybridChunk[]
  slots: ImageSlot[][]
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

  const byRef = new Map(candidates.map((candidate) => [candidate.selfRef, candidate]))
  if (byRef.size !== candidates.length) throw invalidPosition()

  // A long paragraph or table can be split across chunks. Its descendants
  // alone cannot identify the fragment that contains a particular picture.
  const owners = new Map<string, HybridChunk | null>()
  for (const chunk of chunks) {
    for (const ref of chunk.docItems) {
      if (owners.has(ref) && byRef.has(ref)) throw invalidPosition()
      owners.set(ref, owners.has(ref) ? null : chunk)
    }
  }

  const needsRecovery = candidates.some(
    (image) => image.contentLayer === "body" && !owners.has(image.selfRef),
  )
  const hasExtraMarkers =
    candidates.length > 0 &&
    chunks.some((chunk) => {
      const linked = chunk.docItems.filter((ref) => byRef.has(ref)).length
      return linked > 0 && countPlaceholders(chunkBody(chunk)) > linked
    })
  const hierarchy =
    needsRecovery || hasExtraMarkers
      ? readDoclingBodyHierarchy(document, owners, byRef)
      : null
  const positioned = new Map<string, HybridChunk>()
  const kept: HybridChunk[] = []
  const slots: ImageSlot[][] = []
  for (const chunk of chunks) {
    const ordered = chunkImageSlots(chunk, byRef, hierarchy)
    // A rejected image may be the entire body of this chunk. Keep the
    // projected indexes contiguous for parenting and model context lookup.
    if (
      ordered.length > 0 &&
      ordered.every((slot) => slot === null) &&
      chunkBody(chunk).replaceAll(DOCLING_HYBRID_IMAGE_PLACEHOLDER, "").trim() === ""
    )
      continue

    const target = { ...chunk, chunkIndex: kept.length }
    if (hierarchy?.headings.size) cleanImageHeadings(target, hierarchy.headings)
    kept.push(target)
    slots.push(ordered)
    for (const image of ordered) {
      if (image === null || image === "literal") continue
      if (positioned.has(image.selfRef)) throw invalidPosition()
      positioned.set(image.selfRef, target)
    }
  }
  if (kept.length === 0) {
    throw new KnowledgeProcessingError("KNOWLEDGE_DOCUMENT_COVERAGE_INVALID")
  }

  const contexts: ImageContext[] = []
  const orderedCandidates =
    needsRecovery && hierarchy ? hierarchy.orderedCandidates : candidates
  for (const candidate of orderedCandidates) {
    const chunk = positioned.get(candidate.selfRef)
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
  return { candidates, contexts, chunks: kept, slots }
}

// A null slot is a proven image marker whose asset cannot be placed safely.
// A literal survives projection and still occupies its position in the text.
type ImageSlot = ImageCandidate | "literal" | null

type DoclingBodyHierarchy = {
  orderedCandidates: ImageCandidate[]
  markers: Map<string, ImageSlot[]>
  positions: Map<string, number>
  headings: Map<string, string>
}

function chunkImageSlots(
  chunk: HybridChunk,
  candidates: ReadonlyMap<string, ImageCandidate>,
  hierarchy: DoclingBodyHierarchy | null,
): ImageSlot[] {
  const body = chunkBody(chunk)
  const count = countPlaceholders(body)
  const textCount = countPlaceholders(chunk.text)
  const exact = chunk.docItems.filter((ref) => candidates.has(ref))
  if (count < exact.length || textCount < exact.length) throw invalidPosition()
  if (count === 0) return []
  if (textCount !== count && !chunk.text.endsWith(body)) return []

  // Preserve the original exact mapping when no extra picture was rendered.
  // A known literal in the same source prevents treating it as the image.
  if (count === exact.length) {
    if (chunk.docItems.some((ref) => hierarchy?.markers.get(ref)?.includes("literal")))
      return []
    return exact.map((ref) => candidates.get(ref)!)
  }

  const slots: ImageSlot[] = []
  let previous = -1
  for (const ref of chunk.docItems) {
    const direct = candidates.get(ref)
    const markers = hierarchy?.markers.get(ref)
    // When mixing exact and inferred slots, both orders must agree.
    if (direct || markers) {
      const position = hierarchy?.positions.get(ref)
      if (position === undefined || position <= previous) return []
      previous = position
    }
    if (direct) {
      slots.push(direct)
      continue
    }
    for (const slot of markers ?? []) slots.push(slot)
  }
  // A surplus marker can be literal prose. Never assign the first N slots
  // or strip markers that cannot be identified from the source.
  if (slots.length > count && exact.length === 0 && !slots.includes("literal")) {
    return Array<ImageSlot>(count).fill(null)
  }
  if (slots.length !== count || slots.every((slot) => slot === "literal")) return []
  return slots
}

// A contextualized chunk can repeat a heading with its own image markers.
// Only the trailing body is covered by the chunk's document item references.
function chunkBody(chunk: HybridChunk): string {
  if ("rawTextFromContext" in chunk && chunk.rawTextFromContext) {
    const prefix = [...chunk.headings, ...chunk.captions].join("\n") + "\n"
    if (prefix !== "\n" && chunk.rawText.startsWith(prefix))
      return chunk.rawText.slice(prefix.length)
  }
  return chunk.rawText
}

function cleanImageHeadings(chunk: HybridChunk, replacements: Map<string, string>): void {
  if (!chunk.headings.some((heading) => replacements.has(heading))) return
  const prefix = chunk.headings.join("\n") + "\n"
  if (!chunk.text.startsWith(prefix)) return
  const headings = chunk.headings
    .map((heading) => replacements.get(heading) ?? heading)
    .filter(Boolean)
  const next = headings.length ? headings.join("\n") + "\n" : ""
  if (
    "rawTextFromContext" in chunk &&
    chunk.rawTextFromContext &&
    chunk.rawText === chunk.text
  ) {
    chunk.rawText = next + chunk.rawText.slice(prefix.length)
  }
  chunk.headings = headings
  chunk.text = next + chunk.text.slice(prefix.length)
  chunk.numTokens = Math.max(1, cl100kTokenEstimator.count(chunk.text))
}

/**
 * Hybrid can omit the picture ref for an inline run or a rich table cell.
 * Keep each marker with its closest referenced owner, in rendering order.
 * Neither candidate storage order nor a global count proves ownership.
 */
function readDoclingBodyHierarchy(
  document: Record<string, unknown>,
  owners: ReadonlyMap<string, HybridChunk | null>,
  candidates: ReadonlyMap<string, ImageCandidate>,
): DoclingBodyHierarchy {
  const markers = new Map<string, ImageSlot[]>()
  const orderedCandidates: ImageCandidate[] = []
  const positions = new Map<string, number>()
  const pending: BodyEntry[] = [{ ref: "#/body", parent: "", owner: "" }]
  const headings = new Map<string, string>()
  const literalHeadings = new Set<string>()
  let lastExact = -1
  // The next exact reference bounds only the intervening inferred slots.
  const sinceExact: Array<{ slots: ImageSlot[]; index: number; chunkIndex: number }> = []

  while (pending.length > 0) {
    const entry = pending.pop()!
    if ("text" in entry) {
      appendLiterals(markers, entry.owner, entry.text)
      continue
    }
    const { ref, parent, owner } = entry
    if (positions.has(ref)) continue
    const node = resolveDoclingNode(document, ref)
    if (!node || (parent && readDoclingRef(node.parent) !== parent)) continue
    if (node.content_layer && node.content_layer !== "body") continue
    positions.set(ref, positions.size)

    const source = owners.has(ref) ? ref : owner
    const candidate = candidates.get(ref)
    if (candidate) {
      orderedCandidates.push(candidate)
      const exact = owners.get(ref)
      if (exact) {
        for (const entry of sinceExact) {
          if (entry.chunkIndex > exact.chunkIndex) entry.slots[entry.index] = null
        }
        sinceExact.length = 0
        lastExact = exact.chunkIndex
        continue
      }
    }

    if (source && node.label === "picture") {
      const slots = markers.get(source) ?? []
      const chunk = owners.get(source)
      if (
        candidate &&
        chunk &&
        chunk.chunkIndex >= lastExact &&
        (candidate.pageNumber === null ||
          chunk.pageNumbers.length === 0 ||
          chunk.pageNumbers.includes(candidate.pageNumber))
      ) {
        sinceExact.push({ slots, index: slots.length, chunkIndex: chunk.chunkIndex })
        slots.push(candidate)
      } else {
        slots.push(null)
      }
      markers.set(source, slots)
      continue
    }
    if (source && typeof node.text === "string") appendLiterals(markers, source, node.text)
    if (node.label === "title" || node.label === "section_header") {
      if (typeof node.text === "string" && node.text) {
        literalHeadings.add(node.text)
      } else {
        const heading = inlineImageHeading(document, node)
        if (heading)
          headings.set(
            heading,
            heading.replaceAll(DOCLING_HYBRID_IMAGE_PLACEHOLDER, "").trim(),
          )
      }
    }

    for (const child of orderedChildren(node, ref, source).reverse()) pending.push(child)
  }

  // An exact ref still works with older documents missing body links.
  for (const candidate of candidates.values()) {
    if (!positions.has(candidate.selfRef)) {
      orderedCandidates.push(candidate)
    }
  }
  for (const literal of literalHeadings) headings.delete(literal)
  return { markers, orderedCandidates, headings, positions }
}

type BodyEntry =
  { ref: string; parent: string; owner: string } | { text: string; owner: string }

function orderedChildren(
  node: Record<string, unknown>,
  parent: string,
  owner: string,
): BodyEntry[] {
  const children = Array.isArray(node.children) ? node.children.map(readDoclingRef) : []
  const cells = isRecord(node.data) ? node.data.table_cells : undefined
  if (!owner || !Array.isArray(cells)) {
    return children.flatMap((ref) => (ref ? [{ ref, parent, owner }] : []))
  }
  // Markdown renders rich cells by grid coordinates, not insertion order.
  const linked = new Set(children)
  const ordered = cells
    .filter(isRecord)
    .sort(
      (a, b) =>
        Number(a.start_row_offset_idx) - Number(b.start_row_offset_idx) ||
        Number(a.start_col_offset_idx) - Number(b.start_col_offset_idx),
    )
  const entries: BodyEntry[] = []
  for (const cell of ordered) {
    const ref = readDoclingRef(cell.ref)
    if (ref && linked.has(ref)) entries.push({ ref, parent, owner })
    else if (
      typeof cell.text === "string" &&
      cell.text.includes(DOCLING_HYBRID_IMAGE_PLACEHOLDER)
    ) {
      entries.push({ text: cell.text, owner })
    }
  }
  return entries
}

function appendLiterals(
  markers: Map<string, ImageSlot[]>,
  source: string,
  text: string,
): void {
  const count = countPlaceholders(text)
  if (!count) return
  const slots = markers.get(source) ?? []
  for (let i = 0; i < count; i++) slots.push("literal")
  markers.set(source, slots)
}

// Rich headings are repeated in context, outside docItems. Only remove an
// image marker when the inline runs reproduce the entire heading verbatim.
function inlineImageHeading(
  document: Record<string, unknown>,
  node: Record<string, unknown>,
): string | undefined {
  if (node.text !== "" || !Array.isArray(node.children) || node.children.length !== 1)
    return
  const ref = readDoclingRef(node.children[0])
  const group = ref && resolveDoclingNode(document, ref)
  if (
    !group ||
    group.label !== "inline" ||
    readDoclingRef(group.parent) !== node.self_ref ||
    !Array.isArray(group.children)
  )
    return
  let heading = ""
  for (const link of group.children) {
    const runRef = readDoclingRef(link)
    const run = runRef && resolveDoclingNode(document, runRef)
    if (!run || readDoclingRef(run.parent) !== ref) return
    if (run.label === "picture") heading += DOCLING_HYBRID_IMAGE_PLACEHOLDER
    else if (
      typeof run.text === "string" &&
      !run.text.includes(DOCLING_HYBRID_IMAGE_PLACEHOLDER)
    )
      heading += run.text
    else return
  }
  return heading.includes(DOCLING_HYBRID_IMAGE_PLACEHOLDER) ? heading : undefined
}

function resolveDoclingNode(
  document: Record<string, unknown>,
  selfRef: string,
): Record<string, unknown> | undefined {
  if (!selfRef.startsWith("#/")) return undefined
  let current: unknown = document
  for (const rawToken of selfRef.slice(2).split("/")) {
    const token = rawToken.replaceAll("~1", "/").replaceAll("~0", "~")
    if (Array.isArray(current)) {
      if (!/^\d+$/u.test(token)) return undefined
      const index = Number(token)
      if (!Number.isSafeInteger(index) || index >= current.length) {
        return undefined
      }
      current = current[index]
    } else {
      if (!isRecord(current) || !Object.hasOwn(current, token)) {
        return undefined
      }
      current = Reflect.get(current, token)
    }
  }
  if (!isRecord(current) || Reflect.get(current, "self_ref") !== selfRef) {
    return undefined
  }
  return current
}

function readDoclingRef(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.$ref !== "string") {
    return undefined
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
  slots: readonly ImageSlot[],
  markdown: ReadonlyMap<string, string>,
  maximumTokens: number,
): HybridChunk {
  if (slots.length === 0) return chunk
  const ordered = slots.map((slot) => {
    if (slot === null) return ""
    if (slot === "literal") return DOCLING_HYBRID_IMAGE_PLACEHOLDER
    const replacement = markdown.get(slot.selfRef)
    if (!replacement) throw invalidPosition()
    return replacement
  })
  const body = chunkBody(chunk)
  const projected = replacePlaceholders(body, ordered)
  const rawText = chunk.rawText.slice(0, -body.length) + projected
  const text = chunk.text.endsWith(body)
    ? chunk.text.slice(0, -body.length) + projected
    : replacePlaceholders(chunk.text, ordered)
  const tokens = cl100kTokenEstimator.count(text)
  if (tokens > maximumTokens) {
    throw new KnowledgeProcessingError("KNOWLEDGE_DOCUMENT_STRUCTURE_INVALID")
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
