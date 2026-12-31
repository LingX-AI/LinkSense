export const MAX_FILE_CHANGE_PREVIEW_BYTES = 512 * 1024;

export function isSensitiveFileChangePath(path: string): boolean {
  const segments = path.toLowerCase().split(/[\\/]+/u).map(segment => {
    let end = segment.length;
    while (end > 0 && (segment[end - 1] === "." || segment[end - 1] === " ")) end--;
    return segment.slice(0, end);
  });
  const name = segments.at(-1) ?? "";
  return segments.some(segment => /^(?:\.aws|\.docker|\.git|\.gnupg|\.kube|\.ssh|credentials|secrets)$/u.test(segment)) ||
    /^(?:\.env(?:\.|$)|\.envrc$|\.git-credentials$|\.netrc$|\.npmrc$|\.pypirc$|id_(?:dsa|ecdsa|ed25519|rsa)(?:\.|$)|(?:credentials?|secrets?)(?:[._-]|$))/u.test(name) ||
    /\.(?:jks|key|kdbx|p12|pem|pfx)$/u.test(name);
}
