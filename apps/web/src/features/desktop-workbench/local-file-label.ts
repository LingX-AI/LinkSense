export function localFileLabel(path: string, cwd?: string) {
  const normalized = path.replaceAll("\\", "/")
  const root = cwd?.replaceAll("\\", "/").replace(/\/+$/u, "")
  if (root && normalized.startsWith(`${root}/`))
    return normalized.slice(root.length + 1)
  return normalized.split("/").at(-1) || path
}
