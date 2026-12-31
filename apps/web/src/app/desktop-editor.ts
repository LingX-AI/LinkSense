import { matchPath } from "react-router-dom"

// Only the pages opened by the desktop editor and their in-app detail routes.
// The marker controls layout, never access to the page or its resources.
const editorPaths = [
  "/settings/general",
  "/settings/profile",
  "/settings/quota",
  "/settings/personalization",
  "/settings/security",
  "/settings/mask",
  "/settings/sensitive-data",
  "/settings/credentials",
  "/settings/mcp",
  "/settings/weixin",
  "/settings/feedback",
  "/archived",
  "/automations",
  "/capabilities",
  "/capabilities/applications/new",
  "/capabilities/applications/:applicationId/external-access",
  "/capabilities/applications/:applicationId/usage",
  "/capabilities/applications/:applicationId/public-knowledge",
  "/capabilities/applications/:applicationId/public-knowledge/usage",
  "/capabilities/applications/:applicationId/public-knowledge/embed",
  "/applications/open/:openingId",
  "/applications/:applicationId/run/:conversationId",
  "/knowledge-bases",
  "/knowledge-bases/:knowledgeBaseId",
  "/knowledge-bases/:knowledgeBaseId/documents/:documentId/preview",
  "/knowledge-citations/:citationId",
]

export function isDesktopEditor(pathname: string): boolean {
  try {
    if (window.sessionStorage.getItem("linksense.desktopEditor") !== "1") {
      return false
    }
  } catch {
    return false
  }
  return editorPaths.some((path) => matchPath(path, pathname) !== null)
}
