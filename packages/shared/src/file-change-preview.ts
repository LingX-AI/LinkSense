export const MAX_FILE_CHANGE_PREVIEW_BYTES = 512 * 1024;

export function isSensitiveFileChangePath(path: string): boolean {
  const segments = path.toLowerCase().split(/[\\/]+/u).map(segment => segment.replace(/[. ]+$/u, ""));
  const name = segments.at(-1) ?? "";
  return segments.some(segment => /^(?:\.aws|\.docker|\.git|\.gnupg|\.kube|\.ssh|credentials|secrets)$/u.test(segment)) ||
    /^(?:\.env(?:\.|$)|\.envrc$|\.git-credentials$|\.netrc$|\.npmrc$|\.pypirc$|id_(?:dsa|ecdsa|ed25519|rsa)(?:\.|$)|(?:credentials?|secrets?)(?:[._-]|$))/u.test(name) ||
    /\.(?:jks|key|kdbx|p12|pem|pfx)$/u.test(name);
}
