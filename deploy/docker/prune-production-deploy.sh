#!/bin/sh
# Remove build-time-only packages that pnpm deploy resolves into production
# images, and drop sources/tests that only the dist build needs.
set -eu

[ "$#" -eq 1 ] || {
  printf 'usage: %s <deploy-directory>\n' "$0" >&2
  exit 64
}
deploy_root=$1
[ -d "$deploy_root/node_modules" ] || {
  printf 'Missing node_modules in %s\n' "$deploy_root" >&2
  exit 1
}
virtual_store=$deploy_root/node_modules/.pnpm
# The isolated deploy has a hoisted symlink directory inside its virtual store.
[ -d "$virtual_store/node_modules" ] || {
  printf 'Expected an isolated pnpm deploy with %s/node_modules\n' "$virtual_store" >&2
  exit 1
}

# The workspace root depends on Prisma for migration and seed tooling. pnpm's
# legacy deploy copies those root dependencies into every application deploy,
# and @prisma/client auto-installs its `prisma` and `typescript` peers. Neither
# application imports the CLI, Studio, PGlite or TypeScript at runtime.
for dev_package in \
  prisma \
  '@prisma+studio-core' \
  '@prisma+dev' \
  '@electric-sql+pglite' \
  '@electric-sql+pglite-socket' \
  '@electric-sql+pglite-tools' \
  effect \
  typescript
do
  rm -rf "$virtual_store"/"$dev_package"@*
done

# Node reads the tokenizer's compiled modules, which already embed their ranks.
for tokenizer in "$virtual_store"/gpt-tokenizer@*/node_modules/gpt-tokenizer; do
  rm -rf "$tokenizer/dist" "$tokenizer/src" "$tokenizer/data"
done

# The generated API client loads only PostgreSQL query compilers.
for runtime in "$virtual_store"/@prisma+client@*/node_modules/@prisma/client/runtime; do
  for provider in cockroachdb mysql sqlite sqlserver; do
    rm -f "$runtime"/query_compiler_*_bg."$provider".*
  done
done

# Drop dangling symlinks and inspect pnpm's regular shell shims for pruned bins.
find "$deploy_root/node_modules" -type l ! -exec test -e {} \; -delete
find "$deploy_root/node_modules" -type f \( \
  -path '*/.bin/prisma' -o -path '*/.bin/tsc' -o -path '*/.bin/tsserver' -o -path '*/.bin/pglite-server' \
\) -exec sh -c '
  for shim do
    target=$(sed -n "s|^[[:space:]]*exec node[[:space:]]*\"[\$]basedir/\([^\"]*\)\" \"[\$]@\"$|\1|p" "$shim") || exit
    case "${shim##*/}:$target" in
      prisma:*/prisma/build/index.js|tsc:*/typescript/bin/tsc|tsserver:*/typescript/bin/tsserver|pglite-server:*/pglite-socket/dist/scripts/server.js)
        if [ ! -e "${shim%/*}/$target" ]; then rm -f "$shim" || exit; fi
        ;;
    esac
  done
' sh {} +

# Production runs dist; deployed sources and test suites are dead weight.
rm -rf \
  "$deploy_root/src" \
  "$deploy_root/test" \
  "$deploy_root/scripts" \
  "$deploy_root/vitest.config.ts" \
  "$deploy_root/vitest.config.mts" \
  "$deploy_root/eslint.config.js" \
  "$deploy_root/eslint.config.mjs"

if find "$virtual_store" -maxdepth 1 -name 'prisma@*' -print -quit | grep -q .; then
  printf 'The Prisma CLI remained in the production deploy\n' >&2
  exit 1
fi
