import type {
  KnowledgeDocumentToolFailure,
} from "@linksense/shared"

export type KnowledgeDocumentToolErrorCode =
  KnowledgeDocumentToolFailure["code"]

type KnowledgeServiceOperation = "list" | "markdown" | "download"

export class KnowledgeServiceRequestError extends Error {
  constructor(
    readonly code: KnowledgeDocumentToolErrorCode,
    readonly retryable: boolean,
    readonly statusCode: number,
  ) {
    super(code)
    this.name = "KnowledgeServiceRequestError"
  }
}

export function knowledgeServiceErrorFromApi(
  operation: KnowledgeServiceOperation,
  statusCode: number,
  responseBody: unknown,
): KnowledgeServiceRequestError {
  const codes = knowledgeOperationCodes[operation]
  const value = asRecord(responseBody)
  const apiCode = typeof value.error_code === "string" ? value.error_code : null
  if (apiCode === "RUNNER_OPERATION_UNCERTAIN") {
    return new KnowledgeServiceRequestError(apiCode, false, statusCode)
  }
  if (apiCode === "KNOWLEDGE_NO_AVAILABLE_BASES") {
    return new KnowledgeServiceRequestError(
      "KNOWLEDGE_NO_AVAILABLE_BASES",
      false,
      409,
    )
  }
  if (apiCode === "VALIDATION_ERROR") {
    return new KnowledgeServiceRequestError(
      codes.invalid,
      false,
      400,
    )
  }
  if (
    apiCode === "AUTH_REQUIRED" ||
    apiCode === "FORBIDDEN" ||
    apiCode === "ACCESS_DENIED" ||
    apiCode === "KNOWLEDGE_BASE_NOT_FOUND" ||
    apiCode === "KNOWLEDGE_BASE_ACCESS_DENIED" ||
    apiCode === "KNOWLEDGE_BASE_DISABLED"
  ) {
    return new KnowledgeServiceRequestError(
      codes.forbidden,
      false,
      403,
    )
  }
  if (
    "notFound" in codes &&
    (apiCode === "KNOWLEDGE_DOCUMENT_NOT_FOUND" ||
      (operation === "download" && apiCode === "KNOWLEDGE_DOCUMENT_CONTENT_NOT_READY"))
  ) {
    return new KnowledgeServiceRequestError(
      codes.notFound,
      false,
      404,
    )
  }
  return new KnowledgeServiceRequestError(
    codes.unavailable,
    statusCode >= 500,
    statusCode >= 500 ? 503 : 400,
  )
}

const knowledgeOperationCodes = {
  list: {
    invalid: "KNOWLEDGE_DOCUMENT_LIST_INVALID",
    forbidden: "KNOWLEDGE_DOCUMENT_LIST_FORBIDDEN",
    unavailable: "KNOWLEDGE_DOCUMENT_LIST_UNAVAILABLE",
  },
  markdown: {
    invalid: "KNOWLEDGE_DOCUMENT_MARKDOWN_INVALID",
    forbidden: "KNOWLEDGE_DOCUMENT_MARKDOWN_FORBIDDEN",
    unavailable: "KNOWLEDGE_DOCUMENT_MARKDOWN_UNAVAILABLE",
    notFound: "KNOWLEDGE_DOCUMENT_MARKDOWN_NOT_FOUND",
  },
  download: {
    invalid: "KNOWLEDGE_DOCUMENT_DOWNLOAD_INVALID",
    forbidden: "KNOWLEDGE_DOCUMENT_DOWNLOAD_FORBIDDEN",
    unavailable: "KNOWLEDGE_DOCUMENT_DOWNLOAD_UNAVAILABLE",
    notFound: "KNOWLEDGE_DOCUMENT_DOWNLOAD_NOT_FOUND",
  },
} as const satisfies Record<KnowledgeServiceOperation, {
  invalid: KnowledgeDocumentToolErrorCode
  forbidden: KnowledgeDocumentToolErrorCode
  unavailable: KnowledgeDocumentToolErrorCode
  notFound?: KnowledgeDocumentToolErrorCode
}>

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}
