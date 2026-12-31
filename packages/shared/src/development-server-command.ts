const changeDirectory = /^cd[ \t]+(?:--[ \t]+)?(?:"[^"\\\r\n]*"|'[^'\r\n]*'|[^\s"'\\;&|<>()]+)[ \t]*&&[ \t\r\n]*/u;
const environmentAssignments = /^(?:env[ \t]+)?(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"\\\r\n]*"|'[^'\r\n]*'|[^\s"'\\;&|<>()]*)[ \t]+)+/u;
const packageScript = /^(?:npm|pnpm|yarn|bun)[ \t]+(?:run[ \t]+)?(?:dev|start|preview|serve)(?=$|[ \t\r\n;&|<>])/u;
const packageLauncher = /^(?:npx(?:[ \t]+(?:-y|--yes))?|(?:npm|pnpm|yarn|bun)[ \t]+exec|pnpm[ \t]+dlx|bunx)[ \t]+(?:--[ \t]+)?/u;
const localBin = /^\.\/(?:node_modules\/\.bin|\.venv\/bin)\//u;
const argumentBoundary = "(?=$|[ \\t\\r\\n;&|<>])";
const serverLaunch = new RegExp(
  "^(?:" + [
    "(?:vite|parcel|uvicorn|webpack-dev-server)(?![ \\t]+(?:build|optimize|-h|--help|-v|--version)" + argumentBoundary + ")",
    "next[ \\t]+(?:dev|start)|astro[ \\t]+(?:dev|preview)|webpack[ \\t]+serve|flask[ \\t]+run",
    "python(?:[23](?:\\.\\d+)?)?[ \\t]+-m[ \\t]+(?:http\\.server|uvicorn)",
    "php[ \\t]+-S|(?:go|cargo|dotnet)[ \\t]+run|rails[ \\t]+server|docker[ \\t]+compose[ \\t]+up",
  ].join("|") + ")" + argumentBoundary,
  "u",
);

export function isDevelopmentServerCommand(command: string): boolean {
  // shortcut: recognize literal launchers, extend the prefixes when another launch form needs managing.
  const invocation = command.trimStart().replace(changeDirectory, "").replace(environmentAssignments, "");
  return packageScript.test(invocation) || serverLaunch.test(invocation.replace(packageLauncher, "").replace(localBin, ""));
}
