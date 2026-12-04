export function localFileLabel(path: string, cwd?: string) {
  const prefix = cwd?.endsWith("/") ? cwd : `${cwd}/`
  if (cwd && path.startsWith(prefix)) return path.slice(prefix.length)
  return path.startsWith("/") ? path.split("/").at(-1) || path : path
}
